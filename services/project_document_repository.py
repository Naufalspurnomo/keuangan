"""PostgreSQL persistence for authoritative Hollawall projects and documents.

The repository owns durable project/document state, optimistic locking,
idempotency, numbering, immutable artifacts, allocations, and audit replay. It
never writes Google Sheets or creates financial-ledger rows.
"""

from __future__ import annotations

import hashlib
import base64
import binascii
import io
import json
import os
import re
import uuid
from collections.abc import Callable, Mapping, Sequence
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, DecimalException, ROUND_HALF_UP, localcontext
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from PIL import Image as PillowImage
from PIL import UnidentifiedImageError

from config.wallets import (
    canonical_issuer_key,
    is_canonical_wallet_company_pair,
    normalize_wallet_company_pair,
)
from services.project_document_models import (
    MAX_DOCUMENT_LINES,
    MAX_RECEIPT_ALLOCATIONS,
    PERCENT_MAX,
    QUANTITY_MAX,
    DocumentCalculationError,
    bounded_idr,
    decimal_value,
    integer_rupiah,
)
from services.project_documents import calculate_document_totals
from services.commercial_document_policy import commercial_policy


JAKARTA = ZoneInfo("Asia/Jakarta")
DOCUMENT_PREFIXES = {"sales_order": "SO", "invoice": "INV", "receipt": "KWT"}
DOCUMENT_TYPES = frozenset(DOCUMENT_PREFIXES)
PROJECT_STATUSES = frozenset({"planned", "active", "completed", "cancelled"})
INVOICE_KINDS = frozenset({"DP", "PROGRESS", "FINAL"})
MAX_PROJECT_IMAGE_URL_CHARS = 196_608
MAX_PROJECT_IMAGE_BYTES = 144 * 1024
MAX_PROJECT_IMAGE_PIXELS = 16_000_000
_PROJECT_IMAGE_URL = re.compile(
    r"^data:image/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$"
)
_SELECT_PROJECT = """
    id, name, client_name, client_company, client_address, client_contact,
    issuer_key, wallet, company, status, start_date, completion_date,
    contract_notes, lock_version, created_by, updated_by, created_at, updated_at, referral_name
"""
_SELECT_DOCUMENT = """
    id, project_id, issuer_key, document_type, invoice_kind, applies_to_invoice_id, status,
    official_number, issue_date, due_date, valid_until,
    document_discount_amount, document_discount_percent, tax_percent,
    notes, payment_terms, prepared_by, client_signatory, project_image_url,
    template_key, template_version, payment_profile_key,
    immutable_snapshot, snapshot_sha256,
    renderer_version, revision_of_id, superseded_by_id, void_reason,
    lock_version, issued_at, voided_at, superseded_at,
    created_by, updated_by, created_at, updated_at
"""
_SELECT_QUOTATION = """
    id, project_id, version, canva_url, amount, status, channel,
    negotiation_notes, sent_at, decided_at, sales_order_id, created_by, updated_by,
    created_at, updated_at, lock_version, template_key, subject, valid_until,
    recipient_name, recipient_company, recipient_address, recipient_contact, project_name,
    project_image_url, lines, discount_mode, discount_value, tax_percent,
    payment_terms, content_notes, accepted_snapshot, revision_of_id, dp_invoice_id,
    installment_schedule, template_version, payment_profile_key, official_number, issued_at,
    deposit_percent
"""


class ProjectDocumentError(RuntimeError):
    """Base project-document persistence failure."""


class ProjectDocumentUnavailable(ProjectDocumentError):
    """The durable PostgreSQL store is unavailable."""


class ProjectDocumentConflict(ProjectDocumentError):
    """Stored state conflicts with the requested command or version."""


class ProjectPaymentReconciliationRequired(ProjectDocumentConflict):
    """Issued receipts cannot be reconciled with current project income."""


class ProjectDocumentNotFound(ProjectDocumentError):
    """The requested project or document does not exist."""


ConnectionFactory = Callable[[str], Any]
DocumentRenderer = Callable[[Mapping[str, Any]], tuple[bytes, str]]
ReceiptAuthorityReader = Callable[[Mapping[str, Any], Mapping[str, Any]], Mapping[str, Any]]


def _database_url() -> str:
    return str(os.getenv("STATE_DATABASE_URL") or os.getenv("DATABASE_URL") or "").strip()


def _default_connection_factory(dsn: str):
    import psycopg

    return psycopg.connect(dsn)


def _json(value: Any, *, label: str = "value") -> tuple[str, Any]:
    try:
        encoded = json.dumps(
            value,
            ensure_ascii=False,
            allow_nan=False,
            sort_keys=True,
            separators=(",", ":"),
            default=_json_default,
        )
        return encoded, json.loads(encoded)
    except (TypeError, ValueError) as exc:
        raise TypeError(f"{label} must contain only JSON values") from exc


def _json_default(value: Any) -> Any:
    if isinstance(value, (date, datetime, Decimal, uuid.UUID)):
        return str(value)
    raise TypeError(f"{type(value).__name__} is not JSON serializable")


def canonical_json_hash(value: Any) -> str:
    encoded, _ = _json(value, label="value")
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _project_image_url(value: Any) -> str | None:
    cleaned = str(value or "").strip()
    if not cleaned:
        return None
    if len(cleaned) > MAX_PROJECT_IMAGE_URL_CHARS:
        raise ValueError("project_image_url exceeds 196608 characters")
    if not _PROJECT_IMAGE_URL.fullmatch(cleaned):
        raise ValueError("project_image_url must be a PNG or JPEG data URL")
    prefix, encoded = cleaned.split(",", 1)
    expected_format = "PNG" if prefix == "data:image/png;base64" else "JPEG"
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("project_image_url must contain valid base64 image bytes") from exc
    if not raw or len(raw) > MAX_PROJECT_IMAGE_BYTES:
        raise ValueError("project_image_url decoded image exceeds 147456 bytes")
    try:
        with PillowImage.open(io.BytesIO(raw)) as image:
            if image.format != expected_format:
                raise ValueError("project_image_url MIME type does not match image bytes")
            width, height = image.size
            if width <= 0 or height <= 0 or width * height > MAX_PROJECT_IMAGE_PIXELS:
                raise ValueError("project_image_url dimensions are invalid or too large")
            image.verify()
    except ValueError:
        raise
    except (OSError, UnidentifiedImageError, PillowImage.DecompressionBombError) as exc:
        raise ValueError("project_image_url must contain a valid PNG or JPEG") from exc
    return cleaned


def _constraint_name(exc: BaseException) -> str:
    diagnostic = getattr(exc, "diag", None)
    return str(getattr(diagnostic, "constraint_name", "") or "")


def _actor(value: Mapping[str, Any]) -> tuple[str, dict[str, Any]]:
    if not isinstance(value, Mapping):
        raise TypeError("actor must be a mapping")
    encoded, canonical = _json(dict(value), label="actor")
    if not isinstance(canonical, dict) or not canonical:
        raise ValueError("actor must not be empty")
    return encoded, canonical


def _instant(value: datetime | None = None) -> datetime:
    selected = value or datetime.now(timezone.utc)
    if selected.tzinfo is None:
        raise ValueError("instant must be timezone-aware")
    return selected


def _project_lifecycle_values(
    values: Mapping[str, Any],
    *,
    today: Callable[[], date],
    current_status: str | None = None,
    current_completion_date: date | None = None,
) -> dict[str, Any]:
    """Keep Project status and completion date as one atomic invariant."""
    prepared = dict(values)
    status_supplied = "status" in prepared
    completion_supplied = "completion_date" in prepared
    status = (
        str(prepared.get("status") or "").strip()
        if status_supplied
        else str(current_status or "").strip()
    )
    if status_supplied:
        if status not in PROJECT_STATUSES:
            raise ValueError("unsupported project status")
        prepared["status"] = status
    if completion_supplied:
        completion = prepared.get("completion_date")
        if completion in {None, ""}:
            prepared["completion_date"] = None
        elif isinstance(completion, str):
            prepared["completion_date"] = date.fromisoformat(completion)
        elif not isinstance(completion, date):
            raise ValueError("completion_date must be an ISO date")
    if not status:
        return prepared
    if status != "completed":
        if (
            not status_supplied
            and completion_supplied
            and prepared.get("completion_date") is not None
        ):
            raise ValueError("completion_date is only allowed for completed projects")
        if status_supplied:
            prepared["completion_date"] = None
        return prepared
    if completion_supplied and prepared.get("completion_date") is None:
        prepared["completion_date"] = current_completion_date or today()
    elif status_supplied and not completion_supplied:
        prepared["completion_date"] = current_completion_date or today()
    return prepared


def format_official_number(
    document_type: str,
    issuer_code: str,
    sequence: int,
    instant: datetime | None = None,
) -> str:
    if document_type not in DOCUMENT_TYPES:
        raise ValueError("unsupported document type")
    code = str(issuer_code or "").strip().upper()
    if not code or "/" in code:
        raise ValueError("issuer code is invalid")
    if isinstance(sequence, bool) or not isinstance(sequence, int) or sequence < 1:
        raise ValueError("sequence must be a positive integer")
    year = _instant(instant).astimezone(JAKARTA).year
    return f"{DOCUMENT_PREFIXES[document_type]}/{code}/{year}/{sequence:06d}"


def _safe_json_object(value: Any) -> dict[str, Any] | None:
    if value is None:
        return None
    decoded = json.loads(value) if isinstance(value, str) else value
    if not isinstance(decoded, dict):
        raise ProjectDocumentUnavailable("database returned invalid JSON object")
    return dict(decoded)


def _safe_json_array(value: Any) -> list[Any]:
    if value is None:
        return []
    decoded = json.loads(value) if isinstance(value, str) else value
    if not isinstance(decoded, list):
        raise ProjectDocumentUnavailable("database returned invalid JSON array")
    return list(decoded)


def _plain(value: Any) -> Any:
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, (date, datetime, Decimal)):
        return str(value)
    if isinstance(value, dict):
        return {str(key): _plain(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_plain(item) for item in value]
    return value


def _row_dict(cursor: Any, columns: Sequence[str], row: Any) -> dict[str, Any] | None:
    if row is None:
        return None
    if isinstance(row, Mapping):
        return {str(key): _plain(value) for key, value in row.items()}
    if len(row) != len(columns):
        raise ProjectDocumentUnavailable("database returned an invalid row")
    return {column: _plain(value) for column, value in zip(columns, row)}


def _columns(selection: str) -> list[str]:
    return [part.strip() for part in selection.replace("\n", " ").split(",") if part.strip()]


_PROJECT_COLUMNS = _columns(_SELECT_PROJECT)
_DOCUMENT_COLUMNS = _columns(_SELECT_DOCUMENT)
_QUOTATION_COLUMNS = _columns(_SELECT_QUOTATION)


_SCHEMA_HEALTH_QUERY = """
SELECT
    (
        (
            SELECT ARRAY_AGG(table_name ORDER BY table_name) = ARRAY[
                'project_document_allocations', 'project_document_artifacts',
                'project_document_commands', 'project_document_events',
                'project_document_lines', 'project_document_number_counters',
                'project_documents', 'project_issuer_profile_events',
                'project_issuer_profiles', 'project_scopes', 'projects'
            ]::information_schema.sql_identifier[]
            FROM information_schema.tables
            WHERE table_schema = 'public'
              AND table_name IN (
                  'project_issuer_profiles', 'projects', 'project_scopes',
                  'project_documents', 'project_document_lines',
                  'project_document_allocations', 'project_document_number_counters',
                  'project_document_events', 'project_document_artifacts',
                  'project_document_commands', 'project_issuer_profile_events'
              )
        )
        AND
        (
            SELECT MD5(STRING_AGG(
                table_name || '|' || column_name || '|' || udt_name || '|' ||
                is_nullable || '|' || COALESCE(column_default, '') || '|' || is_identity,
                E'\n' ORDER BY table_name, column_name
            )) = '554960263fb3c9ef58f7ad818f59019b'
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND NOT (table_name = 'projects' AND column_name = 'referral_name')
              AND table_name IN (
                  'project_issuer_profiles', 'projects', 'project_documents',
                  'project_document_number_counters', 'project_document_artifacts',
                  'project_document_events'
              )
        )
        AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'projects'
              AND column_name = 'referral_name' AND udt_name = 'text' AND is_nullable = 'YES'
        )
        AND (
            SELECT ARRAY_AGG(column_name || ':' || udt_name || ':' || is_nullable ORDER BY ordinal_position) = ARRAY[
                'project_id:uuid:NO', 'targets:jsonb:NO', 'lock_version:int4:NO',
                'updated_by:jsonb:NO', 'updated_at:timestamptz:NO'
            ]::text[]
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'project_ideal_targets'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = to_regclass('public.project_ideal_targets') AND contype = 'p'
              AND pg_get_constraintdef(oid, TRUE) = 'PRIMARY KEY (project_id)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conrelid = to_regclass('public.project_ideal_targets') AND contype = 'f'
              AND pg_get_constraintdef(oid, TRUE) = 'FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE'
        )
        AND (
            SELECT ARRAY_AGG(pg_get_constraintdef(oid, TRUE) ORDER BY conname) = ARRAY[
                'CHECK (lock_version > 0)',
                'CHECK (jsonb_typeof(targets) = ''object''::text)',
                'CHECK (jsonb_typeof(updated_by) = ''object''::text)'
            ]::text[]
            FROM pg_constraint WHERE conrelid = to_regclass('public.project_ideal_targets') AND contype = 'c'
        )
        AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'financial_ledger'
              AND column_name = 'project_id'
              AND udt_name = 'uuid'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'financial_ledger_project_id_fkey'
              AND conrelid = 'financial_ledger'::regclass
              AND pg_get_constraintdef(oid, TRUE) =
                  'FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE RESTRICT'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'project_documents_applies_to_invoice_id_fkey'
              AND conrelid = 'project_documents'::regclass
              AND pg_get_constraintdef(oid, TRUE) =
                  'FOREIGN KEY (applies_to_invoice_id) REFERENCES project_documents(id) ON DELETE RESTRICT'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'project_documents_receipt_invoice_application_check'
              AND conrelid = 'project_documents'::regclass
              AND pg_get_constraintdef(oid, TRUE) =
                  'CHECK (applies_to_invoice_id IS NULL OR document_type = ''receipt''::text)'
        )
        AND EXISTS (
            SELECT 1
            FROM pg_index i
            JOIN pg_class ci ON ci.oid = i.indexrelid
            WHERE ci.relname = 'idx_project_documents_applies_to_invoice'
              AND pg_get_indexdef(i.indexrelid, 1, TRUE) = 'applies_to_invoice_id'
              AND pg_get_expr(i.indpred, i.indrelid, TRUE) =
                  'applies_to_invoice_id IS NOT NULL'
        )
        AND (
            SELECT ARRAY_AGG(column_name ORDER BY ordinal_position) = ARRAY[
                'id', 'project_id', 'ledger_source_key', 'mime_type', 'byte_size',
                'sha256', 'original_name', 'image_bytes', 'review_status', 'review_note',
                'reviewed_by', 'reviewed_at', 'created_by', 'created_at', 'lock_version', 'active'
            ]::information_schema.sql_identifier[]
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'project_transaction_evidence'
        )
        AND (
            SELECT ARRAY_AGG(column_name ORDER BY ordinal_position) = ARRAY[
                'id', 'evidence_id', 'event_type', 'actor', 'data', 'created_at'
            ]::information_schema.sql_identifier[]
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'project_transaction_evidence_events'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'uq_project_transaction_evidence_content'
              AND conrelid = 'project_transaction_evidence'::regclass
              AND pg_get_constraintdef(oid, TRUE) =
                  'UNIQUE (project_id, ledger_source_key, sha256)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_trigger
            WHERE tgname = 'trg_project_transaction_evidence_guard'
              AND tgrelid = 'project_transaction_evidence'::regclass
              AND NOT tgisinternal
        )
        AND EXISTS (
            SELECT 1 FROM pg_trigger
            WHERE tgname = 'trg_project_transaction_evidence_events_append_only'
              AND tgrelid = 'project_transaction_evidence_events'::regclass
              AND NOT tgisinternal
        )
        AND (
            SELECT MD5(STRING_AGG(
                column_name || '|' || udt_name || '|' || is_nullable || '|' ||
                COALESCE(column_default, '') || '|' || is_identity,
                E'\n' ORDER BY ordinal_position
            )) = 'e6307118178f46fd15b2aac8e677fa2b'
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'project_quotation_handoffs'
        )
        AND (
            SELECT MD5(STRING_AGG(
                column_name || '|' || udt_name || '|' || is_nullable || '|' ||
                COALESCE(column_default, '') || '|' || is_identity,
                E'\n' ORDER BY ordinal_position
            )) = 'b00cb16891a82cc9bc93474b95f2a691'
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'project_quotation_artifacts'
        )
        AND (
            SELECT MD5(STRING_AGG(
                column_name || '|' || udt_name || '|' || is_nullable || '|' ||
                COALESCE(column_default, '') || '|' || is_identity,
                E'\n' ORDER BY ordinal_position
            )) = 'cfc0d5821c150370165b546672997946'
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'project_quotation_number_counters'
        )
        AND EXISTS (
            SELECT 1 FROM pg_trigger
            WHERE tgname = 'trg_project_quotation_artifacts_immutable'
              AND tgrelid = 'project_quotation_artifacts'::regclass
              AND NOT tgisinternal
        )
        AND EXISTS (
            SELECT 1 FROM pg_indexes
            WHERE schemaname = 'public'
              AND indexname = 'uq_project_quotation_official_number'
              AND indexdef LIKE '%(official_number)%WHERE (official_number IS NOT NULL)'
        )
        AND (
            SELECT MD5(STRING_AGG(
                column_name || '|' || udt_name || '|' || is_nullable || '|' ||
                COALESCE(column_default, '') || '|' || is_identity,
                E'\n' ORDER BY ordinal_position
            )) = 'e1ac00cf9c4df8329adb800e9fbe8e67'
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'project_quotation_events'
        )
        AND (
            SELECT MD5(STRING_AGG(
                column_name || '|' || udt_name || '|' || is_nullable || '|' ||
                COALESCE(column_default, '') || '|' || is_identity,
                E'\n' ORDER BY ordinal_position
            )) = 'd15a45bf3e5c8290b7e5e7890b1e3536'
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'project_document_lines'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'chk_project_document_line_commercial_meta_object'
              AND conrelid = 'project_document_lines'::regclass
              AND pg_get_constraintdef(oid, TRUE) =
                  'CHECK (jsonb_typeof(commercial_meta) = ''object''::text)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'uq_project_quotation_version'
              AND conrelid = 'project_quotation_handoffs'::regclass
              AND pg_get_constraintdef(oid, TRUE) = 'UNIQUE (project_id, version)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'chk_project_quotation_sales_order'
              AND conrelid = 'project_quotation_handoffs'::regclass
              AND pg_get_constraintdef(oid, TRUE) =
                  'CHECK (sales_order_id IS NULL OR status = ''accepted''::text)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'chk_project_quotation_timestamps'
              AND conrelid = 'project_quotation_handoffs'::regclass
              AND pg_get_constraintdef(oid, TRUE) =
                  'CHECK (status = ''draft''::text AND sent_at IS NULL AND decided_at IS NULL OR status = ''sent''::text AND sent_at IS NOT NULL AND decided_at IS NULL OR (status = ANY (ARRAY[''revised''::text, ''accepted''::text, ''rejected''::text])) AND sent_at IS NOT NULL AND decided_at IS NOT NULL)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'project_quotation_handoffs_project_id_fkey'
              AND conrelid = 'project_quotation_handoffs'::regclass
              AND pg_get_constraintdef(oid, TRUE) =
                  'FOREIGN KEY (project_id) REFERENCES projects(id)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'project_quotation_handoffs_sales_order_id_fkey'
              AND conrelid = 'project_quotation_handoffs'::regclass
              AND pg_get_constraintdef(oid, TRUE) =
                  'FOREIGN KEY (sales_order_id) REFERENCES project_documents(id)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'project_quotation_events_quotation_id_fkey'
              AND conrelid = 'project_quotation_events'::regclass
              AND pg_get_constraintdef(oid, TRUE) =
                  'FOREIGN KEY (quotation_id) REFERENCES project_quotation_handoffs(id)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_index
            WHERE indexrelid = to_regclass('public.uq_project_accepted_quotation')
              AND pg_get_indexdef(indexrelid) =
                  'CREATE UNIQUE INDEX uq_project_accepted_quotation ON public.project_quotation_handoffs USING btree (project_id) WHERE (status = ''accepted''::text)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_index
            WHERE indexrelid = to_regclass('public.uq_project_quotation_sales_order')
              AND pg_get_indexdef(indexrelid) =
                  'CREATE UNIQUE INDEX uq_project_quotation_sales_order ON public.project_quotation_handoffs USING btree (sales_order_id) WHERE (sales_order_id IS NOT NULL)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_index
            WHERE indexrelid = to_regclass('public.idx_project_quotation_project_version')
              AND pg_get_indexdef(indexrelid) =
                  'CREATE INDEX idx_project_quotation_project_version ON public.project_quotation_handoffs USING btree (project_id, version DESC)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_index
            WHERE indexrelid = to_regclass('public.idx_project_quotation_events_replay')
              AND pg_get_indexdef(indexrelid) =
                  'CREATE INDEX idx_project_quotation_events_replay ON public.project_quotation_events USING btree (quotation_id, id)'
        )
        AND EXISTS (
            SELECT 1 FROM pg_trigger
            WHERE tgname = 'trg_project_quotation_transition'
              AND tgrelid = 'project_quotation_handoffs'::regclass
              AND NOT tgisinternal
              AND tgenabled = 'O'
              AND pg_get_triggerdef(oid, TRUE) =
                  'CREATE TRIGGER trg_project_quotation_transition BEFORE UPDATE ON project_quotation_handoffs FOR EACH ROW EXECUTE FUNCTION guard_project_quotation_transition()'
        )
        AND EXISTS (
            SELECT 1 FROM pg_trigger
            WHERE tgname = 'trg_project_quotation_events_append_only'
              AND tgrelid = 'project_quotation_events'::regclass
              AND NOT tgisinternal
              AND tgenabled = 'O'
              AND pg_get_triggerdef(oid, TRUE) =
                  'CREATE TRIGGER trg_project_quotation_events_append_only BEFORE DELETE OR UPDATE ON project_quotation_events FOR EACH ROW EXECUTE FUNCTION reject_project_quotation_event_mutation()'
        )
        AND EXISTS (
            SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public'
              AND p.proname = 'guard_project_quotation_transition'
              AND MD5(p.prosrc) = '2fb79c48f1edd79f95fa4a20f78478a6'
        )
        AND EXISTS (
            SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public'
              AND p.proname = 'reject_project_quotation_artifact_mutation'
              AND MD5(p.prosrc) = '02b58c39caa303e290b41b81d1546967'
        )
        AND EXISTS (
            SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public'
              AND p.proname = 'reject_project_quotation_event_mutation'
              AND MD5(p.prosrc) = 'c2ba6a89b4e2cf84070a429b300f644d'
        )
    ) AS tables_ready,
    (
        SELECT COUNT(*) = 6 AND COALESCE(BOOL_AND(
            CASE c.conname
                WHEN 'project_scopes_project_id_fkey' THEN
                    r.relname = 'project_scopes'
                    AND pg_get_constraintdef(c.oid, TRUE) =
                        'FOREIGN KEY (project_id) REFERENCES projects(id)'
                WHEN 'project_document_lines_document_id_fkey' THEN
                    r.relname = 'project_document_lines'
                    AND pg_get_constraintdef(c.oid, TRUE) =
                        'FOREIGN KEY (document_id) REFERENCES project_documents(id)'
                WHEN 'project_document_allocations_document_id_fkey' THEN
                    r.relname = 'project_document_allocations'
                    AND pg_get_constraintdef(c.oid, TRUE) =
                        'FOREIGN KEY (document_id) REFERENCES project_documents(id)'
                WHEN 'project_documents_revision_of_id_fkey' THEN
                    r.relname = 'project_documents'
                    AND pg_get_constraintdef(c.oid, TRUE) =
                        'FOREIGN KEY (revision_of_id) REFERENCES project_documents(id) DEFERRABLE INITIALLY DEFERRED'
                WHEN 'project_documents_superseded_by_id_fkey' THEN
                    r.relname = 'project_documents'
                    AND pg_get_constraintdef(c.oid, TRUE) =
                        'FOREIGN KEY (superseded_by_id) REFERENCES project_documents(id) DEFERRABLE INITIALLY DEFERRED'
                WHEN 'project_document_artifacts_pdf_signature_check' THEN
                    r.relname = 'project_document_artifacts'
                    AND pg_get_constraintdef(c.oid, TRUE) =
                        'CHECK (SUBSTRING(pdf_bytes FROM 1 FOR 5) = convert_to(''%PDF-''::text, ''UTF8''::name))'
                ELSE FALSE
            END
        ), FALSE)
        FROM pg_constraint c
        JOIN pg_class r ON r.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = r.relnamespace
        WHERE n.nspname = 'public'
          AND c.conname IN (
              'project_scopes_project_id_fkey',
              'project_document_lines_document_id_fkey',
              'project_document_allocations_document_id_fkey',
              'project_documents_revision_of_id_fkey',
              'project_documents_superseded_by_id_fkey',
              'project_document_artifacts_pdf_signature_check'
          )
    ) AS constraints_ready,
    (
        SELECT COUNT(*) = 6 AND COALESCE(BOOL_AND(
            CASE ci.relname
                WHEN 'uq_project_issuer_profiles_number_code' THEN
                    r.relname = 'project_issuer_profiles'
                    AND i.indisunique
                    AND i.indnkeyatts = 1
                    AND pg_get_indexdef(i.indexrelid, 1, TRUE) =
                        'upper(TRIM(BOTH FROM number_code))'
                    AND pg_get_expr(i.indpred, i.indrelid, TRUE) IS NULL
                WHEN 'uq_project_active_final_invoice' THEN
                    r.relname = 'project_documents'
                    AND i.indisunique
                    AND i.indnkeyatts = 1
                    AND pg_get_indexdef(i.indexrelid, 1, TRUE) = 'project_id'
                    AND pg_get_expr(i.indpred, i.indrelid, TRUE) =
                        'document_type = ''invoice''::text AND invoice_kind = ''FINAL''::text AND (status = ''issued''::text OR status = ''draft''::text AND revision_of_id IS NULL)'
                WHEN 'uq_project_active_sales_order' THEN
                    r.relname = 'project_documents'
                    AND i.indisunique
                    AND i.indnkeyatts = 1
                    AND pg_get_indexdef(i.indexrelid, 1, TRUE) = 'project_id'
                    AND pg_get_expr(i.indpred, i.indrelid, TRUE) =
                        'document_type = ''sales_order''::text AND status = ''issued''::text'
                WHEN 'uq_project_pending_document_revision' THEN
                    r.relname = 'project_documents'
                    AND i.indisunique
                    AND i.indnkeyatts = 1
                    AND pg_get_indexdef(i.indexrelid, 1, TRUE) = 'revision_of_id'
                    AND pg_get_expr(i.indpred, i.indrelid, TRUE) =
                        'revision_of_id IS NOT NULL AND status = ''draft''::text'
                WHEN 'idx_project_document_allocations_source' THEN
                    r.relname = 'project_document_allocations'
                    AND NOT i.indisunique
                    AND i.indnkeyatts = 1
                    AND pg_get_indexdef(i.indexrelid, 1, TRUE) = 'ledger_source_key'
                    AND pg_get_expr(i.indpred, i.indrelid, TRUE) IS NULL
                WHEN 'idx_project_document_events_project_replay' THEN
                    r.relname = 'project_document_events'
                    AND NOT i.indisunique
                    AND i.indnkeyatts = 2
                    AND ARRAY[
                        pg_get_indexdef(i.indexrelid, 1, TRUE),
                        pg_get_indexdef(i.indexrelid, 2, TRUE)
                    ] = ARRAY['project_id', 'id']::TEXT[]
                    AND pg_get_expr(i.indpred, i.indrelid, TRUE) IS NULL
                ELSE FALSE
            END
        ), FALSE)
        FROM pg_index i
        JOIN pg_class ci ON ci.oid = i.indexrelid
        JOIN pg_class r ON r.oid = i.indrelid
        JOIN pg_namespace n ON n.oid = r.relnamespace
        WHERE n.nspname = 'public'
          AND ci.relname IN (
              'uq_project_issuer_profiles_number_code',
              'uq_project_active_final_invoice',
              'uq_project_active_sales_order',
              'uq_project_pending_document_revision',
              'idx_project_document_allocations_source',
              'idx_project_document_events_project_replay'
          )
    ) AS indexes_ready,
    (
        SELECT COUNT(*) = 9 AND COALESCE(BOOL_AND(
            CASE t.tgname
                WHEN 'trg_project_issuer_number_code_immutable' THEN
                    r.relname = 'project_issuer_profiles'
                    AND p.proname = 'prevent_project_issuer_number_code_mutation'
                    AND t.tgtype = 19
                    AND pg_get_triggerdef(t.oid, TRUE) =
                        'CREATE TRIGGER trg_project_issuer_number_code_immutable BEFORE UPDATE OF number_code ON project_issuer_profiles FOR EACH ROW EXECUTE FUNCTION prevent_project_issuer_number_code_mutation()'
                    AND POSITION('NEW.number_code IS DISTINCT FROM OLD.number_code' IN pg_get_functiondef(p.oid)) > 0
                    AND POSITION('issuer number_code is immutable after profile creation' IN pg_get_functiondef(p.oid)) > 0
                WHEN 'trg_projects_no_delete' THEN
                    r.relname = 'projects'
                    AND p.proname = 'prevent_project_delete'
                    AND t.tgtype = 11
                    AND pg_get_triggerdef(t.oid, TRUE) =
                        'CREATE TRIGGER trg_projects_no_delete BEFORE DELETE ON projects FOR EACH ROW EXECUTE FUNCTION prevent_project_delete()'
                    AND POSITION('projects cannot be hard deleted' IN pg_get_functiondef(p.oid)) > 0
                    AND POSITION('RAISE EXCEPTION' IN pg_get_functiondef(p.oid)) > 0
                WHEN 'trg_project_documents_no_delete' THEN
                    r.relname = 'project_documents'
                    AND p.proname = 'prevent_project_document_delete'
                    AND t.tgtype = 11
                    AND pg_get_triggerdef(t.oid, TRUE) =
                        'CREATE TRIGGER trg_project_documents_no_delete BEFORE DELETE ON project_documents FOR EACH ROW EXECUTE FUNCTION prevent_project_document_delete()'
                    AND POSITION('project documents cannot be hard deleted' IN pg_get_functiondef(p.oid)) > 0
                WHEN 'trg_project_document_immutable' THEN
                    r.relname = 'project_documents'
                    AND p.proname = 'prevent_project_document_mutation'
                    AND t.tgtype = 19
                    AND pg_get_triggerdef(t.oid, TRUE) =
                        'CREATE TRIGGER trg_project_document_immutable BEFORE UPDATE ON project_documents FOR EACH ROW EXECUTE FUNCTION prevent_project_document_mutation()'
                    AND POSITION('invalid draft to issued mutation' IN pg_get_functiondef(p.oid)) > 0
                    AND POSITION('terminal project document is immutable' IN pg_get_functiondef(p.oid)) > 0
                    AND POSITION('invalid project document transition' IN pg_get_functiondef(p.oid)) > 0
                WHEN 'trg_project_document_lines_draft_only' THEN
                    r.relname = 'project_document_lines'
                    AND p.proname = 'prevent_non_draft_document_child_mutation'
                    AND t.tgtype = 31
                    AND pg_get_triggerdef(t.oid, TRUE) =
                        'CREATE TRIGGER trg_project_document_lines_draft_only BEFORE INSERT OR DELETE OR UPDATE ON project_document_lines FOR EACH ROW EXECUTE FUNCTION prevent_non_draft_document_child_mutation()'
                    AND POSITION('issued project document children are immutable' IN pg_get_functiondef(p.oid)) > 0
                    AND POSITION('FOR UPDATE' IN pg_get_functiondef(p.oid)) > 0
                WHEN 'trg_project_document_allocations_draft_only' THEN
                    r.relname = 'project_document_allocations'
                    AND p.proname = 'prevent_non_draft_document_child_mutation'
                    AND t.tgtype = 31
                    AND pg_get_triggerdef(t.oid, TRUE) =
                        'CREATE TRIGGER trg_project_document_allocations_draft_only BEFORE INSERT OR DELETE OR UPDATE ON project_document_allocations FOR EACH ROW EXECUTE FUNCTION prevent_non_draft_document_child_mutation()'
                    AND POSITION('issued project document children are immutable' IN pg_get_functiondef(p.oid)) > 0
                    AND POSITION('FOR UPDATE' IN pg_get_functiondef(p.oid)) > 0
                WHEN 'trg_project_document_events_append_only' THEN
                    r.relname = 'project_document_events'
                    AND p.proname = 'prevent_project_document_event_mutation'
                    AND t.tgtype = 27
                    AND pg_get_triggerdef(t.oid, TRUE) =
                        'CREATE TRIGGER trg_project_document_events_append_only BEFORE DELETE OR UPDATE ON project_document_events FOR EACH ROW EXECUTE FUNCTION prevent_project_document_event_mutation()'
                    AND POSITION('project document events are append-only' IN pg_get_functiondef(p.oid)) > 0
                WHEN 'trg_project_issuer_profile_events_append_only' THEN
                    r.relname = 'project_issuer_profile_events'
                    AND p.proname = 'prevent_project_document_event_mutation'
                    AND t.tgtype = 27
                    AND pg_get_triggerdef(t.oid, TRUE) =
                        'CREATE TRIGGER trg_project_issuer_profile_events_append_only BEFORE DELETE OR UPDATE ON project_issuer_profile_events FOR EACH ROW EXECUTE FUNCTION prevent_project_document_event_mutation()'
                    AND POSITION('project document events are append-only' IN pg_get_functiondef(p.oid)) > 0
                WHEN 'trg_project_document_artifacts_immutable' THEN
                    r.relname = 'project_document_artifacts'
                    AND p.proname = 'prevent_project_document_artifact_mutation'
                    AND t.tgtype = 27
                    AND pg_get_triggerdef(t.oid, TRUE) =
                        'CREATE TRIGGER trg_project_document_artifacts_immutable BEFORE DELETE OR UPDATE ON project_document_artifacts FOR EACH ROW EXECUTE FUNCTION prevent_project_document_artifact_mutation()'
                    AND POSITION('project document artifacts are immutable' IN pg_get_functiondef(p.oid)) > 0
                ELSE FALSE
            END
        ), FALSE)
        FROM pg_trigger t
        JOIN pg_class r ON r.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = r.relnamespace
        JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE n.nspname = 'public' AND NOT t.tgisinternal
          AND t.tgname IN (
              'trg_project_issuer_number_code_immutable',
              'trg_projects_no_delete',
              'trg_project_documents_no_delete',
              'trg_project_document_immutable',
              'trg_project_document_lines_draft_only',
              'trg_project_document_allocations_draft_only',
              'trg_project_document_events_append_only',
              'trg_project_issuer_profile_events_append_only',
              'trg_project_document_artifacts_immutable'
          )
    ) AS triggers_ready,
    EXISTS (
        SELECT 1
        FROM pg_constraint c
        WHERE c.conname = 'chk_projects_completion_date_lifecycle'
          AND c.conrelid = 'projects'::regclass
          AND POSITION('status = ''completed''::text' IN pg_get_constraintdef(c.oid, TRUE)) > 0
          AND POSITION('completion_date IS NOT NULL' IN pg_get_constraintdef(c.oid, TRUE)) > 0
          AND POSITION('completion_date IS NULL' IN pg_get_constraintdef(c.oid, TRUE)) > 0
    ) AS completion_constraint_ready
"""

# The open quotation, unless a Sales Order was issued after it was last saved.
_BILLING_QUOTATION_QUERY = (
    "SELECT " + _SELECT_QUOTATION +  # nosec B608 -- internal column constant
    """ FROM project_quotation_handoffs
        WHERE project_id = %s AND status IN ('accepted', 'sent', 'draft') AND amount > 0
          AND updated_at > COALESCE((
              SELECT MAX(issued_at) FROM project_documents
              WHERE project_id = %s AND document_type = 'sales_order' AND status = 'issued'
          ), '-infinity'::timestamptz)
        ORDER BY version DESC LIMIT 1"""
)

_CANONICAL_ISSUER_HEALTH_QUERY = """
SELECT EXISTS (
    SELECT 1
    FROM project_issuer_profiles
    WHERE issuer_key = 'hollawall'
      AND legal_name = 'CV Holla Berkreasi'
      AND LENGTH(TRIM(display_name)) > 0
      AND number_code = 'HW'
      AND profile_version > 0
)
"""


def _completion_constraint_enabled() -> bool:
    return str(os.getenv("PROJECT_COMPLETION_CONSTRAINT_ENABLED") or "").strip().casefold() in {
        "1", "true", "yes", "on",
    }


def _schema_status(
    row: Any, *, require_completion_constraint: bool | None = None
) -> dict[str, bool]:
    values = list(row or ())
    values.extend([False] * (5 - len(values)))
    tables, constraints, indexes, triggers, completion_constraint = map(bool, values[:5])
    required = (
        _completion_constraint_enabled()
        if require_completion_constraint is None
        else bool(require_completion_constraint)
    )
    return {
        "ready": tables and constraints and indexes and triggers
        and (completion_constraint or not required),
        "tables": tables,
        "constraints": constraints,
        "indexes": indexes,
        "triggers": triggers,
        "completion_constraint": completion_constraint,
    }


def project_document_schema_health(dsn: str | None = None) -> dict[str, bool]:
    selected = str(dsn or _database_url()).strip()
    if not selected:
        raise ProjectDocumentUnavailable(
            "Project document repository requires STATE_DATABASE_URL or DATABASE_URL"
        )
    try:
        with _default_connection_factory(selected) as connection:
            with connection.cursor() as cursor:
                cursor.execute(_SCHEMA_HEALTH_QUERY)
                return _schema_status(cursor.fetchone())
    except ProjectDocumentUnavailable:
        raise
    except Exception as exc:
        raise ProjectDocumentUnavailable(
            f"Project document schema health unavailable: {type(exc).__name__}"
        ) from exc


def project_document_runtime_health(dsn: str | None = None) -> dict[str, bool]:
    """Require both the exact schema and the canonical issuer used by production writes."""
    selected = str(dsn or _database_url()).strip()
    schema = project_document_schema_health(selected)
    if not schema["ready"]:
        return {**schema, "canonical_issuer": False, "ready": False}
    try:
        with _default_connection_factory(selected) as connection:
            with connection.cursor() as cursor:
                cursor.execute(_CANONICAL_ISSUER_HEALTH_QUERY)
                canonical_issuer = bool((cursor.fetchone() or (False,))[0])
        return {**schema, "canonical_issuer": canonical_issuer, "ready": canonical_issuer}
    except Exception as exc:
        raise ProjectDocumentUnavailable(
            f"Project document runtime health unavailable: {type(exc).__name__}"
        ) from exc


def ensure_project_document_schema(dsn: str | None = None) -> dict[str, bool]:
    selected = str(dsn or _database_url()).strip()
    if not selected:
        raise ProjectDocumentUnavailable(
            "Project document repository requires STATE_DATABASE_URL or DATABASE_URL"
        )
    migration_root = Path(__file__).parents[1] / "dashboard_api" / "migrations"
    migration_names = [
        "003_project_documents.sql",
        # Migration 003 is intentionally idempotent but carries legacy
        # delete triggers. Restore every hard-delete gate immediately so a
        # later compatibility migration failure cannot leave them downgraded.
        "022_project_hard_delete.sql",
        "005_canonical_project_transactions.sql",
        "006_invoice_payment_applications.sql",
        "007_project_transaction_evidence.sql",
        "008_project_quotation_handoffs.sql",
        "019_structured_quotations.sql",
        "020_quotation_invariants.sql",
        "024_brand_commercial_identity.sql",
        "025_quotation_artifacts.sql",
        # Migration 025 recreates the quotation-artifact trigger function with
        # the legacy immutable body. Apply the idempotent compatibility repair
        # after 025 so hard-delete keeps its exact target-project gate without
        # changing the checksum of already-recorded migration 022.
        "000_project_hard_delete_quotation_artifact_compatibility.sql",
        # Reapply the remaining hard-delete trigger functions after later
        # migrations that recreate their trigger functions.
        "022_project_hard_delete.sql",
        "026_texturin_template_identity.sql",
        "027_project_event_hard_delete_gate.sql",
        "028_quotation_deposit_percent.sql",
        # 028 recreates the trigger that still demands an image before a Deal.
        "000_quotation_optional_image.sql",
        "029_texturin_payment_profiles.sql",
        "030_texturin_finance_safe_profile_backfill.sql",
        # The current readiness contract requires the additive 033/034 project
        # schema. The canonical ledger runner targets 30/32 at startup, so apply
        # these two idempotent migrations here before the schema readback.
        "033_project_referral_name.sql",
        "034_project_ideal_targets.sql",
        "000_project_expense_classification.sql",
        "000_project_transaction_evidence_lifecycle.sql",
        "000_project_transaction_evidence_single_active.sql",
        # Last: overrides the immutability triggers recreated above.
        "000_flexible_quotation_invoice.sql",
    ]
    # Migration 031 is a numbered contract migration owned by the canonical
    # ledger runner. Startup only verifies its constraint when the feature flag
    # is enabled; it must never re-run the lock/backfill path on every import.
    migrations = [
        (migration_root / name).read_text(encoding="utf-8")
        for name in migration_names
    ]
    # The canonical ledger verifies migration 008's original checksum, but
    # this legacy repair path replays 008 after migration 019 has allowed
    # structured quotations without a Canva URL. Replaying its old NOT NULL
    # assertion would fail on those valid rows. Keep the historical file intact
    # and omit only that assertion when using this idempotent repair path.
    legacy_index = migration_names.index("008_project_quotation_handoffs.sql")
    legacy_assertion = "    ALTER COLUMN canva_url SET NOT NULL,\n"
    if migrations[legacy_index].count(legacy_assertion) != 1:
        raise ProjectDocumentUnavailable("Project document migration 008 compatibility assertion not found")
    migrations[legacy_index] = migrations[legacy_index].replace(legacy_assertion, "", 1)
    try:
        with _default_connection_factory(selected) as connection:
            with connection.cursor() as cursor:
                for name, migration in zip(migration_names, migrations):
                    try:
                        cursor.execute(migration)
                    except Exception as migration_exc:
                        diagnostic = getattr(migration_exc, "diag", None)
                        diagnostic_parts = [
                            f"{label}={value}"
                            for label, value in (
                                ("table", getattr(diagnostic, "table_name", None)),
                                ("column", getattr(diagnostic, "column_name", None)),
                                ("constraint", getattr(diagnostic, "constraint_name", None)),
                                ("message", getattr(diagnostic, "message_primary", None)),
                            )
                            if value
                        ]
                        detail = "; ".join(diagnostic_parts)
                        suffix = f": {detail}" if detail else ""
                        raise ProjectDocumentUnavailable(
                            f"Project document migration unavailable: migration={name} "
                            f"{type(migration_exc).__name__}{suffix}"
                        ) from migration_exc
                cursor.execute(_SCHEMA_HEALTH_QUERY)
                return _schema_status(cursor.fetchone())
    except ProjectDocumentUnavailable:
        raise
    except Exception as exc:
        raise ProjectDocumentUnavailable(
            f"Project document migration unavailable: {type(exc).__name__}"
        ) from exc


class ProjectDocumentRepository:
    """PostgreSQL repository with transactional command boundaries."""

    def __init__(
        self,
        dsn: str | None = None,
        *,
        connection_factory: ConnectionFactory | None = None,
        now: Callable[[], datetime] | None = None,
        renderer: DocumentRenderer | None = None,
        receipt_authority_reader: ReceiptAuthorityReader | None = None,
    ) -> None:
        self._dsn = str(dsn or "").strip()
        self._connection_factory = connection_factory or _default_connection_factory
        self._now = now or (lambda: datetime.now(timezone.utc))
        self._renderer = renderer
        self._receipt_authority_reader = receipt_authority_reader

    def _connect(self):
        dsn = self._dsn or _database_url()
        if not dsn:
            raise ProjectDocumentUnavailable(
                "Project document repository requires STATE_DATABASE_URL or DATABASE_URL"
            )
        try:
            return self._connection_factory(dsn)
        except ProjectDocumentUnavailable:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    @staticmethod
    def _claim(cursor: Any, command_type: str, idempotency_key: str, request: Any) -> tuple[str, str, Any | None]:
        key = str(idempotency_key or "")
        if not 16 <= len(key) <= 128 or key != key.strip() or any(character.isspace() for character in key):
            raise ValueError("idempotency_key must be 16..128 printable characters without whitespace")
        request_hash = canonical_json_hash(request)
        key_hash = hashlib.sha256(key.encode("utf-8")).hexdigest()
        cursor.execute(
            """
            INSERT INTO project_document_commands (
                idempotency_key_hash, command_type, request_hash
            ) VALUES (%s, %s, %s)
            ON CONFLICT (idempotency_key_hash) DO NOTHING
            RETURNING id
            """,
            (key_hash, command_type, request_hash),
        )
        inserted = cursor.fetchone()
        if inserted:
            return key_hash, request_hash, None
        cursor.execute(
            """
            SELECT command_type, request_hash, response
            FROM project_document_commands
            WHERE idempotency_key_hash = %s
            FOR UPDATE
            """,
            (key_hash,),
        )
        existing = cursor.fetchone()
        if not existing:
            raise ProjectDocumentUnavailable("idempotency command disappeared")
        existing_type, existing_hash, response = existing
        if str(existing_type) != command_type or str(existing_hash) != request_hash:
            raise ProjectDocumentConflict("idempotency key belongs to a different command")
        if response is None:
            raise ProjectDocumentConflict("idempotency command is already in progress")
        return key_hash, request_hash, _safe_json_object(response)

    @staticmethod
    def _complete(cursor: Any, key_hash: str, response: Mapping[str, Any]) -> dict[str, Any]:
        encoded, canonical = _json(dict(response), label="response")
        cursor.execute(
            """
            UPDATE project_document_commands
            SET response = %s::jsonb, completed_at = NOW()
            WHERE idempotency_key_hash = %s AND response IS NULL
            """,
            (encoded, key_hash),
        )
        if cursor.rowcount != 1:
            raise ProjectDocumentConflict("idempotency command completion conflicted")
        return canonical

    @staticmethod
    def _event(
        cursor: Any,
        *,
        project_id: str,
        event_type: str,
        actor_json: str,
        document_id: str | None = None,
        data: Mapping[str, Any] | None = None,
    ) -> None:
        data_json, _ = _json(dict(data or {}), label="event data")
        cursor.execute(
            """
            INSERT INTO project_document_events (
                project_id, document_id, event_type, event_data, actor
            ) VALUES (%s, %s, %s, %s::jsonb, %s::jsonb)
            """,
            (project_id, document_id, event_type, data_json, actor_json),
        )

    def upsert_issuer_profile(
        self,
        *,
        issuer_key: str,
        legal_name: str,
        display_name: str,
        number_code: str,
        address: str,
        actor: Mapping[str, Any],
        phone: str | None = None,
        email: str | None = None,
        tax_identity: str | None = None,
        bank_details: Mapping[str, Any] | None = None,
        logo_path: str | None = None,
        expected_version: int,
        idempotency_key: str,
    ) -> dict[str, Any]:
        actor_json, _ = _actor(actor)
        bank_json, _ = _json(dict(bank_details or {}), label="bank_details")
        values = (
            str(issuer_key or "").strip(),
            str(legal_name or "").strip(),
            str(display_name or "").strip(),
            str(number_code or "").strip().upper(),
            str(address or "").strip(),
            phone,
            email,
            tax_identity,
            bank_json,
            logo_path,
            actor_json,
        )
        if not all(values[:5]):
            raise ValueError("issuer identity fields are required")
        if isinstance(expected_version, bool) or not isinstance(expected_version, int) or expected_version < 0:
            raise ValueError("expected_version must be a non-negative integer")
        request = {
            "issuer_key": values[0],
            "legal_name": values[1],
            "display_name": values[2],
            "number_code": values[3],
            "address": values[4],
            "phone": phone,
            "email": email,
            "tax_identity": tax_identity,
            "bank_details": dict(bank_details or {}),
            "logo_path": logo_path,
            "expected_version": expected_version,
        }
        columns = [
            "issuer_key", "legal_name", "display_name", "number_code", "address",
            "phone", "email", "tax_identity", "bank_details", "logo_path",
            "profile_version", "created_at", "updated_at",
        ]
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(
                        cursor, "issuer.upsert", idempotency_key, request
                    )
                    if replay is not None:
                        return replay
                    cursor.execute(
                        "SELECT profile_version, number_code FROM project_issuer_profiles "
                        "WHERE issuer_key = %s FOR UPDATE",
                        (values[0],),
                    )
                    current = cursor.fetchone()
                    if current is None:
                        if expected_version != 0:
                            raise ProjectDocumentConflict("issuer profile version conflict")
                        cursor.execute(
                            """
                            INSERT INTO project_issuer_profiles (
                                issuer_key, legal_name, display_name, number_code, address,
                                phone, email, tax_identity, bank_details, logo_path,
                                created_by, updated_by
                            ) VALUES (
                                %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s,
                                %s::jsonb, %s::jsonb
                            )
                            RETURNING issuer_key, legal_name, display_name, number_code,
                                      address, phone, email, tax_identity, bank_details,
                                      logo_path, profile_version, created_at, updated_at
                            """,
                            (*values, actor_json),
                        )
                        event_type = "issuer.created"
                    else:
                        if int(current[0]) != expected_version:
                            raise ProjectDocumentConflict("issuer profile version conflict")
                        if str(current[1]) != values[3]:
                            raise ProjectDocumentConflict(
                                "issuer number_code is immutable after profile creation"
                            )
                        cursor.execute(
                            """
                            UPDATE project_issuer_profiles SET
                                legal_name = %s, display_name = %s,
                                address = %s, phone = %s, email = %s, tax_identity = %s,
                                bank_details = %s::jsonb, logo_path = %s,
                                profile_version = profile_version + 1,
                                updated_by = %s::jsonb, updated_at = NOW()
                            WHERE issuer_key = %s AND profile_version = %s
                            RETURNING issuer_key, legal_name, display_name, number_code,
                                      address, phone, email, tax_identity, bank_details,
                                      logo_path, profile_version, created_at, updated_at
                            """,
                            (
                                values[1], values[2], values[4], phone, email,
                                tax_identity, bank_json, logo_path, actor_json, values[0],
                                expected_version,
                            ),
                        )
                        if cursor.rowcount != 1:
                            raise ProjectDocumentConflict("issuer profile version conflict")
                        event_type = "issuer.updated"
                    row = cursor.fetchone()
                    profile = _row_dict(None, columns, row) or {}
                    profile_json, _ = _json(profile, label="issuer profile")
                    cursor.execute(
                        """
                        INSERT INTO project_issuer_profile_events (
                            issuer_key, event_type, profile_version, event_data, actor
                        ) VALUES (%s, %s, %s, %s::jsonb, %s::jsonb)
                        """,
                        (
                            values[0], event_type, profile["profile_version"],
                            profile_json, actor_json,
                        ),
                    )
                    return self._complete(cursor, key_hash, profile)
        except (ProjectDocumentError, ValueError):
            raise
        except Exception as exc:
            if "issuer number_code is immutable after profile creation" in str(exc):
                raise ProjectDocumentConflict(
                    "issuer number_code is immutable after profile creation"
                ) from exc
            if "uq_project_issuer_profiles_number_code" in str(exc):
                raise ProjectDocumentConflict("issuer number_code already exists") from exc
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def get_issuer_profile(self, issuer_key: str) -> dict[str, Any]:
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    cursor.execute(
                        """
                        SELECT issuer_key, legal_name, display_name, number_code,
                               address, phone, email, tax_identity, bank_details,
                               logo_path, profile_version, created_at, updated_at
                        FROM project_issuer_profiles WHERE issuer_key = %s
                        """,
                        (issuer_key,),
                    )
                    row = cursor.fetchone()
            if not row:
                raise ProjectDocumentNotFound("issuer profile not found")
            return _row_dict(None, [
                "issuer_key", "legal_name", "display_name", "number_code", "address",
                "phone", "email", "tax_identity", "bank_details", "logo_path",
                "profile_version", "created_at", "updated_at",
            ], row) or {}
        except ProjectDocumentError:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def create_project_with_sales_order(
        self,
        values: Mapping[str, Any],
        *,
        idempotency_key: str,
        actor: Mapping[str, Any],
        with_sales_order: bool = True,
    ) -> dict[str, Any]:
        command = dict(values)
        name = str(command.get("name") or "").strip()
        client_name = str(command.get("client_name") or "").strip()
        issuer_key = str(command.get("issuer_key") or "").strip()
        wallet = str(command.get("wallet") or "").strip()
        company = str(command.get("company") or "").strip()
        referral_name = str(command.get("referral_name") or "").strip()
        if len(referral_name) > 200 or any(ord(char) < 32 or ord(char) == 127 for char in referral_name):
            raise ValueError("referral_name must be at most 200 characters without control characters")
        if not name or not client_name or not issuer_key or not wallet or not company:
            raise ValueError(
                "name, client_name, issuer_key, wallet, and company are required"
            )
        if not is_canonical_wallet_company_pair(wallet, company):
            raise ValueError("wallet and company pair is unsupported")
        status = str(command.get("status") or "active")
        if status not in PROJECT_STATUSES:
            raise ValueError("unsupported project status")
        actor_json, _ = _actor(actor)
        project_id = str(uuid.uuid4())
        document_id = str(uuid.uuid4())
        request = {"values": command}
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(cursor, "project.create", idempotency_key, request)
                    if replay is not None:
                        return replay
                    persisted_command = _project_lifecycle_values(
                        {**command, "status": status},
                        today=lambda: _instant(self._now()).astimezone(JAKARTA).date(),
                    )
                    cursor.execute(
                        "SELECT EXISTS(SELECT 1 FROM project_issuer_profiles WHERE issuer_key = %s)",
                        (issuer_key,),
                    )
                    if not bool(cursor.fetchone()[0]):
                        raise ValueError("issuer_key is not available")
                    cursor.execute(
                        """
                        INSERT INTO projects (
                            id, name, client_name, client_company, client_address,
                            client_contact, issuer_key, wallet, company, status,
                            start_date, completion_date, contract_notes,
                            created_by, updated_by, referral_name
                        ) VALUES (
                            %s, %s, %s, NULLIF(%s, ''), NULLIF(%s, ''),
                            NULLIF(%s, ''), %s, NULLIF(%s, ''), NULLIF(%s, ''),
                            %s, %s, %s, NULLIF(%s, ''), %s::jsonb, %s::jsonb, NULLIF(%s, '')
                        ) RETURNING """ + _SELECT_PROJECT,  # nosec B608 -- selected columns are module constants
                        (
                            project_id, name, client_name,
                            str(command.get("client_company") or "").strip(),
                            str(command.get("client_address") or "").strip(),
                            str(command.get("client_contact") or "").strip(),
                            issuer_key,
                            wallet,
                            company,
                            persisted_command["status"],
                            persisted_command.get("start_date"),
                            persisted_command.get("completion_date"),
                            str(command.get("contract_notes") or "").strip(),
                            actor_json, actor_json, referral_name,
                        ),
                    )
                    project = _row_dict(cursor, _PROJECT_COLUMNS, cursor.fetchone()) or {}
                    self._event(
                        cursor,
                        project_id=project_id,
                        event_type="project.created",
                        actor_json=actor_json,
                        data={"project": project},
                    )
                    sales_order = None
                    if with_sales_order:
                        sales_order_values = self._numeric_document_values(
                            self._with_document_defaults(
                                "sales_order",
                                {
                                    "valid_until": command.get("sales_order_valid_until"),
                                    "tax_percent": command.get("tax_percent", 0),
                                },
                            )
                        )
                        template_key, template_version, payment_profile_key = self._document_identity(
                            sales_order_values, company=company, issuer_key=issuer_key,
                        )
                        sales_order_values.update({
                            "template_key": template_key,
                            "template_version": template_version,
                            "payment_profile_key": payment_profile_key,
                        })
                        sales_order = self._insert_document(
                            cursor,
                            document_id=document_id,
                            project_id=project_id,
                            issuer_key=issuer_key,
                            document_type="sales_order",
                            invoice_kind=None,
                            values=sales_order_values,
                            actor_json=actor_json,
                        )
                        self._event(
                            cursor,
                            project_id=project_id,
                            document_id=document_id,
                            event_type="document.created",
                            actor_json=actor_json,
                            data={"document_type": "sales_order", "automatic": True},
                        )
                    return self._complete(
                        cursor,
                        key_hash,
                        {"project": project, "sales_order": sales_order},
                    )
        except (ProjectDocumentError, ValueError, TypeError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def list_projects(self, connection: Any | None = None) -> list[dict[str, Any]]:
        owns_connection = connection is None
        try:
            connection = connection if connection is not None else self._connect()
            if owns_connection:
                connection.autocommit = True
            with connection.cursor() as cursor:
                cursor.execute("SELECT " + _SELECT_PROJECT + " FROM projects ORDER BY created_at DESC, id")  # nosec B608 -- selected columns are module constants
                rows = cursor.fetchall()
            return [_row_dict(None, _PROJECT_COLUMNS, row) or {} for row in rows]
        except ProjectDocumentError:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc
        finally:
            if owns_connection and connection is not None:
                close = getattr(connection, "close", None)
                if callable(close):
                    close()

    def get_project(self, project_id: str) -> dict[str, Any]:
        try:
            with self._connect() as connection:
                connection.autocommit = True
                with connection.cursor() as cursor:
                    cursor.execute("SELECT " + _SELECT_PROJECT + " FROM projects WHERE id = %s", (project_id,))  # nosec B608 -- selected columns are module constants
                    row = cursor.fetchone()
            if not row:
                raise ProjectDocumentNotFound("project not found")
            return _row_dict(None, _PROJECT_COLUMNS, row) or {}
        except ProjectDocumentError:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def get_project_commercial_totals(self, project_id: str) -> dict[str, int]:
        """Return an issuance-safe prefill view for a FINAL invoice draft.

        This is a read model only. ``issue_document`` re-locks and revalidates the
        same commercial invariants before allocating an official number.
        """

        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    cursor.execute("SELECT 1 FROM projects WHERE id = %s", (project_id,))
                    if not cursor.fetchone():
                        raise ProjectDocumentNotFound("project not found")
                    agreed = self._agreed_value(cursor, project_id)
                    if not agreed:
                        raise ProjectDocumentConflict("project has no quotation value yet")
                    contract_total = agreed["total"]
                    cursor.execute(
                        """
                        SELECT invoice_kind, immutable_snapshot
                        FROM project_documents
                        WHERE project_id = %s
                          AND document_type = 'invoice'
                          AND status = 'issued'
                        ORDER BY id
                        """,
                        (project_id,),
                    )
                    invoices = cursor.fetchall()
                    if any(str(kind) == "FINAL" for kind, _snapshot in invoices):
                        raise ProjectDocumentConflict("a live FINAL invoice already exists")
                    invoiced_non_final = sum(
                        self._issued_snapshot_total(snapshot, label="prior invoice")
                        for kind, snapshot in invoices
                        if str(kind) in {"DP", "PROGRESS"}
                    )
                    residual = contract_total - invoiced_non_final
                    if residual <= 0:
                        raise ProjectDocumentConflict(
                            "FINAL invoice residual must be positive"
                        )
                    return {
                        "contract_total": contract_total,
                        "invoiced_non_final": invoiced_non_final,
                        "residual": residual,
                    }
        except ProjectDocumentError:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def list_receipt_candidates(self, project_id: str) -> list[dict[str, Any]]:
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    cursor.execute("SELECT 1 FROM projects WHERE id = %s", (project_id,))
                    if not cursor.fetchone():
                        raise ProjectDocumentNotFound("project not found")
                    cursor.execute(
                        """
                        WITH receipt_allocations AS (
                            SELECT allocation.ledger_source_key, SUM(allocation.amount) AS amount
                            FROM project_document_allocations allocation
                            JOIN project_documents receipt ON receipt.id = allocation.document_id
                            WHERE receipt.status <> 'void'
                            GROUP BY allocation.ledger_source_key
                        ), candidates AS (
                            SELECT ledger.source_key,
                                   ledger.transaction_date,
                                   ledger.amount,
                                   COALESCE(NULLIF(ledger.description, ''), NULLIF(ledger.project, ''), 'Pemasukan Project') AS description
                            FROM financial_ledger ledger
                            WHERE ledger.project_id = %s
                              AND ledger.transaction_type = 'Pemasukan'
                              AND ledger.is_valid = TRUE
                              AND NOT (ledger.payload ? 'canonical_transaction_id')
                            UNION ALL
                            SELECT 'canonical:' || chain.root_id::text,
                                   (finance_transaction.occurred_at AT TIME ZONE 'Asia/Jakarta')::date,
                                   finance_transaction.amount,
                                   finance_transaction.description
                            FROM (
                                WITH RECURSIVE transaction_chain AS (
                                    SELECT root.id AS root_id, root.id AS transaction_id
                                    FROM financial_transactions root
                                    WHERE root.project_id = %s
                                      AND root.revision_of_id IS NULL
                                      AND root.reversal_of_id IS NULL
                                    UNION ALL
                                    SELECT chain.root_id, successor.id
                                    FROM transaction_chain chain
                                    JOIN financial_transactions successor
                                      ON successor.revision_of_id = chain.transaction_id
                                      OR successor.reversal_of_id = chain.transaction_id
                                )
                                SELECT transaction_chain.root_id, transaction_chain.transaction_id
                                FROM transaction_chain
                                WHERE NOT EXISTS (
                                    SELECT 1 FROM financial_transactions successor
                                    WHERE successor.revision_of_id = transaction_chain.transaction_id
                                       OR successor.reversal_of_id = transaction_chain.transaction_id
                                )
                            ) chain
                            JOIN financial_transactions finance_transaction
                              ON finance_transaction.id = chain.transaction_id
                            WHERE finance_transaction.transaction_type = 'inflow'
                              AND finance_transaction.status <> 'reversal'
                        )
                        SELECT candidate.source_key, candidate.transaction_date, candidate.amount,
                               candidate.description, COALESCE(allocation.amount, 0)
                        FROM candidates candidate
                        LEFT JOIN receipt_allocations allocation
                          ON allocation.ledger_source_key = candidate.source_key
                        WHERE candidate.amount - COALESCE(allocation.amount, 0) > 0
                        ORDER BY candidate.transaction_date DESC NULLS LAST, candidate.source_key
                        """,
                        (project_id, project_id),
                    )
                    return [
                        {
                            "source_key": str(source_key),
                            "transaction_date": transaction_date.isoformat() if transaction_date else None,
                            "description": str(description),
                            "amount": int(amount),
                            "allocated_amount": int(allocated or 0),
                            "available_amount": int(amount) - int(allocated or 0),
                        }
                        for source_key, transaction_date, amount, description, allocated
                        in cursor.fetchall()
                    ]
        except ProjectDocumentError:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    @staticmethod
    def _quotation_metadata(row: Sequence[Any] | None) -> dict[str, Any] | None:
        result = _row_dict(None, _QUOTATION_COLUMNS, row)
        if result is None:
            return None
        for field in ("created_by", "updated_by", "accepted_snapshot"):
            result[field] = _safe_json_object(result.get(field)) if result.get(field) else None
        for field in ("lines", "installment_schedule"):
            result[field] = _safe_json_array(result.get(field))
        for field in ("sales_order_id", "revision_of_id", "dp_invoice_id"):
            result[field] = str(result[field]) if result.get(field) else None
        if result.get("deposit_percent") is not None:
            exact_deposit = Decimal(str(result["deposit_percent"]))
            result["deposit_percent"] = int(exact_deposit)
        return result

    @staticmethod
    def _quotation_template(company: str) -> str:
        canonical = str(company or "").strip()
        if canonical == "HOLLA":
            return "HOLLAWALL"
        if canonical == "HOJJA":
            return "HOJJA"
        if canonical == "TEXTURIN-Surabaya":
            return "TEXTURIN-SURABAYA"
        if canonical == "TEXTURIN-Bali":
            return "TEXTURIN-BALI"
        raise ValueError("project company has no supported quotation template")

    @staticmethod
    def _commercial_line_meta(line: Mapping[str, Any]) -> dict[str, Any]:
        """Preserve only validated semantic metadata around the monetary spine."""
        source = _safe_json_object(line.get("commercial_meta")) or {}
        source.update({key: line[key] for key in (
            "pricing_mode", "width", "height", "dimension_unit", "raw_area_m2",
            "billed_area_m2", "area_rounding", "area_override_reason",
            "display_quantity", "original_price", "asset_ref",
        ) if key in line})
        if not source:
            return {}
        pricing_mode = str(source.get("pricing_mode") or "").strip().lower()
        if pricing_mode not in {"area_rate", "ppm_area", "fixed_artwork", "fixed_fee"}:
            raise DocumentCalculationError("commercial_meta pricing_mode is invalid")
        result: dict[str, Any] = {"pricing_mode": pricing_mode}
        for field in ("width", "height", "raw_area_m2", "billed_area_m2", "display_quantity"):
            value = source.get(field)
            if value not in (None, ""):
                precision = 8 if field in {"width", "height", "raw_area_m2"} else 4
                parsed = decimal_value(
                    value, field=f"commercial_meta {field}", minimum=Decimal("0"),
                    maximum=QUANTITY_MAX, max_fractional_digits=precision,
                )
                result[field] = format(parsed.normalize(), "f")
        original_price = source.get("original_price")
        if original_price not in (None, ""):
            result["original_price"] = integer_rupiah(original_price, field="commercial_meta original_price")
        if pricing_mode == "fixed_artwork":
            line_discount = decimal_value(
                line.get("line_discount_percent", line.get("discount_percent", 0)) or 0,
                field="line discount", maximum=PERCENT_MAX, max_fractional_digits=4,
            )
            if line_discount != 0:
                raise DocumentCalculationError(
                    "an agreed artwork price cannot receive a second line discount"
                )
        dimension_unit = str(source.get("dimension_unit") or "").strip().lower()
        if dimension_unit:
            if dimension_unit not in {"m", "cm", "mm"}:
                raise DocumentCalculationError("commercial_meta dimension_unit is invalid")
            result["dimension_unit"] = dimension_unit
        area_rounding = str(source.get("area_rounding") or "").strip().lower()
        if area_rounding:
            if area_rounding not in {"exact", "truncate", "half_up", "manual_override"}:
                raise DocumentCalculationError("commercial_meta area_rounding is invalid")
            result["area_rounding"] = area_rounding
        for field in ("area_override_reason", "asset_ref"):
            value = source.get(field)
            if value not in (None, ""):
                text = str(value).strip()
                if len(text) > 2048:
                    raise DocumentCalculationError(f"commercial_meta {field} is too long")
                result[field] = text
        if area_rounding == "manual_override" and not result.get("area_override_reason"):
            raise DocumentCalculationError("commercial_meta area_override_reason is required")
        return {"commercial_meta": result}

    @staticmethod
    def _deposit_percent(template_key: Any) -> int:
        return int(commercial_policy(template_key).get("default_deposit_percent") or 0)

    @classmethod
    def _validate_deposit_terms(
        cls, expected: Decimal, payment_terms: Any, content_notes: Any,
    ) -> None:
        text = "\n".join(str(value or "") for value in (payment_terms, content_notes))
        patterns = (
            r"(?i)\b(?:dp|down\s*payment|deposit|uang\s*muka|signature\s*fee)\s*(?:sebesar\s*)?(\d+(?:[.,]\d+)?)\s*%",
            r"(?i)(\d+(?:[.,]\d+)?)\s*%\s*(?:dp|down\s*payment|deposit|uang\s*muka|signature\s*fee)\b",
        )
        declared = {
            Decimal(match.replace(",", "."))
            for pattern in patterns
            for match in re.findall(pattern, text)
        }
        if any(value != expected for value in declared):
            raise ValueError("deposit percentage conflicts with quotation terms")

    @classmethod
    def _validate_deal_deposit(cls, expected_value: Any, value: Any) -> Decimal:
        rate = decimal_value(
            value, field="DP percent", minimum=Decimal("0.0001"),
            maximum=Decimal("99.9999"), max_fractional_digits=4,
        )
        expected = Decimal(str(expected_value))
        if rate != expected:
            raise ProjectDocumentConflict(
                f"DP percent must match sent quotation ({expected}%)"
            )
        return rate

    @classmethod
    def _quotation_values(
        cls,
        values: Mapping[str, Any],
        *,
        company: str,
    ) -> dict[str, Any]:
        supplied = dict(values)
        template_key = cls._quotation_template(company)
        requested_template = str(supplied.get("template_key") or template_key).strip().upper()
        if requested_template != template_key:
            raise ValueError("template_key must match the project company")
        template_version = str(supplied.get("template_version") or "commercial-v3").strip()
        if template_version != "commercial-v3":
            raise ValueError("template_version is unsupported")
        payment_profile_key = str(supplied.get("payment_profile_key") or "").strip()
        if len(payment_profile_key) > 128:
            raise ValueError("payment_profile_key is too long")
        channel = str(supplied.get("channel") or "whatsapp").strip().lower()
        if channel not in {"whatsapp", "phone", "email", "meeting", "other"}:
            raise ValueError("unsupported quotation channel")
        notes = str(supplied.get("negotiation_notes") or "").strip()
        subject = str(supplied.get("subject") or "").strip()
        recipient_name = str(supplied.get("recipient_name") or "").strip()
        recipient_company = str(supplied.get("recipient_company") or "").strip()
        recipient_address = str(supplied.get("recipient_address") or "").strip()
        recipient_contact = str(supplied.get("recipient_contact") or "").strip()
        project_name = str(supplied.get("project_name") or "").strip()
        payment_terms = str(supplied.get("payment_terms") or "").strip()
        content_notes = str(supplied.get("content_notes") or "").strip()
        deposit_percent = decimal_value(
            supplied.get("deposit_percent", cls._deposit_percent(template_key)),
            field="DP percent", minimum=Decimal("1"),
            maximum=Decimal("99"), max_fractional_digits=0,
        )
        cls._validate_deposit_terms(deposit_percent, payment_terms, content_notes)
        if any(len(value) > 10_000 for value in (
            notes, subject, recipient_name, recipient_company, recipient_address,
            recipient_contact, project_name, payment_terms, content_notes,
        )):
            raise ValueError("quotation text is too long")
        valid_until = supplied.get("valid_until")
        if isinstance(valid_until, str) and valid_until:
            valid_until = date.fromisoformat(valid_until)
        image = _project_image_url(supplied.get("project_image_url"))
        lines = supplied.get("lines")
        canva_url = str(supplied.get("canva_url") or "").strip() or None
        if canva_url and (
            len(canva_url) > 2048
            or not re.fullmatch(r"https://(?:www\.)?canva\.com/[^\s]+", canva_url, re.IGNORECASE)
        ):
            raise ValueError("quotation Canva URL must use https://canva.com")

        discount_mode = str(supplied.get("discount_mode") or "none").strip().lower()
        if discount_mode not in {"none", "fixed", "percent"}:
            raise ValueError("discount_mode must be none, fixed, or percent")
        discount_value = supplied.get("discount_value", 0)
        discount_amount = integer_rupiah(discount_value, field="quotation discount") if discount_mode == "fixed" else 0
        discount_percent = discount_value if discount_mode == "percent" else "0"
        tax_percent = supplied.get("tax_percent", "0")

        if lines is not None:
            calculation_lines = [
                {
                    **line,
                    "line_discount_percent": line.get(
                        "line_discount_percent", line.get("discount_percent", 0)
                    ),
                }
                if isinstance(line, Mapping) else line
                for line in lines
            ]
            totals = calculate_document_totals(
                calculation_lines,
                document_discount_amount=discount_amount,
                document_discount_percent=discount_percent,
                tax_percent=tax_percent,
            )
            canonical_lines = [
                {**calculated, **cls._commercial_line_meta(source)}
                for source, calculated in zip(calculation_lines, totals["lines"], strict=True)
            ]
            amount = int(totals["total"])
            discount_value = discount_amount if discount_mode == "fixed" else (
                str(decimal_value(discount_percent, field="quotation discount", maximum=PERCENT_MAX, max_fractional_digits=4))
                if discount_mode == "percent" else 0
            )
            tax_percent = str(decimal_value(tax_percent, field="quotation tax", maximum=PERCENT_MAX, max_fractional_digits=4))
        else:
            if not canva_url:
                raise ValueError("structured quotation lines or quotation Canva URL are required")
            amount = integer_rupiah(supplied.get("amount"), field="quotation amount")
            if amount <= 0:
                raise ValueError("quotation amount must be positive")
            canonical_lines = []
            discount_mode, discount_value, tax_percent = "none", 0, "0"

        return {
            "canva_url": canva_url,
            "amount": amount,
            "channel": channel,
            "negotiation_notes": notes,
            "template_key": template_key,
            "template_version": template_version,
            "payment_profile_key": payment_profile_key or None,
            "recipient_name": recipient_name,
            "recipient_company": recipient_company,
            "recipient_address": recipient_address,
            "recipient_contact": recipient_contact,
            "project_name": project_name,
            "subject": subject,
            "valid_until": valid_until,
            "project_image_url": image,
            "lines": canonical_lines,
            "discount_mode": discount_mode,
            "discount_value": discount_value,
            "tax_percent": tax_percent,
            "deposit_percent": str(deposit_percent),
            "payment_terms": payment_terms,
            "content_notes": content_notes,
        }

    @staticmethod
    def _quotation_input(quotation: Mapping[str, Any]) -> dict[str, Any]:
        """Return editable source values from a stored quotation."""
        return {
            "canva_url": quotation.get("canva_url"),
            "amount": quotation.get("amount"),
            "channel": quotation.get("channel"),
            "negotiation_notes": quotation.get("negotiation_notes"),
            "template_key": quotation.get("template_key"),
            "template_version": quotation.get("template_version"),
            "payment_profile_key": quotation.get("payment_profile_key"),
            "recipient_name": quotation.get("recipient_name"),
            "recipient_company": quotation.get("recipient_company"),
            "recipient_address": quotation.get("recipient_address"),
            "recipient_contact": quotation.get("recipient_contact"),
            "project_name": quotation.get("project_name"),
            "subject": quotation.get("subject"),
            "valid_until": quotation.get("valid_until"),
            "project_image_url": quotation.get("project_image_url"),
            "lines": quotation.get("lines") or None,
            "discount_mode": quotation.get("discount_mode"),
            "discount_value": quotation.get("discount_value"),
            "tax_percent": quotation.get("tax_percent"),
            "deposit_percent": quotation.get("deposit_percent"),
            "payment_terms": quotation.get("payment_terms"),
            "content_notes": quotation.get("content_notes"),
        }

    @staticmethod
    def _load_quotation(cursor: Any, quotation_id: str, *, for_update: bool = False) -> dict[str, Any]:
        cursor.execute(
            "SELECT " + _SELECT_QUOTATION + " FROM project_quotation_handoffs WHERE id = %s" +  # nosec B608 -- internal column/lock constants
            (" FOR UPDATE" if for_update else ""),
            (quotation_id,),
        )
        quotation = ProjectDocumentRepository._quotation_metadata(cursor.fetchone())
        if not quotation:
            raise ProjectDocumentNotFound("quotation not found")
        return quotation

    @staticmethod
    def _fixed_quotation_discount(quotation: Mapping[str, Any]) -> int:
        if str(quotation.get("discount_mode") or "none") != "fixed":
            return 0
        exact = Decimal(str(quotation.get("discount_value") or 0))
        if exact != exact.to_integral_value():
            raise DocumentCalculationError("fixed quotation discount must be integer rupiah")
        return bounded_idr(int(exact), field="discount_value")

    @staticmethod
    def _quotation_totals(quotation: Mapping[str, Any]) -> dict[str, Any]:
        mode = str(quotation.get("discount_mode") or "none")
        value = quotation.get("discount_value") or 0
        return calculate_document_totals(
            quotation.get("lines") or [],
            document_discount_amount=ProjectDocumentRepository._fixed_quotation_discount(quotation),
            document_discount_percent=value if mode == "percent" else 0,
            tax_percent=quotation.get("tax_percent") or 0,
        )

    @staticmethod
    def _insert_quotation(
        cursor: Any, *, quotation_id: str, project_id: str, version: int,
        values: Mapping[str, Any], actor_json: str, revision_of_id: str | None = None,
        official_number: str | None = None, issued_at: datetime | None = None,
    ) -> dict[str, Any]:
        cursor.execute(
            """INSERT INTO project_quotation_handoffs (
                   id, project_id, version, canva_url, amount, channel,
                   negotiation_notes, template_key, subject, valid_until,
                   recipient_name, recipient_company, recipient_address,
                   recipient_contact, project_name,
                   project_image_url, lines, discount_mode, discount_value,
                   tax_percent, deposit_percent, payment_terms, content_notes, revision_of_id,
                   template_version, payment_profile_key, created_by, updated_by,
                   official_number, issued_at
               ) VALUES (
                   %s, %s, %s, %s, %s, %s, NULLIF(%s, ''), %s, NULLIF(%s, ''), %s,
                   NULLIF(%s, ''), NULLIF(%s, ''), NULLIF(%s, ''), NULLIF(%s, ''), NULLIF(%s, ''),
                   %s, %s::jsonb, %s, %s, %s, %s, NULLIF(%s, ''), NULLIF(%s, ''), %s,
                   %s, NULLIF(%s, ''), %s::jsonb, %s::jsonb, %s, %s
               ) RETURNING """ + _SELECT_QUOTATION,  # nosec B608 -- internal column constant
            (
                quotation_id, project_id, version, values["canva_url"], values["amount"],
                values["channel"], values["negotiation_notes"], values["template_key"],
                values["subject"], values["valid_until"], values["recipient_name"],
                values["recipient_company"], values["recipient_address"],
                values["recipient_contact"], values["project_name"], values["project_image_url"],
                json.dumps(values["lines"]), values["discount_mode"], values["discount_value"],
                values["tax_percent"], values["deposit_percent"],
                values["payment_terms"], values["content_notes"],
                revision_of_id, values["template_version"], values.get("payment_profile_key"),
                actor_json, actor_json, official_number, issued_at,
            ),
        )
        return ProjectDocumentRepository._quotation_metadata(cursor.fetchone()) or {}

    def list_project_quotations(self, project_id: str) -> list[dict[str, Any]]:
        try:
            with self._connect() as connection:
                connection.autocommit = True
                with connection.cursor() as cursor:
                    cursor.execute(
                        "SELECT " + _SELECT_QUOTATION +  # nosec B608 -- internal column constant
                        " FROM project_quotation_handoffs WHERE project_id = %s ORDER BY version DESC",
                        (project_id,),
                    )
                    return [self._quotation_metadata(row) or {} for row in cursor.fetchall()]
        except ProjectDocumentError:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project quotation database unavailable: {type(exc).__name__}"
            ) from exc

    def _render_quotation_snapshot(
        self,
        cursor: Any,
        quotation: Mapping[str, Any],
        *,
        instant: datetime,
    ) -> tuple[dict[str, Any], bytes, str]:
        if self._renderer is None:
            raise ProjectDocumentUnavailable("document renderer is not configured")
        if not quotation.get("lines"):
            raise ProjectDocumentConflict("legacy Canva quotation has no structured PDF artifact")
        cursor.execute(
            "SELECT " + _SELECT_PROJECT + " FROM projects WHERE id = %s",  # nosec B608
            (quotation["project_id"],),
        )
        project = _row_dict(cursor, _PROJECT_COLUMNS, cursor.fetchone())
        if not project:
            raise ProjectDocumentNotFound("quotation project not found")
        issuer_columns = [
            "issuer_key", "legal_name", "display_name", "number_code", "address",
            "phone", "email", "tax_identity", "bank_details", "logo_path",
            "profile_version", "created_at", "updated_at",
        ]
        cursor.execute(
            "SELECT " + ", ".join(issuer_columns) +  # nosec B608
            " FROM project_issuer_profiles WHERE issuer_key = %s",
            (project["issuer_key"],),
        )
        issuer = _row_dict(cursor, issuer_columns, cursor.fetchone())
        if not issuer:
            raise ProjectDocumentNotFound("quotation issuer not found")
        for field in ("created_by", "updated_by"):
            project[field] = _safe_json_object(project.get(field))
        project["name"] = quotation.get("project_name") or project.get("name")
        project["client_name"] = quotation.get("recipient_name") or project.get("client_name")
        project["client_company"] = quotation.get("recipient_company") or project.get("client_company")
        project["client_address"] = quotation.get("recipient_address") or project.get("client_address")
        project["client_contact"] = quotation.get("recipient_contact") or project.get("client_contact")
        issued_at = quotation.get("issued_at")
        issue_date = (
            issued_at if isinstance(issued_at, datetime) else instant
        ).astimezone(JAKARTA).date()
        valid_until = quotation.get("valid_until")
        if not valid_until:
            validity_days = int(
                commercial_policy(quotation.get("template_key"))["default_validity_days"]
            )
            valid_until = issue_date + timedelta(days=validity_days)
        document = {
            "id": quotation["id"], "project_id": quotation["project_id"],
            "issuer_key": project["issuer_key"], "document_type": "quotation",
            "status": quotation.get("status") or "draft",
            "official_number": quotation.get("official_number")
                or (f"QTN/{quotation['version']:03d}" if quotation.get("sent_at") else None),
            "issue_date": issue_date, "valid_until": valid_until,
            "template_key": quotation.get("template_key"),
            "template_version": quotation.get("template_version"),
            "payment_profile_key": quotation.get("payment_profile_key"),
            "document_discount_amount": self._fixed_quotation_discount(quotation),
            "document_discount_percent": str(quotation.get("discount_value") or 0)
                if quotation.get("discount_mode") == "percent" else "0",
            "tax_percent": str(quotation.get("tax_percent") or "0"),
            "deposit_percent": str(quotation.get("deposit_percent")),
            "notes": quotation.get("content_notes"),
            "payment_terms": quotation.get("payment_terms"),
            "project_image_url": quotation.get("project_image_url"),
        }
        snapshot = _plain({
            "schema_version": 2, "issued_at": instant,
            "issuer": issuer, "project": project, "document": document,
            "lines": quotation.get("lines") or [], "allocations": [],
            "totals": self._quotation_totals(quotation),
        })
        rendered = self._renderer(snapshot)
        if not isinstance(rendered, tuple) or len(rendered) != 2 or not isinstance(rendered[0], bytes):
            raise ProjectDocumentUnavailable("document renderer must return (pdf_bytes, renderer_version)")
        pdf, renderer_version = rendered
        if not pdf.startswith(b"%PDF-"):
            raise ProjectDocumentUnavailable("document renderer returned invalid PDF bytes")
        return snapshot, pdf, str(renderer_version)

    def _quotation_number(self, cursor: Any, template_key: str) -> tuple[str, datetime]:
        instant = _instant(self._now())
        key, year = str(template_key).upper(), instant.astimezone(JAKARTA).year
        cursor.execute(
            """INSERT INTO project_quotation_number_counters (
                   template_key, calendar_year, last_value
               ) VALUES (%s, %s, 1)
               ON CONFLICT (template_key, calendar_year)
               DO UPDATE SET last_value = project_quotation_number_counters.last_value + 1,
                             updated_at = NOW()
               RETURNING last_value""",
            (key, year),
        )
        counter = cursor.fetchone()
        if not counter:
            raise ProjectDocumentUnavailable("quotation number allocation failed")
        return f"QTN/{key}/{year}/{int(counter[0]):06d}", instant

    def _number_quotation(self, cursor: Any, quotation_id: str, template_key: str) -> dict[str, Any]:
        number, instant = self._quotation_number(cursor, template_key)
        cursor.execute(
            "UPDATE project_quotation_handoffs SET official_number = %s, issued_at = %s, "
            "lock_version = lock_version + 1 WHERE id = %s RETURNING " + _SELECT_QUOTATION,  # nosec B608 -- internal column constant
            (number, instant, quotation_id),
        )
        return self._quotation_metadata(cursor.fetchone()) or {}

    @staticmethod
    def _quotation_artifact(cursor: Any, quotation_id: str) -> dict[str, Any] | None:
        cursor.execute(
            """SELECT byte_size, sha256, pdf_bytes, renderer_version, template_key
               FROM project_quotation_artifacts WHERE quotation_id = %s""",
            (quotation_id,),
        )
        row = cursor.fetchone()
        if not row:
            return None
        byte_size, sha256, pdf, renderer_version, template_key = row
        if not isinstance(pdf, bytes):
            pdf = bytes(pdf)
        if len(pdf) != int(byte_size) or hashlib.sha256(pdf).hexdigest() != str(sha256):
            raise ProjectDocumentUnavailable("persisted quotation artifact integrity validation failed")
        return {
            "bytes": pdf, "byte_size": int(byte_size), "sha256": str(sha256),
            "renderer_version": str(renderer_version), "template_key": str(template_key),
        }

    def render_project_quotation(self, quotation_id: str) -> dict[str, Any]:
        """Return persisted bytes for sent quotations; render drafts on demand."""
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    quotation = self._load_quotation(cursor, quotation_id)
                    # A draft is still being edited, so an earlier "sent" copy
                    # is history rather than the current PDF.
                    artifact = (
                        None if quotation.get("status") == "draft"
                        else self._quotation_artifact(cursor, quotation_id)
                    )
                    if artifact is None:
                        _, pdf, renderer_version = self._render_quotation_snapshot(
                            cursor, quotation, instant=_instant(self._now()),
                        )
                        artifact = {
                            "bytes": pdf, "byte_size": len(pdf),
                            "sha256": hashlib.sha256(pdf).hexdigest(),
                            "renderer_version": renderer_version,
                            "template_key": str(quotation["template_key"]),
                        }
                    artifact["filename"] = (
                        f"quotation-{str(artifact['template_key']).lower()}-v{quotation['version']}.pdf"
                    )
                    return artifact
        except ProjectDocumentError:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project quotation render unavailable: {type(exc).__name__}"
            ) from exc

    def create_project_quotation(
        self, project_id: str, *, values: Mapping[str, Any],
        idempotency_key: str, actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        actor_json, _ = _actor(actor)
        quotation_id = str(uuid.uuid4())
        request = {"project_id": project_id, "values": dict(values)}
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(cursor, "quotation.create", idempotency_key, request)
                    if replay is not None:
                        return replay
                    cursor.execute(
                        "SELECT status, company, issuer_key FROM projects WHERE id = %s FOR UPDATE", (project_id,)
                    )
                    project = cursor.fetchone()
                    if not project:
                        raise ProjectDocumentNotFound("project not found")
                    if str(project[0]) in {"completed", "cancelled"}:
                        raise ProjectDocumentConflict("quotation project must be open")
                    canonical_values = dict(values)
                    canonical_values.setdefault("payment_profile_key", str(project[2]))
                    prepared = self._quotation_values(canonical_values, company=str(project[1]))
                    cursor.execute(
                        """SELECT id, version, status FROM project_quotation_handoffs
                           WHERE project_id = %s ORDER BY version DESC LIMIT 1 FOR UPDATE""",
                        (project_id,),
                    )
                    latest = cursor.fetchone()
                    if latest and str(latest[2]) in {"draft", "sent", "accepted"}:
                        raise ProjectDocumentConflict(
                            "latest quotation must be rejected or revised before creating a new version"
                        )
                    version = int(latest[1]) + 1 if latest else 1
                    number, instant = (
                        self._quotation_number(cursor, prepared["template_key"])
                        if prepared["lines"] else (None, None)
                    )
                    quotation = self._insert_quotation(
                        cursor, quotation_id=quotation_id, project_id=project_id,
                        version=version, values=prepared, actor_json=actor_json,
                        official_number=number, issued_at=instant,
                    )
                    cursor.execute(
                        """INSERT INTO project_quotation_events (quotation_id, event_type, actor, data)
                           VALUES (%s, 'quotation.created', %s::jsonb, %s::jsonb)""",
                        (quotation_id, actor_json, json.dumps({"version": version, "amount": prepared["amount"]})),
                    )
                    return self._complete(cursor, key_hash, quotation)
        except (ProjectDocumentError, DocumentCalculationError, ValueError, TypeError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project quotation database unavailable: {type(exc).__name__}"
            ) from exc

    def update_project_quotation(
        self, quotation_id: str, *, changes: Mapping[str, Any], expected_version: int,
        idempotency_key: str, actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        actor_json, _ = _actor(actor)
        request = {"quotation_id": quotation_id, "changes": dict(changes),
                   "expected_version": expected_version}
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(cursor, "quotation.update", idempotency_key, request)
                    if replay is not None:
                        return replay
                    cursor.execute(
                        "SELECT " + _SELECT_QUOTATION +  # nosec B608 -- internal column constant
                        " FROM project_quotation_handoffs WHERE id = %s FOR UPDATE",
                        (quotation_id,),
                    )
                    current = self._quotation_metadata(cursor.fetchone())
                    if not current:
                        raise ProjectDocumentNotFound("quotation not found")
                    if int(current["lock_version"]) != expected_version:
                        raise ProjectDocumentConflict("quotation version is stale")
                    if current["status"] not in {"draft", "sent", "accepted"}:
                        raise ProjectDocumentConflict("quotation cannot be edited from its current status")
                    cursor.execute("SELECT company FROM projects WHERE id = %s FOR SHARE", (current["project_id"],))
                    company = cursor.fetchone()
                    if not company:
                        raise ProjectDocumentNotFound("project not found")
                    merged = self._quotation_input(current)
                    merged.update(dict(changes))
                    prepared = self._quotation_values(merged, company=str(company[0]))
                    reopened = current["status"] != "draft"
                    if reopened:
                        cursor.execute(
                            """UPDATE project_quotation_handoffs SET
                                   status = 'draft', sent_at = NULL, decided_at = NULL,
                                   sales_order_id = NULL, dp_invoice_id = NULL,
                                   accepted_snapshot = NULL, installment_schedule = '[]'::jsonb,
                                   updated_by = %s::jsonb, lock_version = lock_version + 1
                               WHERE id = %s AND lock_version = %s""",
                            (actor_json, quotation_id, expected_version),
                        )
                        if cursor.rowcount != 1:
                            raise ProjectDocumentConflict("quotation version is stale")
                    cursor.execute(
                        """UPDATE project_quotation_handoffs SET
                               canva_url = %s, amount = %s, channel = %s,
                               negotiation_notes = NULLIF(%s, ''), template_key = %s,
                               template_version = %s, payment_profile_key = NULLIF(%s, ''),
                               subject = NULLIF(%s, ''), valid_until = %s, project_image_url = %s,
                               recipient_name = NULLIF(%s, ''), recipient_company = NULLIF(%s, ''),
                               recipient_address = NULLIF(%s, ''), recipient_contact = NULLIF(%s, ''),
                               project_name = NULLIF(%s, ''),
                               lines = %s::jsonb, discount_mode = %s, discount_value = %s,
                               tax_percent = %s, deposit_percent = %s,
                               payment_terms = NULLIF(%s, ''),
                               content_notes = NULLIF(%s, ''), updated_by = %s::jsonb,
                               lock_version = lock_version + 1
                           WHERE id = %s AND lock_version = %s
                           RETURNING """ + _SELECT_QUOTATION,  # nosec B608
                        (
                            prepared["canva_url"], prepared["amount"], prepared["channel"],
                            prepared["negotiation_notes"], prepared["template_key"],
                            prepared["template_version"], prepared.get("payment_profile_key"), prepared["subject"],
                            prepared["valid_until"], prepared["project_image_url"], prepared["recipient_name"],
                            prepared["recipient_company"], prepared["recipient_address"],
                            prepared["recipient_contact"], prepared["project_name"], json.dumps(prepared["lines"]),
                            prepared["discount_mode"], prepared["discount_value"], prepared["tax_percent"],
                            prepared["deposit_percent"],
                            prepared["payment_terms"], prepared["content_notes"], actor_json,
                            quotation_id, expected_version + 1 if reopened else expected_version,
                        ),
                    )
                    updated = self._quotation_metadata(cursor.fetchone())
                    if not updated:
                        raise ProjectDocumentConflict("quotation version is stale")
                    if not updated.get("official_number") and updated.get("lines"):
                        updated = self._number_quotation(cursor, quotation_id, prepared["template_key"])
                    cursor.execute(
                        """INSERT INTO project_quotation_events (quotation_id, event_type, actor, data)
                           VALUES (%s, 'quotation.updated', %s::jsonb, %s::jsonb)""",
                        (quotation_id, actor_json, json.dumps({
                            "amount": prepared["amount"], "previous_amount": int(current["amount"]),
                            "previous_status": current["status"],
                        })),
                    )
                    return self._complete(cursor, key_hash, updated)
        except (ProjectDocumentError, DocumentCalculationError, ValueError, TypeError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project quotation database unavailable: {type(exc).__name__}"
            ) from exc

    def revise_project_quotation(
        self, quotation_id: str, *, changes: Mapping[str, Any], expected_version: int,
        idempotency_key: str, actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        actor_json, _ = _actor(actor)
        new_id = str(uuid.uuid4())
        request = {"quotation_id": quotation_id, "changes": dict(changes),
                   "expected_version": expected_version}
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(cursor, "quotation.revise", idempotency_key, request)
                    if replay is not None:
                        return replay
                    cursor.execute(
                        "SELECT " + _SELECT_QUOTATION +  # nosec B608 -- internal column constant
                        " FROM project_quotation_handoffs WHERE id = %s FOR UPDATE",
                        (quotation_id,),
                    )
                    current = self._quotation_metadata(cursor.fetchone())
                    if not current:
                        raise ProjectDocumentNotFound("quotation not found")
                    if int(current["lock_version"]) != expected_version:
                        raise ProjectDocumentConflict("quotation version is stale")
                    if current["status"] not in {"draft", "sent"}:
                        raise ProjectDocumentConflict("quotation cannot be revised from its current status")
                    cursor.execute(
                        "SELECT status, company FROM projects WHERE id = %s FOR UPDATE", (current["project_id"],)
                    )
                    project = cursor.fetchone()
                    if not project or str(project[0]) in {"completed", "cancelled"}:
                        raise ProjectDocumentConflict("quotation project must be open")
                    merged = self._quotation_input(current)
                    merged.update(dict(changes))
                    prepared = self._quotation_values(merged, company=str(project[1]))
                    cursor.execute(
                        """UPDATE project_quotation_handoffs
                           SET status = 'revised', sent_at = COALESCE(sent_at, NOW()), decided_at = NOW(),
                               updated_by = %s::jsonb, lock_version = lock_version + 1
                           WHERE id = %s AND lock_version = %s""",
                        (actor_json, quotation_id, expected_version),
                    )
                    if cursor.rowcount != 1:
                        raise ProjectDocumentConflict("quotation version is stale")
                    revision = self._insert_quotation(
                        cursor, quotation_id=new_id, project_id=str(current["project_id"]),
                        version=int(current["version"]) + 1, values=prepared,
                        actor_json=actor_json, revision_of_id=quotation_id,
                    )
                    cursor.execute(
                        """INSERT INTO project_quotation_events (quotation_id, event_type, actor, data)
                           VALUES (%s, 'quotation.revised', %s::jsonb, %s::jsonb),
                                  (%s, 'quotation.created', %s::jsonb, %s::jsonb)""",
                        (
                            quotation_id, actor_json, json.dumps({"revision_id": new_id}),
                            new_id, actor_json, json.dumps({"revision_of_id": quotation_id,
                                                           "version": revision["version"]}),
                        ),
                    )
                    return self._complete(cursor, key_hash, revision)
        except (ProjectDocumentError, DocumentCalculationError, ValueError, TypeError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project quotation database unavailable: {type(exc).__name__}"
            ) from exc

    def deal_project_quotation(
        self, quotation_id: str, *, dp_percent: Any, remaining_installments: Any,
        expected_version: int, expected_document_id: str, expected_document_version: int,
        idempotency_key: str, actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        supplied_rate = decimal_value(
            dp_percent, field="DP percent", minimum=Decimal("1"),
            maximum=Decimal("99"), max_fractional_digits=0,
        )
        count_value = remaining_installments
        if isinstance(count_value, bool):
            raise ValueError("remaining installments must be an integer")
        try:
            count = int(count_value)
        except (TypeError, ValueError) as exc:
            raise ValueError("remaining installments must be an integer") from exc
        if count < 1 or count > 24:
            raise ValueError("remaining installments must be between 1 and 24")
        actor_json, _ = _actor(actor)
        request = {
            "quotation_id": quotation_id, "dp_percent": str(supplied_rate),
            "remaining_installments": count, "expected_version": expected_version,
            "expected_document_id": expected_document_id,
            "expected_document_version": expected_document_version,
        }
        dp_invoice_id = str(uuid.uuid4())
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(cursor, "quotation.deal", idempotency_key, request)
                    if replay is not None:
                        return replay
                    cursor.execute(
                        "SELECT " + _SELECT_QUOTATION +  # nosec B608 -- internal column constant
                        " FROM project_quotation_handoffs WHERE id = %s FOR UPDATE",
                        (quotation_id,),
                    )
                    quotation = self._quotation_metadata(cursor.fetchone())
                    if not quotation:
                        raise ProjectDocumentNotFound("quotation not found")
                    if quotation["status"] == "accepted" or quotation.get("dp_invoice_id"):
                        raise ProjectDocumentConflict("quotation has already been dealt")
                    if int(quotation["lock_version"]) != expected_version:
                        raise ProjectDocumentConflict("quotation version is stale")
                    if quotation["status"] != "sent":
                        raise ProjectDocumentConflict("quotation must be sent before Deal")
                    if not quotation.get("lines"):
                        raise ProjectDocumentConflict("Deal requires structured lines")
                    rate = self._validate_deal_deposit(
                        quotation.get("deposit_percent"), supplied_rate,
                    )
                    cursor.execute(
                        "SELECT issuer_key, status, company FROM projects WHERE id = %s FOR UPDATE",
                        (quotation["project_id"],),
                    )
                    project = cursor.fetchone()
                    if not project or str(project[1]) not in {"planned", "active"}:
                        raise ProjectDocumentConflict("Deal requires a planned or active project")
                    cursor.execute(
                        """SELECT id, lock_version FROM project_documents
                           WHERE id = %s AND project_id = %s
                             AND document_type = 'sales_order' AND status = 'draft'
                           FOR UPDATE""",
                        (expected_document_id, quotation["project_id"]),
                    )
                    sales_order_row = cursor.fetchone()
                    if not sales_order_row:
                        raise ProjectDocumentConflict("draft Sales Order is required")
                    sales_order_id, sales_order_version = str(sales_order_row[0]), int(sales_order_row[1])
                    if sales_order_id != expected_document_id:
                        raise ProjectDocumentConflict("Sales Order identity is stale")
                    if sales_order_version != expected_document_version:
                        raise ProjectDocumentConflict("Sales Order version is stale")

                    self._replace_lines(cursor, sales_order_id, quotation["lines"])
                    discount_amount = int(quotation["discount_value"]) if quotation["discount_mode"] == "fixed" else 0
                    discount_percent = str(quotation["discount_value"]) if quotation["discount_mode"] == "percent" else "0"
                    cursor.execute(
                        """UPDATE project_documents SET
                               valid_until = %s, document_discount_amount = %s,
                               document_discount_percent = %s, tax_percent = %s,
                               notes = NULLIF(%s, ''), payment_terms = NULLIF(%s, ''),
                               client_signatory = NULL, project_image_url = %s,
                               template_key = %s, template_version = %s,
                               payment_profile_key = %s,
                               updated_by = %s::jsonb, lock_version = lock_version + 1,
                               updated_at = NOW()
                           WHERE id = %s AND status = 'draft' AND lock_version = %s""",
                        (
                            quotation["valid_until"], discount_amount, discount_percent,
                            quotation["tax_percent"], quotation["content_notes"],
                            quotation["payment_terms"], quotation["project_image_url"],
                            quotation["template_key"], quotation.get("template_version") or "commercial-v3",
                            quotation.get("payment_profile_key") or str(project[0]),
                            actor_json, sales_order_id, expected_document_version,
                        ),
                    )
                    if cursor.rowcount != 1:
                        raise ProjectDocumentConflict("Sales Order version is stale")
                    sales_order = self._load_document(cursor, sales_order_id)
                    total = int(self._calculate_totals(sales_order)["total"])
                    if total != int(quotation["amount"]):
                        raise ProjectDocumentConflict("Sales Order total does not match quotation")
                    dp_amount = int(
                        (Decimal(total) * rate / Decimal("100")).quantize(
                            Decimal("1"), rounding=ROUND_HALF_UP
                        )
                    )
                    if dp_amount <= 0 or dp_amount >= total:
                        raise ProjectDocumentConflict("DP amount must leave a positive balance")
                    dp_values = self._numeric_document_values(self._with_document_defaults("invoice", {
                        "invoice_kind": "DP", "project_image_url": quotation["project_image_url"],
                        "payment_terms": quotation["payment_terms"],
                        "document_discount_amount": 0, "document_discount_percent": "0", "tax_percent": "0",
                        "template_key": quotation["template_key"],
                        "template_version": quotation.get("template_version") or "commercial-v3",
                        "payment_profile_key": quotation.get("payment_profile_key") or str(project[0]),
                    }))
                    self._insert_document(
                        cursor, document_id=dp_invoice_id, project_id=str(quotation["project_id"]),
                        issuer_key=str(project[0]), document_type="invoice", invoice_kind="DP",
                        values=dp_values, actor_json=actor_json,
                    )
                    self._replace_lines(cursor, dp_invoice_id, [{
                        "description": f"DP {rate}% — {quotation.get('subject') or 'Project'}",
                        "quantity": "1", "unit": "termin", "unit_price": dp_amount,
                        "line_discount_percent": "0",
                    }])
                    dp_invoice = self._load_document(cursor, dp_invoice_id)
                    balance = total - dp_amount
                    base, remainder = divmod(balance, count)
                    installments = [base + (1 if index < remainder else 0) for index in range(count)]
                    schedule = [{
                        "sequence": 1, "kind": "DP", "label": f"DP {rate}%",
                        "amount": dp_amount, "percent": float(rate), "invoice_id": dp_invoice_id,
                    }] + [{
                        "sequence": index + 2, "kind": "INSTALLMENT",
                        "label": f"Pelunasan {index + 1}", "amount": amount,
                    } for index, amount in enumerate(installments)]
                    snapshot = {
                        "quotation_id": quotation_id, "version": int(quotation["version"]),
                        "amount": total, "subject": quotation.get("subject"),
                        "recipient_name": quotation.get("recipient_name"),
                        "recipient_company": quotation.get("recipient_company"),
                        "recipient_address": quotation.get("recipient_address"),
                        "recipient_contact": quotation.get("recipient_contact"),
                        "project_name": quotation.get("project_name"),
                        "template_key": quotation.get("template_key"),
                        "lines": quotation["lines"], "discount_mode": quotation["discount_mode"],
                        "discount_value": quotation["discount_value"],
                        "tax_percent": quotation["tax_percent"],
                        "deposit_percent": str(rate),
                        "payment_terms": quotation.get("payment_terms"),
                        "content_notes": quotation.get("content_notes"),
                        "project_image_url": quotation.get("project_image_url"),
                        "accepted_at": _instant(self._now()).isoformat(),
                    }
                    cursor.execute(
                        """UPDATE project_quotation_handoffs SET
                               status = 'accepted', decided_at = NOW(), sales_order_id = %s,
                               dp_invoice_id = %s, accepted_snapshot = %s::jsonb,
                               installment_schedule = %s::jsonb, updated_by = %s::jsonb,
                               lock_version = lock_version + 1
                           WHERE id = %s AND status = 'sent' AND lock_version = %s
                           RETURNING """ + _SELECT_QUOTATION,  # nosec B608
                        (
                            sales_order_id, dp_invoice_id, json.dumps(snapshot), json.dumps(schedule),
                            actor_json, quotation_id, expected_version,
                        ),
                    )
                    accepted = self._quotation_metadata(cursor.fetchone())
                    if not accepted:
                        raise ProjectDocumentConflict("quotation Deal conflicted")
                    cursor.execute(
                        """INSERT INTO project_quotation_events (quotation_id, event_type, actor, data)
                           VALUES (%s, 'quotation.accepted', %s::jsonb, %s::jsonb)""",
                        (quotation_id, actor_json, json.dumps({
                            "sales_order_id": sales_order_id, "dp_invoice_id": dp_invoice_id,
                            "dp_percent": str(rate), "remaining_installments": count,
                        })),
                    )
                    self._event(
                        cursor, project_id=str(quotation["project_id"]),
                        document_id=dp_invoice_id, event_type="document.created",
                        actor_json=actor_json, data={"document_type": "invoice", "invoice_kind": "DP",
                                                     "source_quotation_id": quotation_id},
                    )
                    result = {
                        "quotation": accepted, "sales_order": sales_order,
                        "dp_invoice": dp_invoice, "sales_order_id": sales_order_id,
                        "dp_invoice_id": dp_invoice_id, "installment_schedule": schedule,
                    }
                    return self._complete(cursor, key_hash, result)
        except (ProjectDocumentError, DocumentCalculationError, ValueError, TypeError):
            raise
        except Exception as exc:
            if "uq_project_accepted_quotation" in str(exc):
                raise ProjectDocumentConflict("project already has an accepted quotation") from exc
            raise ProjectDocumentUnavailable(
                f"Project quotation database unavailable: {type(exc).__name__}"
            ) from exc

    @staticmethod
    def _require_payment_profile(
        cursor: Any, *, project_id: str, payment_profile_key: Any,
    ) -> dict[str, Any]:
        selected = str(payment_profile_key or "").strip()
        if not selected:
            raise ProjectDocumentConflict("payment profile is required before send or issue")
        cursor.execute(
            """SELECT p.issuer_key, i.bank_details
               FROM projects p
               JOIN project_issuer_profiles i ON i.issuer_key = p.issuer_key
               WHERE p.id = %s""",
            (project_id,),
        )
        row = cursor.fetchone()
        if not row:
            raise ProjectDocumentConflict("project issuer profile is missing")
        issuer_key, raw_bank = str(row[0]), row[1]
        if selected != issuer_key:
            raise ProjectDocumentConflict("payment profile does not match the project issuer")
        bank = _safe_json_object(raw_bank) or {}
        required = ("bank", "account_number", "account_name")
        if any(not str(bank.get(field) or "").strip() for field in required):
            raise ProjectDocumentConflict("payment profile bank details are incomplete")
        return bank

    def transition_project_quotation(
        self, quotation_id: str, *, status: str, note: str, expected_version: int,
        idempotency_key: str, actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        target = str(status or "").strip().lower()
        if target not in {"sent", "rejected", "revised"}:
            raise ValueError("unsupported quotation status")
        note = str(note or "").strip()
        if len(note) > 10_000 or (target in {"rejected", "revised"} and not note):
            raise ValueError("quotation decision note is required")
        request = {"quotation_id": quotation_id, "status": target,
                   "note": note, "expected_version": expected_version}
        actor_json, _ = _actor(actor)
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(cursor, "quotation.transition", idempotency_key, request)
                    if replay is not None:
                        return replay
                    current = self._load_quotation(cursor, quotation_id, for_update=True)
                    if int(current["lock_version"]) != expected_version:
                        raise ProjectDocumentConflict("quotation version is stale")
                    allowed = {"draft": {"sent"}, "sent": {"rejected", "revised"}}
                    if target not in allowed.get(str(current["status"]), set()):
                        raise ProjectDocumentConflict("quotation status transition is not allowed")
                    structured_lines = list(current.get("lines") or [])
                    sent_at = _instant(self._now()) if target == "sent" else current.get("sent_at")
                    official_number = current.get("official_number")
                    issued_at = current.get("issued_at")
                    valid_until = current.get("valid_until")
                    if target == "sent" and structured_lines:
                        if not str(current.get("template_key") or "").strip() or str(current.get("template_version") or "") != "commercial-v3":
                            raise ProjectDocumentConflict("quotation template identity is incomplete")
                        self._require_payment_profile(
                            cursor,
                            project_id=str(current["project_id"]),
                            payment_profile_key=current.get("payment_profile_key"),
                        )
                        if not isinstance(sent_at, datetime):
                            raise ProjectDocumentUnavailable("quotation sent timestamp allocation failed")
                        instant = sent_at
                        local_date = instant.astimezone(JAKARTA).date()
                        template_key = str(current["template_key"]).upper()
                        if not official_number:
                            official_number, _ = self._quotation_number(cursor, template_key)
                        issued_at = issued_at or instant
                        if not valid_until:
                            days = int(commercial_policy(template_key)["default_validity_days"])
                            valid_until = local_date + timedelta(days=days)
                        render_input = {
                            **current,
                            "status": "sent",
                            "official_number": official_number,
                            "issued_at": issued_at,
                            "valid_until": valid_until,
                        }
                        snapshot, pdf, renderer_version = self._render_quotation_snapshot(
                            cursor, render_input, instant=instant,
                        )
                        snapshot_json, canonical_snapshot = _json(snapshot, label="quotation snapshot")
                        pdf_hash = hashlib.sha256(pdf).hexdigest()
                        cursor.execute(
                            """INSERT INTO project_quotation_artifacts (
                                   quotation_id, byte_size, sha256, pdf_bytes,
                                   immutable_snapshot, snapshot_sha256, template_key,
                                   template_version, renderer_version
                               ) VALUES (%s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s)""",
                            (
                                quotation_id, len(pdf), pdf_hash, pdf, snapshot_json,
                                canonical_json_hash(canonical_snapshot), template_key,
                                current["template_version"], renderer_version,
                            ),
                        )
                    cursor.execute(
                        """UPDATE project_quotation_handoffs
                           SET status = %s,
                               negotiation_notes = CASE WHEN %s = '' THEN negotiation_notes ELSE %s END,
                               sent_at = CASE WHEN %s = 'sent' THEN %s ELSE sent_at END,
                               issued_at = CASE WHEN %s = 'sent' THEN %s ELSE issued_at END,
                               official_number = CASE WHEN %s = 'sent' THEN %s ELSE official_number END,
                               valid_until = CASE WHEN %s = 'sent' THEN %s ELSE valid_until END,
                               decided_at = CASE WHEN %s IN ('accepted', 'rejected', 'revised') THEN NOW() ELSE decided_at END,
                               updated_by = %s::jsonb, lock_version = lock_version + 1
                           WHERE id = %s AND lock_version = %s
                           RETURNING """ + _SELECT_QUOTATION,  # nosec B608 -- internal column constant
                        (
                            target, note, note, target, sent_at, target, issued_at,
                            target, official_number, target, valid_until, target,
                            actor_json, quotation_id, expected_version,
                        ),
                    )
                    row = cursor.fetchone()
                    if not row:
                        raise ProjectDocumentConflict("quotation version is stale")
                    quotation = self._quotation_metadata(row) or {}
                    cursor.execute(
                        """INSERT INTO project_quotation_events (quotation_id, event_type, actor, data)
                           VALUES (%s, %s, %s::jsonb, %s::jsonb)""",
                        (quotation_id, f"quotation.{target}", actor_json, json.dumps({"note": note})),
                    )
                    return self._complete(cursor, key_hash, quotation)
        except (ProjectDocumentError, ValueError, TypeError):
            raise
        except Exception as exc:
            if "uq_project_accepted_quotation" in str(exc):
                raise ProjectDocumentConflict("project already has an accepted quotation") from exc
            raise ProjectDocumentUnavailable(
                f"Project quotation database unavailable: {type(exc).__name__}"
            ) from exc

    def apply_accepted_quotation_to_sales_order(
        self, quotation_id: str, *, expected_document_version: int,
        idempotency_key: str, actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        actor_json, _ = _actor(actor)
        request = {"quotation_id": quotation_id,
                   "expected_document_version": expected_document_version}
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(cursor, "quotation.apply", idempotency_key, request)
                    if replay is not None:
                        return replay
                    cursor.execute(
                        """SELECT project_id, version, amount, sales_order_id
                           FROM project_quotation_handoffs
                           WHERE id = %s AND status = 'accepted' FOR UPDATE""",
                        (quotation_id,),
                    )
                    quotation = cursor.fetchone()
                    if not quotation:
                        raise ProjectDocumentConflict(
                            "quotation must be accepted before Sales Order handoff"
                        )
                    project_id, quotation_version, amount, linked_sales_order_id = quotation
                    if linked_sales_order_id is not None:
                        raise ProjectDocumentConflict("accepted quotation is already applied")
                    cursor.execute(
                        """SELECT id, lock_version FROM project_documents
                           WHERE project_id = %s AND document_type = 'sales_order' AND status = 'draft'
                           FOR UPDATE""",
                        (project_id,),
                    )
                    document = cursor.fetchone()
                    if not document:
                        raise ProjectDocumentConflict("draft Sales Order is required")
                    document_id, lock_version = str(document[0]), int(document[1])
                    if lock_version != expected_document_version:
                        raise ProjectDocumentConflict("Sales Order version is stale")
                    cursor.execute("SELECT name FROM projects WHERE id = %s", (project_id,))
                    project_name = str((cursor.fetchone() or ("Project",))[0])
                    self._replace_lines(cursor, document_id, [{
                        "description": f"Penawaran Canva v{quotation_version} — {project_name}",
                        "quantity": "1", "unit": "project", "unit_price": int(amount),
                        "line_discount_percent": "0",
                    }])
                    cursor.execute(
                        """UPDATE project_documents
                           SET document_discount_amount = 0, document_discount_percent = 0,
                               tax_percent = 0, lock_version = lock_version + 1,
                               updated_by = %s::jsonb, updated_at = NOW()
                           WHERE id = %s AND status = 'draft' AND lock_version = %s""",
                        (actor_json, document_id, expected_document_version),
                    )
                    if cursor.rowcount != 1:
                        raise ProjectDocumentConflict("Sales Order version is stale")
                    cursor.execute(
                        """
                        UPDATE project_quotation_handoffs
                        SET sales_order_id = %s,
                            updated_by = %s::jsonb,
                            lock_version = lock_version + 1
                        WHERE id = %s AND status = 'accepted' AND sales_order_id IS NULL
                        """,
                        (document_id, actor_json, quotation_id),
                    )
                    if cursor.rowcount != 1:
                        raise ProjectDocumentConflict("accepted quotation handoff conflicted")
                    self._event(
                        cursor, project_id=str(project_id), document_id=document_id,
                        event_type="sales_order.quotation_applied", actor_json=actor_json,
                        data={"quotation_id": quotation_id, "quotation_version": int(quotation_version),
                              "amount": int(amount)},
                    )
                    return self._complete(cursor, key_hash, self._load_document(cursor, document_id))
        except (ProjectDocumentError, DocumentCalculationError, ValueError, TypeError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project quotation database unavailable: {type(exc).__name__}"
            ) from exc

    @staticmethod
    def _evidence_metadata(row: Sequence[Any] | None) -> dict[str, Any] | None:
        if row is None:
            return None
        columns = [
            "id", "project_id", "ledger_source_key", "mime_type", "byte_size", "sha256",
            "original_name", "review_status", "review_note", "reviewed_by", "reviewed_at",
            "created_by", "created_at", "lock_version",
        ]
        result = dict(zip(columns, row))
        result["id"] = str(result["id"])
        result["project_id"] = str(result["project_id"])
        return {
            field: result[field]
            for field in (
                "id", "project_id", "ledger_source_key", "mime_type", "byte_size", "sha256",
                "original_name", "created_at", "lock_version",
            )
        }

    @staticmethod
    def _classification_source(cursor: Any, project_id: str, source_key: str) -> dict[str, Any]:
        match = re.fullmatch(r"postgresql:transaction:([0-9a-fA-F-]{36}):v([1-9][0-9]*)", source_key)
        if match:
            try:
                transaction_id = str(uuid.UUID(match.group(1)))
            except ValueError as exc:
                raise ProjectDocumentConflict("invalid transaction identity") from exc
            cursor.execute(
                """SELECT amount, (occurred_at AT TIME ZONE 'Asia/Jakarta')::date, description, category
                   FROM financial_transactions current_transaction
                   WHERE id = %s AND project_id = %s AND version = %s
                     AND transaction_type = 'outflow' AND status <> 'reversal'
                     AND NOT EXISTS (SELECT 1 FROM financial_transactions successor
                       WHERE successor.revision_of_id = current_transaction.id
                          OR successor.reversal_of_id = current_transaction.id)
                   FOR SHARE""",
                (transaction_id, project_id, int(match.group(2))),
            )
        else:
            cursor.execute(
                """SELECT amount, transaction_date, description, category FROM financial_ledger
                   WHERE source_key = %s AND project_id = %s AND is_valid = TRUE
                     AND lower(transaction_type) IN ('pengeluaran', 'expense') FOR SHARE""",
                (source_key, project_id),
            )
        row = cursor.fetchone()
        if not row:
            raise ProjectDocumentConflict("project expense transaction not found or changed")
        return {"amount": int(row[0]), "date": str(row[1]), "description": str(row[2] or ""), "category": str(row[3]).strip() if row[3] else None}

    def list_expense_classifications(self, project_id: str) -> list[dict[str, Any]]:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(
                """SELECT DISTINCT ON (source_key) source_key, source_fingerprint, classification, source_snapshot
                   FROM project_expense_classification_events WHERE project_id = %s
                   ORDER BY source_key, id DESC""", (project_id,),
            )
            events = cursor.fetchall()
            results = []
            for source_key, fingerprint, classification, snapshot in events:
                source = _safe_json_object(snapshot)
                if source and canonical_json_hash(source) == str(fingerprint):
                    results.append({"source_key": str(source_key), "classification": str(classification), **source})
            return results

    def classify_project_expense(self, project_id: str, source_key: str, classification: str,
                                 *, expected_source: Mapping[str, Any], idempotency_key: str, actor: Mapping[str, Any]) -> dict[str, Any]:
        if not isinstance(source_key, str) or not 1 <= len(source_key) <= 512:
            raise ValueError("invalid transaction identity")
        if classification not in {"project_cost", "non_cost"}:
            raise ValueError("invalid expense classification")
        if (not isinstance(expected_source, Mapping) or set(expected_source) != {"amount", "date", "description", "category"}
                or type(expected_source["amount"]) is not int or expected_source["amount"] <= 0
                or not isinstance(expected_source["date"], str)
                or not isinstance(expected_source["description"], str)
                or (expected_source["category"] is not None and not isinstance(expected_source["category"], str))):
            raise ValueError("invalid expected transaction")
        actor_json, _ = _actor(actor)
        request = {"project_id": project_id, "source_key": source_key, "classification": classification, "expected_source": expected_source}
        with self._connect() as connection, connection.cursor() as cursor:
            key_hash, _, replay = self._claim(cursor, "project.expense_classification", idempotency_key, request)
            if replay is not None:
                return replay
            source = self._classification_source(cursor, project_id, source_key)
            if source != expected_source:
                raise ProjectDocumentConflict("transaction changed; reload before classification")
            cursor.execute(
                """INSERT INTO project_expense_classification_events
                   (project_id, source_key, source_fingerprint, source_snapshot, classification, actor)
                   VALUES (%s, %s, %s, %s::jsonb, %s, %s::jsonb)""",
                (project_id, source_key, canonical_json_hash(source), json.dumps(source), classification, actor_json),
            )
            return self._complete(cursor, key_hash, {"source_key": source_key, "classification": classification, **source})

    @staticmethod
    def _validated_ideal_targets(value: Mapping[str, Any]) -> dict[str, dict[str, str]]:
        if not isinstance(value, Mapping) or set(value) != {"A", "B", "C"}:
            raise ValueError("ideal targets must contain A, B and C")
        result: dict[str, dict[str, str]] = {}
        for level in ("A", "B", "C"):
            categories = value[level]
            if not isinstance(categories, Mapping) or len(categories) > 50:
                raise ValueError("invalid ideal target categories")
            result[level] = {}
            seen: set[str] = set()
            for category, rate in categories.items():
                if (not isinstance(category, str) or not category or category != category.strip()
                        or len(category) > 100 or any(ord(char) < 32 for char in category)
                        or category.casefold() in {"__proto__", "constructor", "prototype"}
                        or category.casefold() in seen):
                    raise ValueError("invalid ideal target category")
                if not isinstance(rate, str) or (rate and not re.fullmatch(r"(?:0|[1-9][0-9]{0,2})(?:\.[0-9]{1,4})?", rate)):
                    raise ValueError("invalid ideal target percentage")
                if rate and Decimal(rate) > 100:
                    raise ValueError("ideal target percentage exceeds 100")
                seen.add(category.casefold())
                result[level][category] = rate
        return result

    @classmethod
    def _agreed_value(cls, cursor: Any, project_id: str) -> dict[str, Any] | None:
        """The value the client is billed against; never cash received.

        The quotation the owner keeps editing. A Sales Order issued before
        quotations became editable still counts until a quotation is saved
        after it.
        """

        cursor.execute(_BILLING_QUOTATION_QUERY, (project_id, project_id))
        quotation = cls._quotation_metadata(cursor.fetchone())
        if quotation:
            return {
                "total": int(quotation["amount"]), "source": f"quotation_{quotation['status']}",
                "version": int(quotation["version"]), "number": quotation.get("official_number"),
                "quotation": quotation,
            }
        cursor.execute(
            """SELECT immutable_snapshot, official_number FROM project_documents
               WHERE project_id = %s AND document_type = 'sales_order' AND status = 'issued'
               ORDER BY issued_at DESC, id LIMIT 1""",
            (project_id,),
        )
        order = cursor.fetchone()
        if not order:
            return None
        return {
            "total": cls._issued_snapshot_total(order[0], label="Sales Order"), "source": "sales_order",
            "version": None, "number": str(order[1] or "") or None, "quotation": None,
        }

    @classmethod
    def _ideal_basis(cls, cursor: Any, project_id: str) -> dict[str, Any] | None:
        """Agreed deal value the simulation starts from; never cash received."""

        agreed = cls._agreed_value(cursor, project_id)
        if not agreed or agreed["total"] <= 0:
            return None
        return {"source": agreed["source"], "amount": agreed["total"],
                "version": agreed["version"], "number": agreed["number"]}

    def get_project_ideal_targets(self, project_id: str) -> dict[str, Any]:
        try:
            with self._connect() as connection, connection.cursor() as cursor:
                cursor.execute(
                    "SELECT targets.targets, targets.lock_version FROM projects project "
                    "LEFT JOIN project_ideal_targets targets ON targets.project_id = project.id WHERE project.id = %s",
                    (project_id,),
                )
                row = cursor.fetchone()
                if not row:
                    raise ProjectDocumentNotFound("project not found")
                targets = self._validated_ideal_targets(_safe_json_object(row[0])) if row[0] is not None else {"A": {}, "B": {}, "C": {}}
                return {"project_id": str(project_id), "targets": targets, "lock_version": int(row[1] or 0),
                        "basis": self._ideal_basis(cursor, project_id)}
        except (ProjectDocumentError, ValueError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(f"Project ideal targets unavailable: {type(exc).__name__}") from exc

    def save_project_ideal_targets(self, project_id: str, targets: Mapping[str, Any], *, expected_version: int, idempotency_key: str, actor: Mapping[str, Any]) -> dict[str, Any]:
        normalized = self._validated_ideal_targets(targets)
        if type(expected_version) is not int or expected_version < 0:
            raise ValueError("invalid ideal target version")
        actor_json, _ = _actor(actor)
        request = {"project_id": project_id, "targets": normalized, "expected_version": expected_version}
        try:
            with self._connect() as connection, connection.cursor() as cursor:
                key_hash, _, replay = self._claim(cursor, "project.ideal_targets", idempotency_key, request)
                if replay is not None:
                    return replay
                cursor.execute("SELECT id FROM projects WHERE id = %s FOR SHARE", (project_id,))
                if not cursor.fetchone():
                    raise ProjectDocumentNotFound("project not found")
                if expected_version == 0:
                    cursor.execute(
                        "INSERT INTO project_ideal_targets (project_id, targets, lock_version, updated_by) VALUES (%s, %s::jsonb, 1, %s::jsonb) ON CONFLICT (project_id) DO NOTHING RETURNING lock_version",
                        (project_id, json.dumps(normalized), actor_json),
                    )
                else:
                    cursor.execute(
                        "UPDATE project_ideal_targets SET targets = %s::jsonb, lock_version = lock_version + 1, updated_by = %s::jsonb, updated_at = NOW() WHERE project_id = %s AND lock_version = %s RETURNING lock_version",
                        (json.dumps(normalized), actor_json, project_id, expected_version),
                    )
                version = cursor.fetchone()
                if not version:
                    raise ProjectDocumentConflict("optimistic lock version conflict")
                result = {"project_id": str(project_id), "targets": normalized, "lock_version": int(version[0])}
                self._event(cursor, project_id=project_id, event_type="project.ideal_targets_updated", actor_json=actor_json, data={"targets": normalized, "lock_version": result["lock_version"]})
                return self._complete(cursor, key_hash, result)
        except (ProjectDocumentError, ValueError, TypeError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(f"Project ideal targets unavailable: {type(exc).__name__}") from exc

    def list_transaction_evidence(self, project_id: str) -> list[dict[str, Any]]:
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    cursor.execute(
                        """
                        SELECT id, project_id, ledger_source_key, mime_type, byte_size, sha256,
                               original_name, review_status, review_note, reviewed_by, reviewed_at,
                               created_by, created_at, lock_version
                        FROM (
                            SELECT DISTINCT ON (e.ledger_source_key)
                                   e.id, e.project_id, e.ledger_source_key, e.mime_type,
                                   e.byte_size, e.sha256, e.original_name, e.review_status,
                                   e.review_note, e.reviewed_by, e.reviewed_at, e.created_by,
                                   e.created_at, e.lock_version
                            FROM project_transaction_evidence e
                            WHERE e.project_id = %s
                              AND e.active
                              AND NOT EXISTS (
                                  SELECT 1
                                  FROM project_transaction_evidence_events lifecycle
                                  WHERE lifecycle.evidence_id = e.id
                                    AND lifecycle.event_type IN ('evidence.replaced', 'evidence.removed')
                              )
                            ORDER BY e.ledger_source_key, e.created_at DESC, e.id DESC
                        ) active_evidence
                        ORDER BY created_at DESC, id DESC
                        """,
                        (project_id,),
                    )
                    return [self._evidence_metadata(row) or {} for row in cursor.fetchall()]
        except ProjectDocumentError:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project evidence database unavailable: {type(exc).__name__}"
            ) from exc

    def upload_transaction_evidence(
        self,
        project_id: str,
        *,
        ledger_source_key: str,
        mime_type: str,
        original_name: str,
        image_bytes: bytes,
        idempotency_key: str,
        actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        source_key = str(ledger_source_key or "").strip()
        name = str(original_name or "").strip()
        if not source_key or len(source_key) > 512 or not name or len(name) > 255:
            raise ValueError("invalid evidence identity")
        if source_key.startswith("canonical:"):
            try:
                source_key = f"canonical:{uuid.UUID(source_key.removeprefix('canonical:'))}"
            except ValueError as exc:
                raise ProjectDocumentConflict("evidence transaction identity is invalid") from exc
        if not isinstance(image_bytes, bytes) or not 0 < len(image_bytes) <= 5 * 1024 * 1024:
            raise ValueError("invalid evidence size")
        magic_ok = (
            (mime_type == "image/jpeg" and image_bytes.startswith(b"\xff\xd8\xff"))
            or (mime_type == "image/png" and image_bytes.startswith(b"\x89PNG\r\n\x1a\n"))
            or (
                mime_type == "image/webp" and len(image_bytes) >= 12
                and image_bytes.startswith(b"RIFF") and image_bytes[8:12] == b"WEBP"
            )
        )
        if not magic_ok:
            raise ValueError("invalid evidence image")
        digest = hashlib.sha256(image_bytes).hexdigest()
        request = {
            "project_id": project_id,
            "ledger_source_key": source_key,
            "mime_type": mime_type,
            "original_name": name,
            "byte_size": len(image_bytes),
            "sha256": digest,
        }
        actor_json, _ = _actor(actor)
        evidence_id = str(uuid.uuid4())
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(
                        cursor, "evidence.upload", idempotency_key, request
                    )
                    if replay is not None:
                        return replay
                    cursor.execute(
                        "SELECT status FROM projects WHERE id = %s FOR SHARE", (project_id,)
                    )
                    project = cursor.fetchone()
                    if not project or str(project[0]) not in {"active", "completed"}:
                        raise ProjectDocumentConflict("evidence project must be active or completed")
                    if source_key.startswith("canonical:"):
                        try:
                            root_id = str(uuid.UUID(source_key.removeprefix("canonical:")))
                        except ValueError as exc:
                            raise ProjectDocumentConflict("evidence transaction identity is invalid") from exc
                        cursor.execute(
                            """
                            WITH RECURSIVE chain AS (
                                SELECT id FROM financial_transactions
                                WHERE id = %s AND revision_of_id IS NULL AND reversal_of_id IS NULL
                                UNION ALL
                                SELECT successor.id FROM chain
                                JOIN financial_transactions successor
                                  ON successor.revision_of_id = chain.id OR successor.reversal_of_id = chain.id
                            )
                            SELECT current.project_id, current.status
                            FROM chain JOIN financial_transactions current ON current.id = chain.id
                            WHERE NOT EXISTS (
                                SELECT 1 FROM financial_transactions successor
                                WHERE successor.revision_of_id = current.id OR successor.reversal_of_id = current.id
                            )
                            FOR SHARE OF current
                            """,
                            (root_id,),
                        )
                        latest = cursor.fetchall()
                        if len(latest) != 1 or str(latest[0][0] or "") != project_id or latest[0][1] == "reversal":
                            raise ProjectDocumentConflict("evidence transaction does not match canonical project")
                    else:
                        cursor.execute(
                            "SELECT project_id, is_valid FROM financial_ledger WHERE source_key = %s FOR SHARE",
                            (source_key,),
                        )
                        ledger = cursor.fetchone()
                        if not ledger or str(ledger[0] or "") != project_id or ledger[1] is not True:
                            raise ProjectDocumentConflict("evidence transaction does not match canonical project")
                    cursor.execute(
                        """
                        SELECT 1
                        FROM project_transaction_evidence e
                        WHERE e.project_id = %s AND e.ledger_source_key = %s
                          AND e.active
                          AND NOT EXISTS (
                              SELECT 1
                              FROM project_transaction_evidence_events lifecycle
                              WHERE lifecycle.evidence_id = e.id
                                AND lifecycle.event_type IN ('evidence.replaced', 'evidence.removed')
                          )
                        LIMIT 1
                        """,
                        (project_id, source_key),
                    )
                    if cursor.fetchone() is not None:
                        raise ProjectDocumentConflict(
                            "transaction already has evidence; replace it from transaction correction"
                        )
                    cursor.execute(
                        """
                        INSERT INTO project_transaction_evidence (
                            id, project_id, ledger_source_key, mime_type, byte_size, sha256,
                            original_name, image_bytes, created_by
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)
                        RETURNING id, project_id, ledger_source_key, mime_type, byte_size, sha256,
                                  original_name, review_status, review_note, reviewed_by, reviewed_at,
                                  created_by, created_at, lock_version
                        """,
                        (
                            evidence_id, project_id, source_key, mime_type, len(image_bytes), digest,
                            name, image_bytes, actor_json,
                        ),
                    )
                    result = self._evidence_metadata(cursor.fetchone()) or {}
                    cursor.execute(
                        """
                        INSERT INTO project_transaction_evidence_events (
                            evidence_id, event_type, actor, data
                        ) VALUES (%s, 'evidence.uploaded', %s::jsonb, %s::jsonb)
                        """,
                        (evidence_id, actor_json, json.dumps({"sha256": digest, "byte_size": len(image_bytes)})),
                    )
                    return self._complete(cursor, key_hash, result)
        except (ProjectDocumentError, ValueError, TypeError):
            raise
        except Exception as exc:
            if "uq_project_transaction_evidence_content" in str(exc):
                raise ProjectDocumentConflict("identical evidence already exists") from exc
            if "uq_project_transaction_evidence_one_active" in str(exc):
                raise ProjectDocumentConflict("transaction already has evidence; replace it from transaction correction") from exc
            raise ProjectDocumentUnavailable(
                f"Project evidence database unavailable: {type(exc).__name__}"
            ) from exc

    def replace_transaction_evidence(
        self,
        evidence_id: str,
        *,
        mime_type: str,
        original_name: str,
        image_bytes: bytes,
        reason: str,
        expected_version: int,
        idempotency_key: str,
        actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        name = str(original_name or "").strip()
        note = str(reason or "").strip()
        if not name or len(name) > 255 or not note or len(note) > 1000:
            raise ValueError("invalid evidence replacement details")
        if type(expected_version) is not int or expected_version < 0:
            raise ValueError("invalid evidence version")
        if mime_type not in {"image/jpeg", "image/png", "image/webp"}:
            raise ValueError("invalid evidence image")
        if not isinstance(image_bytes, bytes) or not 0 < len(image_bytes) <= 5 * 1024 * 1024:
            raise ValueError("invalid evidence size")
        magic_ok = (
            (mime_type == "image/jpeg" and image_bytes.startswith(b"\xff\xd8\xff"))
            or (mime_type == "image/png" and image_bytes.startswith(b"\x89PNG\r\n\x1a\n"))
            or (
                mime_type == "image/webp" and len(image_bytes) >= 12
                and image_bytes.startswith(b"RIFF") and image_bytes[8:12] == b"WEBP"
            )
        )
        if not magic_ok:
            raise ValueError("invalid evidence image")
        digest = hashlib.sha256(image_bytes).hexdigest()
        request = {
            "evidence_id": evidence_id,
            "mime_type": mime_type,
            "original_name": name,
            "byte_size": len(image_bytes),
            "sha256": digest,
            "reason": note,
            "expected_version": expected_version,
        }
        actor_json, _ = _actor(actor)
        replacement_id = str(uuid.uuid4())
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(
                        cursor, "evidence.replace", idempotency_key, request
                    )
                    if replay is not None:
                        return replay
                    cursor.execute(
                        """
                        SELECT e.project_id, e.ledger_source_key, e.lock_version
                        FROM project_transaction_evidence e
                        WHERE e.id = %s AND e.lock_version = %s AND e.active
                          AND NOT EXISTS (
                              SELECT 1
                              FROM project_transaction_evidence_events lifecycle
                              WHERE lifecycle.evidence_id = e.id
                                AND lifecycle.event_type IN ('evidence.replaced', 'evidence.removed')
                          )
                        FOR UPDATE
                        """,
                        (evidence_id, expected_version),
                    )
                    source = cursor.fetchone()
                    if source is None:
                        cursor.execute(
                            "SELECT 1 FROM project_transaction_evidence WHERE id = %s",
                            (evidence_id,),
                        )
                        if cursor.fetchone() is None:
                            raise ProjectDocumentNotFound("evidence not found")
                        raise ProjectDocumentConflict("evidence changed; reload before replacing")
                    project_id, source_key, _lock_version = source
                    cursor.execute(
                        "UPDATE project_transaction_evidence SET active = FALSE WHERE id = %s AND active",
                        (evidence_id,),
                    )
                    cursor.execute(
                        "SELECT status FROM projects WHERE id = %s FOR SHARE",
                        (project_id,),
                    )
                    project = cursor.fetchone()
                    if not project or str(project[0]) not in {"active", "completed"}:
                        raise ProjectDocumentConflict("evidence project must be active or completed")
                    cursor.execute(
                        """
                        INSERT INTO project_transaction_evidence (
                            id, project_id, ledger_source_key, mime_type, byte_size, sha256,
                            original_name, image_bytes, created_by
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)
                        RETURNING id, project_id, ledger_source_key, mime_type, byte_size, sha256,
                                  original_name, review_status, review_note, reviewed_by, reviewed_at,
                                  created_by, created_at, lock_version
                        """,
                        (
                            replacement_id, project_id, source_key, mime_type, len(image_bytes),
                            digest, name, image_bytes, actor_json,
                        ),
                    )
                    result = self._evidence_metadata(cursor.fetchone()) or {}
                    cursor.execute(
                        """
                        INSERT INTO project_transaction_evidence_events (
                            evidence_id, event_type, actor, data
                        ) VALUES (%s, 'evidence.replaced', %s::jsonb, %s::jsonb)
                        """,
                        (
                            evidence_id, actor_json,
                            json.dumps({
                                "replacement_id": replacement_id,
                                "sha256": digest,
                                "byte_size": len(image_bytes),
                                "reason": note,
                            }),
                        ),
                    )
                    cursor.execute(
                        """
                        INSERT INTO project_transaction_evidence_events (
                            evidence_id, event_type, actor, data
                        ) VALUES (%s, 'evidence.uploaded', %s::jsonb, %s::jsonb)
                        """,
                        (replacement_id, actor_json, json.dumps({"sha256": digest, "byte_size": len(image_bytes), "replaces": evidence_id})),
                    )
                    return self._complete(cursor, key_hash, result)
        except (ProjectDocumentError, ValueError, TypeError):
            raise
        except Exception as exc:
            if "uq_project_transaction_evidence_content" in str(exc):
                raise ProjectDocumentConflict("identical evidence already exists") from exc
            if "uq_project_transaction_evidence_one_active" in str(exc):
                raise ProjectDocumentConflict("transaction already has evidence; replace it from transaction correction") from exc
            raise ProjectDocumentUnavailable(
                f"Project evidence database unavailable: {type(exc).__name__}"
            ) from exc

    def remove_transaction_evidence(
        self,
        evidence_id: str,
        *,
        reason: str,
        expected_version: int,
        idempotency_key: str,
        actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        note = str(reason or "").strip()
        if not note or len(note) > 1000:
            raise ValueError("evidence removal reason is required")
        if type(expected_version) is not int or expected_version < 0:
            raise ValueError("invalid evidence version")
        request = {
            "evidence_id": evidence_id,
            "reason": note,
            "expected_version": expected_version,
        }
        actor_json, _ = _actor(actor)
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(
                        cursor, "evidence.remove", idempotency_key, request
                    )
                    if replay is not None:
                        return replay
                    cursor.execute(
                        """
                        SELECT e.project_id
                        FROM project_transaction_evidence e
                        WHERE e.id = %s AND e.lock_version = %s
                          AND NOT EXISTS (
                              SELECT 1
                              FROM project_transaction_evidence_events lifecycle
                              WHERE lifecycle.evidence_id = e.id
                                AND lifecycle.event_type IN ('evidence.replaced', 'evidence.removed')
                          )
                        FOR UPDATE
                        """,
                        (evidence_id, expected_version),
                    )
                    current = cursor.fetchone()
                    if current is None:
                        cursor.execute(
                            "SELECT 1 FROM project_transaction_evidence WHERE id = %s",
                            (evidence_id,),
                        )
                        if cursor.fetchone() is None:
                            raise ProjectDocumentNotFound("evidence not found")
                        raise ProjectDocumentConflict("evidence changed; reload before removing")
                    cursor.execute(
                        "UPDATE project_transaction_evidence SET active = FALSE WHERE id = %s AND active",
                        (evidence_id,),
                    )
                    cursor.execute(
                        """
                        INSERT INTO project_transaction_evidence_events (
                            evidence_id, event_type, actor, data
                        ) VALUES (%s, 'evidence.removed', %s::jsonb, %s::jsonb)
                        """,
                        (evidence_id, actor_json, json.dumps({"reason": note})),
                    )
                    result = {
                        "id": evidence_id,
                        "project_id": str(current[0]),
                        "removed": True,
                    }
                    return self._complete(cursor, key_hash, result)
        except (ProjectDocumentError, ValueError, TypeError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project evidence database unavailable: {type(exc).__name__}"
            ) from exc

    def get_transaction_evidence_bytes(self, evidence_id: str) -> dict[str, Any]:
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    cursor.execute(
                        """
                        SELECT mime_type, byte_size, sha256, original_name, image_bytes
                        FROM project_transaction_evidence e
                        WHERE e.id = %s
                          AND e.active
                          AND NOT EXISTS (
                              SELECT 1
                              FROM project_transaction_evidence_events lifecycle
                              WHERE lifecycle.evidence_id = e.id
                                AND lifecycle.event_type IN ('evidence.replaced', 'evidence.removed')
                          )
                        """,
                        (evidence_id,),
                    )
                    row = cursor.fetchone()
                    if not row:
                        raise ProjectDocumentNotFound("evidence not found")
                    return {
                        "mime_type": str(row[0]), "byte_size": int(row[1]),
                        "sha256": str(row[2]), "original_name": str(row[3]), "bytes": bytes(row[4]),
                    }
        except ProjectDocumentError:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project evidence database unavailable: {type(exc).__name__}"
            ) from exc

    def get_project_payment_summary(self, project_id: str) -> dict[str, Any]:
        try:
            with self._connect() as connection:
                # Keep documents, authority, income and receipt checks on one
                # database snapshot even while another admin records a payment.
                connection.autocommit = False
                with connection.cursor() as isolation_cursor:
                    isolation_cursor.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
                with connection.pipeline():
                    project_cursor = connection.cursor()
                    project_cursor.execute(
                        "SELECT 1 FROM projects WHERE id = %s", (project_id,)
                    )
                    documents_cursor = connection.cursor()
                    documents_cursor.execute(
                        """
                        SELECT id, document_type, invoice_kind, official_number,
                               due_date, immutable_snapshot
                        FROM project_documents
                        WHERE project_id = %s AND status = 'issued'
                          AND document_type IN ('sales_order', 'invoice')
                        ORDER BY CASE
                            WHEN document_type = 'sales_order' THEN 0
                            WHEN invoice_kind = 'DP' THEN 1
                            WHEN invoice_kind = 'PROGRESS' THEN 2
                            WHEN invoice_kind = 'FINAL' THEN 3
                            ELSE 4
                        END, issued_at, official_number, id
                        """,
                        (project_id,),
                    )
                    payments_cursor = connection.cursor()
                    payments_cursor.execute(
                        """
                        SELECT receipt.applies_to_invoice_id,
                               COALESCE(SUM(allocation.amount), 0)
                        FROM project_documents receipt
                        JOIN project_document_allocations allocation
                          ON allocation.document_id = receipt.id
                        WHERE receipt.project_id = %s
                          AND receipt.document_type = 'receipt'
                          AND receipt.status = 'issued'
                        GROUP BY receipt.applies_to_invoice_id
                        """,
                        (project_id,),
                    )
                    quotation_cursor = connection.cursor()
                    quotation_cursor.execute(_BILLING_QUOTATION_QUERY, (project_id, project_id))
                    canonical_cursor = connection.cursor()
                    canonical_cursor.execute(
                        """
                        SELECT authority.authority,
                          COALESCE((SELECT SUM(transaction.amount)
                            FROM financial_transactions transaction
                            WHERE transaction.project_id = %s
                              AND transaction.scope = 'project'
                              AND transaction.transaction_type = 'inflow'
                              AND transaction.flow_class = 'external'
                              AND transaction.status <> 'reversal'
                              AND NOT EXISTS (
                                SELECT 1 FROM financial_transactions successor
                                WHERE successor.revision_of_id = transaction.id
                                   OR successor.reversal_of_id = transaction.id
                              )
                              AND transaction.evidence->'is_acceptance_test' IS DISTINCT FROM 'true'::jsonb
                              AND transaction.evidence->'quarantined' IS DISTINCT FROM 'true'::jsonb
                              AND transaction.evidence->'excluded_from_canonical_totals' IS DISTINCT FROM 'true'::jsonb
                              AND COALESCE(transaction.evidence->>'test_namespace', '') = ''
                              AND COALESCE(transaction.evidence->>'review_status', 'approved') = 'approved'
                          ), 0)
                        FROM finance_authority_state authority WHERE authority.singleton = TRUE
                        """,
                        (project_id,),
                    )

                if not project_cursor.fetchone():
                    raise ProjectDocumentNotFound("project not found")
                commercial_documents = documents_cursor.fetchall()
                quotation = self._quotation_metadata(quotation_cursor.fetchone())
                sales_order = next(
                    (row for row in commercial_documents if str(row[1]) == "sales_order"), None
                )
                contract_total = (
                    int(quotation["amount"]) if quotation
                    else self._issued_snapshot_total(sales_order[5], label="Sales Order") if sales_order
                    else None
                )
                paid_by_invoice = {
                    str(invoice_id) if invoice_id is not None else None: int(amount or 0)
                    for invoice_id, amount in payments_cursor.fetchall()
                }
                authority_row = canonical_cursor.fetchone()
                if not authority_row or str(authority_row[0]) not in {"postgresql", "google_sheets"}:
                    raise ProjectDocumentUnavailable("finance authority is unavailable")
                authority, canonical_income = str(authority_row[0]), int(authority_row[1])
                if authority == "postgresql" and paid_by_invoice:
                    with connection.cursor() as source_cursor:
                        source_cursor.execute(
                            """
                            WITH RECURSIVE allocations AS (
                              SELECT allocation.ledger_source_key AS source_key, SUM(allocation.amount) AS allocated
                              FROM project_documents receipt
                              JOIN project_document_allocations allocation ON allocation.document_id = receipt.id
                              WHERE receipt.project_id = %s AND receipt.document_type = 'receipt' AND receipt.status = 'issued'
                              GROUP BY allocation.ledger_source_key
                            ), chain AS (
                              SELECT allocation.source_key, root.id
                              FROM allocations allocation
                              JOIN financial_transactions root ON allocation.source_key = 'canonical:' || root.id::text
                              WHERE root.revision_of_id IS NULL AND root.reversal_of_id IS NULL
                              UNION ALL
                              SELECT chain.source_key, successor.id FROM chain
                              JOIN financial_transactions successor ON successor.revision_of_id = chain.id OR successor.reversal_of_id = chain.id
                            ), leaves AS (
                              SELECT chain.source_key, current.* FROM chain
                              JOIN financial_transactions current ON current.id = chain.id
                              WHERE NOT EXISTS (SELECT 1 FROM financial_transactions successor
                                WHERE successor.revision_of_id = current.id OR successor.reversal_of_id = current.id)
                            )
                            SELECT COUNT(*) FROM allocations allocation
                            WHERE (SELECT COUNT(*) FROM leaves WHERE leaves.source_key = allocation.source_key) <> 1
                               OR NOT EXISTS (
                                 SELECT 1 FROM leaves current WHERE current.source_key = allocation.source_key
                                   AND current.project_id = %s AND current.scope = 'project'
                                   AND current.transaction_type = 'inflow' AND current.flow_class = 'external'
                                   AND current.status <> 'reversal' AND current.amount >= allocation.allocated
                                   AND current.evidence->'is_acceptance_test' IS DISTINCT FROM 'true'::jsonb
                                   AND current.evidence->'quarantined' IS DISTINCT FROM 'true'::jsonb
                                   AND current.evidence->'excluded_from_canonical_totals' IS DISTINCT FROM 'true'::jsonb
                                   AND COALESCE(current.evidence->>'test_namespace', '') = ''
                                   AND COALESCE(current.evidence->>'review_status', 'approved') = 'approved'
                               )
                            """,
                            (project_id, project_id),
                        )
                        if int(source_cursor.fetchone()[0]):
                            raise ProjectPaymentReconciliationRequired("receipt source reconciliation required")
            invoices = []
            issued_invoice_ids: set[str] = set()
            invoiced_total = 0
            applied_total = 0
            for document_id, _type, kind, number, due_date, snapshot in commercial_documents:
                if str(_type) != "invoice":
                    continue
                invoice_id = str(document_id)
                issued_invoice_ids.add(invoice_id)
                total = self._issued_snapshot_total(snapshot, label="invoice")
                paid = paid_by_invoice.get(invoice_id, 0)
                if paid > total:
                    raise ProjectDocumentConflict("issued receipt allocations exceed invoice total")
                outstanding = total - paid
                invoices.append(
                    {
                        "invoice_id": invoice_id,
                        "invoice_kind": str(kind),
                        "official_number": str(number),
                        "due_date": due_date.isoformat() if isinstance(due_date, date) else due_date,
                        "invoice_total": total,
                        "paid_total": paid,
                        "outstanding": outstanding,
                        "payment_status": (
                            "PAID" if outstanding == 0 else "PARTIALLY_PAID" if paid else "UNPAID"
                        ),
                    }
                )
                invoiced_total = bounded_idr(
                    invoiced_total + total, field="project invoiced total"
                )
                applied_total = bounded_idr(
                    applied_total + paid, field="project applied payment total"
                )
            unapplied_total = bounded_idr(
                sum(
                    amount for target, amount in paid_by_invoice.items()
                    if target not in issued_invoice_ids
                ),
                field="project unapplied payment total",
            )
            paid_total = bounded_idr(
                applied_total + unapplied_total, field="project paid total"
            )
            if authority == "postgresql":
                paid_total = bounded_idr(canonical_income, field="project paid total")
                if applied_total > paid_total:
                    raise ProjectPaymentReconciliationRequired("issued invoice payments exceed recorded project income; reconciliation required")
                unapplied_total = paid_total - applied_total
            contract_outstanding = (
                max(contract_total - paid_total, 0)
                if contract_total is not None
                else None
            )
            return {
                "project_id": str(project_id),
                "contract_total": contract_total,
                "invoiced_total": invoiced_total,
                "unbilled_total": (
                    max(contract_total - invoiced_total, 0)
                    if contract_total is not None
                    else None
                ),
                "paid_total": paid_total,
                "contract_outstanding": contract_outstanding,
                "overpaid_total": (
                    max(paid_total - contract_total, 0)
                    if contract_total is not None
                    else 0
                ),
                "unapplied_total": unapplied_total,
                "payment_status": (
                    "NOT_CONTRACTED" if contract_total is None
                    else "PAID" if contract_total > 0 and contract_outstanding == 0
                    else "PARTIALLY_PAID" if paid_total
                    else "UNPAID"
                ),
                "invoices": invoices,
            }
        except ProjectDocumentError:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def project_exists(self, project_id: str, wallet: str | None = None, company: str | None = None) -> bool:
        try:
            uuid.UUID(str(project_id))
        except (ValueError, TypeError):
            return False
        query = "SELECT EXISTS(SELECT 1 FROM projects WHERE id = %s"
        params: list[Any] = [project_id]
        if wallet is not None:
            query += " AND wallet = %s"
            params.append(wallet)
        if company is not None:
            query += " AND company = %s"
            params.append(company)
        query += ")"
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    cursor.execute(query, tuple(params))
                    return bool(cursor.fetchone()[0])
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def update_project(
        self,
        project_id: str,
        changes: Mapping[str, Any],
        *,
        expected_version: int,
        idempotency_key: str,
        actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        allowed = {
            "name", "client_name", "client_company", "client_address", "client_contact",
            "issuer_key", "wallet", "company", "status", "start_date", "completion_date",
            "contract_notes", "referral_name",
        }
        supplied = dict(changes)
        if "referral_name" in supplied:
            referral_name = str(supplied["referral_name"] or "").strip()
            if len(referral_name) > 200 or any(ord(char) < 32 or ord(char) == 127 for char in referral_name):
                raise ValueError("referral_name must be at most 200 characters without control characters")
            supplied["referral_name"] = referral_name or None
        unknown = set(supplied) - allowed
        if unknown or not supplied:
            raise ValueError("project changes are empty or unsupported")
        if "status" in supplied and supplied["status"] not in PROJECT_STATUSES:
            raise ValueError("unsupported project status")
        for field in ("wallet", "company"):
            if field in supplied:
                cleaned = str(supplied[field] or "").strip()
                if not cleaned:
                    raise ValueError("wallet and company must remain non-empty")
                supplied[field] = cleaned
        actor_json, _ = _actor(actor)
        request = {"project_id": project_id, "changes": supplied, "expected_version": expected_version}
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(cursor, "project.update", idempotency_key, request)
                    if replay is not None:
                        return replay
                    cursor.execute(
                        "SELECT issuer_key, wallet, company, start_date, status, completion_date "
                        "FROM projects WHERE id = %s FOR UPDATE",
                        (project_id,),
                    )
                    current_project = cursor.fetchone()
                    if not current_project:
                        raise ProjectDocumentNotFound("project not found")
                    supplied = _project_lifecycle_values(
                        supplied,
                        current_status=str(current_project[4]),
                        current_completion_date=current_project[5],
                        today=lambda: _instant(self._now()).astimezone(JAKARTA).date(),
                    )
                    assignments = []
                    params: list[Any] = []
                    for field, value in supplied.items():
                        assignments.append(f"{field} = %s")
                        params.append(value)
                    assignments.extend([
                        "lock_version = lock_version + 1",
                        "updated_by = %s::jsonb",
                        "updated_at = NOW()",
                    ])
                    params.extend([actor_json, project_id, expected_version])
                    completion_date = supplied.get("completion_date")
                    next_start_date = supplied.get("start_date", current_project[3])
                    if isinstance(next_start_date, str) and next_start_date:
                        next_start_date = date.fromisoformat(next_start_date)
                    if (
                        completion_date is not None
                        and next_start_date is not None
                        and completion_date < next_start_date
                    ):
                        raise ValueError("completion_date cannot precede start_date")
                    next_wallet = str(supplied.get("wallet", current_project[1]))
                    next_company = str(supplied.get("company", current_project[2]))
                    binding_changed = (
                        ("wallet" in supplied and next_wallet != str(current_project[1]))
                        or ("company" in supplied and next_company != str(current_project[2]))
                    )
                    binding_valid = is_canonical_wallet_company_pair(next_wallet, next_company) if binding_changed else bool(
                        normalize_wallet_company_pair(next_wallet, next_company)
                    )
                    if not binding_valid:
                        raise ValueError("wallet and company pair is unsupported")
                    expected_issuer = canonical_issuer_key(next_wallet, next_company)
                    if not expected_issuer:
                        raise ValueError("wallet and company pair is unsupported")
                    if binding_changed:
                        cursor.execute(
                            """SELECT EXISTS(
                                   SELECT 1 FROM project_quotation_handoffs WHERE project_id = %s
                                   UNION ALL
                                   SELECT 1 FROM project_documents
                                   WHERE project_id = %s
                                     AND (document_type <> 'sales_order' OR status <> 'draft')
                                   UNION ALL
                                   SELECT 1 FROM financial_ledger WHERE project_id = %s
                                   UNION ALL
                                   SELECT 1 FROM financial_transactions WHERE project_id = %s
                               )""",
                            (project_id, project_id, project_id, project_id),
                        )
                        if bool(cursor.fetchone()[0]):
                            raise ProjectDocumentConflict(
                                "wallet and company are immutable after commercial or financial activity"
                            )
                        if expected_issuer != str(current_project[0]):
                            raise ProjectDocumentConflict(
                                "wallet and company cannot cross payment profiles; create a new project"
                            )
                    if (
                        "issuer_key" in supplied
                        and str(supplied["issuer_key"]) != str(current_project[0])
                    ):
                        cursor.execute(
                            "SELECT EXISTS("
                            "SELECT 1 FROM project_documents WHERE project_id = %s"
                            ")",
                            (project_id,),
                        )
                        if bool(cursor.fetchone()[0]):
                            raise ProjectDocumentConflict(
                                "issuer_key is immutable after the document chain is created"
                            )
                    if "issuer_key" in supplied:
                        supplied_issuer = str(supplied["issuer_key"] or "").strip()
                        if supplied_issuer != expected_issuer:
                            raise ValueError("issuer_key does not match wallet and company")
                        supplied["issuer_key"] = supplied_issuer
                    cursor.execute(
                        f"UPDATE projects SET {', '.join(assignments)} "
                        "WHERE id = %s AND lock_version = %s RETURNING " + _SELECT_PROJECT,
                        tuple(params),
                    )
                    row = cursor.fetchone()
                    if not row:
                        self._raise_version_or_not_found(cursor, "projects", project_id)
                    project = _row_dict(cursor, _PROJECT_COLUMNS, row) or {}
                    self._event(
                        cursor,
                        project_id=project_id,
                        event_type="project.updated",
                        actor_json=actor_json,
                        data={"changes": supplied, "lock_version": project["lock_version"]},
                    )
                    return self._complete(cursor, key_hash, project)
        except (ProjectDocumentError, ValueError, TypeError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def delete_project(
        self,
        project_id: str,
        *,
        confirmation: str,
        idempotency_key: str,
        actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        try:
            uuid.UUID(str(project_id))
        except (ValueError, TypeError) as exc:
            raise ValueError("project_id must be a UUID") from exc
        if confirmation != "hapus":
            raise ValueError("confirmation must be exactly 'hapus'")
        actor_json, actor_value = _actor(actor)
        request = {"project_id": project_id, "confirmation": confirmation}
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(
                        cursor, "project.delete", idempotency_key, request
                    )
                    if replay is not None:
                        return replay
                    cursor.execute(
                        "SELECT id FROM projects WHERE id = %s FOR UPDATE",
                        (project_id,),
                    )
                    current = cursor.fetchone()
                    if not current:
                        raise ProjectDocumentNotFound("project not found")
                    cursor.execute(
                        "SELECT set_config('hollawall.project_hard_delete_target', %s, true)",
                        (project_id,),
                    )
                    optional_relations = {
                        "invoice_payment_applications",
                        "project_payment_application_events",
                        "project_payment_authority_evidence",
                        "project_quotation_idempotency_records",
                        "project_quotation_artifacts",
                    }
                    cursor.execute(
                        "SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace "
                        "AND relname = ANY(%s)",
                        (sorted(optional_relations),),
                    )
                    available_optional_relations = {str(row[0]) for row in cursor.fetchall()}
                    cursor.execute(
                        "CREATE TEMP TABLE project_delete_transactions ON COMMIT DROP AS "
                        "SELECT id FROM financial_transactions WHERE project_id = %s",
                        (project_id,),
                    )
                    cursor.execute(
                        "CREATE TEMP TABLE project_delete_debts ON COMMIT DROP AS "
                        "SELECT id FROM interwallet_debts WHERE project_id = %s",
                        (project_id,),
                    )
                    cursor.execute(
                        "DELETE FROM financial_export_outbox WHERE "
                        "(aggregate_type = 'transaction' AND aggregate_id IN "
                        "(SELECT id FROM project_delete_transactions)) OR "
                        "(aggregate_type = 'debt' AND aggregate_id IN "
                        "(SELECT id FROM project_delete_debts)) OR "
                        "(aggregate_type = 'project_status' AND aggregate_id IN "
                        "(SELECT id FROM project_status_events WHERE project_id = %s))",
                        (project_id,),
                    )
                    cursor.execute(
                        "DELETE FROM financial_migration_manifest WHERE canonical_project_id = %s "
                        "OR canonical_transaction_id IN (SELECT id FROM project_delete_transactions) "
                        "OR canonical_debt_id IN (SELECT id FROM project_delete_debts)",
                        (project_id,),
                    )
                    cursor.execute(
                        "DELETE FROM interwallet_debt_events WHERE debt_id IN "
                        "(SELECT id FROM project_delete_debts) OR transaction_id IN "
                        "(SELECT id FROM project_delete_transactions)"
                    )
                    cursor.execute(
                        "DELETE FROM interwallet_debts WHERE id IN "
                        "(SELECT id FROM project_delete_debts)"
                    )
                    cursor.execute(
                        "DELETE FROM financial_postings WHERE transaction_id IN "
                        "(SELECT id FROM project_delete_transactions)"
                    )
                    cursor.execute(
                        "DELETE FROM financial_transactions WHERE id IN "
                        "(SELECT id FROM project_delete_transactions)"
                    )
                    if "invoice_payment_applications" in available_optional_relations:
                        if "project_payment_application_events" in available_optional_relations:
                            cursor.execute(
                                "DELETE FROM project_payment_application_events WHERE application_id IN "
                                "(SELECT id FROM invoice_payment_applications WHERE invoice_id IN "
                                "(SELECT id FROM project_documents WHERE project_id = %s))",
                                (project_id,),
                            )
                        cursor.execute(
                            "DELETE FROM invoice_payment_applications WHERE invoice_id IN "
                            "(SELECT id FROM project_documents WHERE project_id = %s)",
                            (project_id,),
                        )
                    if "project_payment_authority_evidence" in available_optional_relations:
                        cursor.execute(
                            "DELETE FROM project_payment_authority_evidence WHERE project_id = %s",
                            (project_id,),
                        )
                    cursor.execute(
                        "DELETE FROM project_transaction_evidence_events WHERE evidence_id IN "
                        "(SELECT id FROM project_transaction_evidence WHERE project_id = %s)",
                        (project_id,),
                    )
                    cursor.execute(
                        "DELETE FROM project_transaction_evidence WHERE project_id = %s",
                        (project_id,),
                    )
                    if "project_quotation_idempotency_records" in available_optional_relations:
                        cursor.execute(
                            "DELETE FROM project_quotation_idempotency_records WHERE quotation_id IN "
                            "(SELECT id FROM project_quotation_handoffs WHERE project_id = %s)",
                            (project_id,),
                        )
                    if "project_quotation_artifacts" in available_optional_relations:
                        cursor.execute(
                            "DELETE FROM project_quotation_artifacts WHERE quotation_id IN "
                            "(SELECT id FROM project_quotation_handoffs WHERE project_id = %s)",
                            (project_id,),
                        )
                    cursor.execute(
                        "DELETE FROM project_quotation_events WHERE quotation_id IN "
                        "(SELECT id FROM project_quotation_handoffs WHERE project_id = %s)",
                        (project_id,),
                    )
                    cursor.execute(
                        "DELETE FROM project_quotation_handoffs WHERE project_id = %s",
                        (project_id,),
                    )
                    cursor.execute(
                        "DELETE FROM project_document_artifacts WHERE document_id IN "
                        "(SELECT id FROM project_documents WHERE project_id = %s)",
                        (project_id,),
                    )
                    cursor.execute(
                        "DELETE FROM project_document_allocations WHERE document_id IN "
                        "(SELECT id FROM project_documents WHERE project_id = %s)",
                        (project_id,),
                    )
                    cursor.execute(
                        "DELETE FROM project_document_lines WHERE document_id IN "
                        "(SELECT id FROM project_documents WHERE project_id = %s)",
                        (project_id,),
                    )
                    cursor.execute(
                        "DELETE FROM project_document_events WHERE project_id = %s",
                        (project_id,),
                    )
                    cursor.execute(
                        "DELETE FROM project_documents WHERE project_id = %s",
                        (project_id,),
                    )
                    cursor.execute(
                        "DELETE FROM project_status_events WHERE project_id = %s",
                        (project_id,),
                    )
                    cursor.execute(
                        "DELETE FROM canonical_project_identity_mappings WHERE project_id = %s",
                        (project_id,),
                    )
                    cursor.execute(
                        "DELETE FROM financial_ledger WHERE project_id = %s",
                        (project_id,),
                    )
                    cursor.execute("DELETE FROM project_scopes WHERE project_id = %s", (project_id,))
                    cursor.execute(
                        "DELETE FROM projects WHERE id = %s",
                        (project_id,),
                    )
                    if cursor.rowcount != 1:
                        raise ProjectDocumentConflict("project deletion conflicted")
                    response = {
                        "project_id": project_id,
                        "deleted": True,
                        "deleted_by": canonical_json_hash(actor_value),
                    }
                    return self._complete(cursor, key_hash, response)
        except (ProjectDocumentError, ValueError, TypeError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project delete unavailable: {type(exc).__name__}"
            ) from exc

    @staticmethod
    def _raise_version_or_not_found(cursor: Any, table: str, record_id: str) -> None:
        if table != "projects":
            raise ValueError("unsupported optimistic-lock table")
        cursor.execute("SELECT 1 FROM projects WHERE id = %s", (record_id,))
        if cursor.fetchone():
            raise ProjectDocumentConflict("optimistic lock version conflict")
        raise ProjectDocumentNotFound(f"{table.rstrip('s')} not found")

    @staticmethod
    def _numeric_document_values(values: Mapping[str, Any]) -> dict[str, Any]:
        prepared = dict(values)
        prepared["document_discount_amount"] = integer_rupiah(
            prepared.get("document_discount_amount", 0),
            field="document_discount_amount",
        )
        prepared["document_discount_percent"] = str(
            decimal_value(
                prepared.get("document_discount_percent", "0"),
                field="document_discount_percent",
                maximum=PERCENT_MAX,
                max_fractional_digits=4,
            )
        )
        prepared["tax_percent"] = str(
            decimal_value(
                prepared.get("tax_percent", "0"),
                field="tax_percent",
                maximum=PERCENT_MAX,
                max_fractional_digits=4,
            )
        )
        if (
            prepared["document_discount_amount"]
            and Decimal(prepared["document_discount_percent"])
        ):
            raise DocumentCalculationError(
                "document discount may be fixed or percentage, never both"
            )
        return prepared

    @classmethod
    def _document_identity(
        cls, values: Mapping[str, Any], *, company: str, issuer_key: str,
    ) -> tuple[str, str, str]:
        template_key = cls._quotation_template(company)
        requested_template = str(values.get("template_key") or template_key).strip().upper()
        if requested_template != template_key:
            raise ValueError("template_key must match the project company")
        template_version = str(values.get("template_version") or "commercial-v3").strip()
        if template_version != "commercial-v3":
            raise ValueError("template_version is unsupported")
        payment_profile_key = str(values.get("payment_profile_key") or issuer_key).strip()
        if payment_profile_key != issuer_key:
            raise ValueError("payment_profile_key must match the project issuer profile")
        return template_key, template_version, payment_profile_key

    @staticmethod
    def _insert_document(
        cursor: Any,
        *,
        document_id: str,
        project_id: str,
        issuer_key: str,
        document_type: str,
        invoice_kind: str | None,
        values: Mapping[str, Any],
        actor_json: str,
        revision_of_id: str | None = None,
    ) -> dict[str, Any]:
        project_image_url = _project_image_url(values.get("project_image_url"))
        applies_to_invoice_id = str(values.get("applies_to_invoice_id") or "").strip() or None
        cursor.execute(
            """
            INSERT INTO project_documents (
                id, project_id, issuer_key, document_type, invoice_kind,
                applies_to_invoice_id, issue_date, due_date, valid_until,
                document_discount_amount, document_discount_percent, tax_percent,
                notes, payment_terms, prepared_by, client_signatory,
                project_image_url, template_key, template_version, payment_profile_key,
                revision_of_id, created_by, updated_by
            ) VALUES (
                %s, %s, %s, %s, %s, %s, %s, %s, %s,
                %s, %s, %s, NULLIF(%s, ''), NULLIF(%s, ''),
                NULLIF(%s, ''), NULLIF(%s, ''), NULLIF(%s, ''),
                NULLIF(%s, ''), NULLIF(%s, ''), NULLIF(%s, ''), %s,
                %s::jsonb, %s::jsonb
            ) RETURNING """ + _SELECT_DOCUMENT,  # nosec B608 -- selected columns are module constants
            (
                document_id, project_id, issuer_key, document_type, invoice_kind,
                applies_to_invoice_id,
                values.get("issue_date"), values.get("due_date"), values.get("valid_until"),
                int(values.get("document_discount_amount") or 0),
                str(values.get("document_discount_percent") or "0"),
                str(values.get("tax_percent") or "0"),
                str(values.get("notes") or "").strip(),
                str(values.get("payment_terms") or "").strip(),
                str(values.get("prepared_by") or "").strip(),
                str(values.get("client_signatory") or "").strip(),
                project_image_url,
                str(values.get("template_key") or "").strip(),
                str(values.get("template_version") or "").strip(),
                str(values.get("payment_profile_key") or "").strip(),
                revision_of_id, actor_json, actor_json,
            ),
        )
        return _row_dict(cursor, _DOCUMENT_COLUMNS, cursor.fetchone()) or {}

    def _with_document_defaults(
        self, document_type: str, values: Mapping[str, Any]
    ) -> dict[str, Any]:
        prepared = dict(values)
        issue_date = prepared.get("issue_date")
        if issue_date is None:
            issue_date = _instant(self._now()).astimezone(JAKARTA).date()
            prepared["issue_date"] = issue_date
        elif isinstance(issue_date, str):
            issue_date = date.fromisoformat(issue_date)
        if document_type == "sales_order" and prepared.get("valid_until") is None:
            prepared["valid_until"] = issue_date + timedelta(days=14)
        if document_type == "invoice" and prepared.get("due_date") is None:
            prepared["due_date"] = issue_date + timedelta(days=7)
        return prepared

    def create_invoice_draft(
        self,
        project_id: str,
        *,
        values: Mapping[str, Any],
        idempotency_key: str,
        actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        supplied = dict(values)
        invoice_kind = str(supplied.get("invoice_kind") or "").upper()
        if invoice_kind not in INVOICE_KINDS:
            raise ValueError("invoice_kind must be DP, PROGRESS, or FINAL")
        actor_json, _ = _actor(actor)
        request = {
            "project_id": project_id,
            "values": supplied,
        }
        document_id = str(uuid.uuid4())
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(
                        cursor, "invoice.create", idempotency_key, request
                    )
                    if replay is not None:
                        return replay
                    cursor.execute(
                        "SELECT issuer_key, status, company FROM projects WHERE id = %s FOR UPDATE",
                        (project_id,),
                    )
                    project = cursor.fetchone()
                    if not project:
                        raise ProjectDocumentNotFound("project not found")
                    project_status = str(project[1])
                    if project_status == "cancelled":
                        raise ProjectDocumentConflict(
                            "invoices cannot be created for a cancelled project"
                        )
                    agreed = self._agreed_value(cursor, project_id)
                    cursor.execute(
                        """SELECT invoice_kind, immutable_snapshot FROM project_documents
                           WHERE project_id = %s AND document_type = 'invoice' AND status = 'issued'
                           ORDER BY id FOR UPDATE""",
                        (project_id,),
                    )
                    issued = cursor.fetchall()
                    if invoice_kind == "FINAL" and any(str(kind) == "FINAL" for kind, _ in issued):
                        raise ProjectDocumentConflict("an active FINAL invoice already exists")
                    prior_total = sum(
                        self._issued_snapshot_total(snapshot, label="prior invoice")
                        for _, snapshot in issued
                    )
                    contract_total = agreed["total"] if agreed else None
                    residual = contract_total - prior_total if agreed else None
                    command = dict(supplied)
                    lines = list(command.get("lines") or [])
                    if not lines:
                        # Suggestions only: every amount can be changed afterwards.
                        if invoice_kind == "FINAL" and residual and residual > 0:
                            description, amount = "Pelunasan akhir", residual
                        elif invoice_kind == "DP" and agreed:
                            quotation = agreed["quotation"] or {}
                            percent = int(quotation.get("deposit_percent") or 50)
                            base = residual if residual > 0 else contract_total
                            description = f"Uang muka {percent}%"
                            amount = int((Decimal(base) * percent / 100).quantize(
                                Decimal("1"), rounding=ROUND_HALF_UP
                            ))
                        else:
                            raise DocumentCalculationError("invoice amount is required")
                        lines = [{
                            "description": description,
                            "quantity": "1",
                            "unit": "termin",
                            "unit_price": amount,
                            "line_discount_percent": "0",
                        }]
                    command["lines"] = lines
                    prepared = self._numeric_document_values(
                        self._with_document_defaults("invoice", command)
                    )
                    template_key, template_version, payment_profile_key = self._document_identity(
                        prepared, company=str(project[2]), issuer_key=str(project[0]),
                    )
                    prepared.update({
                        "template_key": template_key,
                        "template_version": template_version,
                        "payment_profile_key": payment_profile_key,
                    })
                    document = self._insert_document(
                        cursor,
                        document_id=document_id,
                        project_id=project_id,
                        issuer_key=str(project[0]),
                        document_type="invoice",
                        invoice_kind=invoice_kind,
                        values=prepared,
                        actor_json=actor_json,
                    )
                    self._replace_lines(cursor, document_id, lines)
                    document = self._load_document(cursor, document_id)
                    total = int(self._calculate_totals(document)["total"])
                    if total <= 0:
                        raise DocumentCalculationError("invoice total must be positive")
                    self._event(
                        cursor,
                        project_id=project_id,
                        document_id=document_id,
                        event_type="document.created",
                        actor_json=actor_json,
                        data={
                            "document_type": "invoice",
                            "invoice_kind": invoice_kind,
                            "contract_total": contract_total,
                            "prior_invoice_total": prior_total,
                            "residual_before_draft": residual,
                            "draft_total": total,
                        },
                    )
                    return self._complete(cursor, key_hash, document)
        except (ProjectDocumentError, DocumentCalculationError, ValueError, TypeError):
            raise
        except Exception as exc:
            if "uq_project_active_final_invoice" in str(exc):
                raise ProjectDocumentConflict(
                    "an active FINAL invoice already exists"
                ) from exc
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def create_receipt_draft(
        self,
        project_id: str,
        *,
        values: Mapping[str, Any],
        allocations: Sequence[Mapping[str, Any]],
        idempotency_key: str,
        actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        materialized = [dict(item) for item in allocations]
        normalized_allocations = self._normalize_allocations(materialized)
        canonical_allocations = [
            {"ledger_source_key": source_key, "amount": amount}
            for source_key, amount in normalized_allocations
        ]
        supplied = dict(values)
        if supplied.get("lines"):
            raise ProjectDocumentConflict(
                "receipt amount is derived from authoritative allocations"
            )
        if (
            integer_rupiah(
                supplied.get("document_discount_amount", 0),
                field="receipt document_discount_amount",
            )
            or decimal_value(
                supplied.get("document_discount_percent", "0"),
                field="receipt document_discount_percent",
                maximum=PERCENT_MAX,
                max_fractional_digits=4,
            )
            or decimal_value(
                supplied.get("tax_percent", "0"),
                field="receipt tax_percent",
                maximum=PERCENT_MAX,
                max_fractional_digits=4,
            )
        ):
            raise ProjectDocumentConflict(
                "receipt cannot add discount or tax to authoritative allocations"
            )
        canonical_values = dict(supplied)
        canonical_values.pop("lines", None)
        invoice_id = str(canonical_values.get("applies_to_invoice_id") or "").strip() or None
        if invoice_id is not None:
            try:
                invoice_id = str(uuid.UUID(invoice_id))
            except ValueError as exc:
                raise ValueError("receipt invoice target must be a UUID") from exc
        canonical_values["applies_to_invoice_id"] = invoice_id
        canonical_values["document_discount_amount"] = 0
        canonical_values["document_discount_percent"] = "0"
        canonical_values["tax_percent"] = "0"
        actor_json, _ = _actor(actor)
        document_id = str(uuid.uuid4())
        request = {
            "project_id": project_id,
            "values": canonical_values,
            "allocations": canonical_allocations,
        }
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(
                        cursor,
                        "receipt.create",
                        idempotency_key,
                        request,
                    )
                    if replay is not None:
                        return replay
                    cursor.execute(
                        "SELECT id, issuer_key, wallet, company FROM projects "
                        "WHERE id = %s FOR UPDATE",
                        (project_id,),
                    )
                    project = _row_dict(
                        cursor,
                        ["id", "issuer_key", "wallet", "company"],
                        cursor.fetchone(),
                    )
                    if not project:
                        raise ProjectDocumentNotFound("project not found")
                    invoice_state = (
                        self._locked_invoice_payment_state(
                            cursor,
                            invoice_id=invoice_id,
                            project_id=project_id,
                        )
                        if invoice_id
                        else None
                    )
                    prepared_values = self._numeric_document_values(
                        self._with_document_defaults("receipt", canonical_values)
                    )
                    template_key, template_version, payment_profile_key = self._document_identity(
                        prepared_values,
                        company=str(project["company"]),
                        issuer_key=str(project["issuer_key"]),
                    )
                    prepared_values.update({
                        "template_key": template_key,
                        "template_version": template_version,
                        "payment_profile_key": payment_profile_key,
                    })
                    document = self._insert_document(
                        cursor,
                        document_id=document_id,
                        project_id=project_id,
                        issuer_key=str(project["issuer_key"]),
                        document_type="receipt",
                        invoice_kind=None,
                        values=prepared_values,
                        actor_json=actor_json,
                    )
                    prepared = self._prepare_receipt_allocations(
                        cursor,
                        document_id=document_id,
                        project=project,
                        allocations=materialized,
                        stage="draft",
                    )
                    self._insert_receipt_allocations(
                        cursor,
                        document_id=document_id,
                        prepared=prepared,
                    )
                    allocation_total = bounded_idr(
                        sum(item[1] for item in prepared),
                        field="receipt allocation total",
                    )
                    if invoice_state and allocation_total > invoice_state["outstanding"]:
                        raise ProjectDocumentConflict(
                            "receipt total exceeds invoice outstanding amount"
                        )
                    self._replace_lines(
                        cursor,
                        document_id,
                        [
                            {
                                "description": "Pembayaran diterima",
                                "quantity": "1",
                                "unit": "pembayaran",
                                "unit_price": allocation_total,
                            }
                        ],
                    )
                    document = self._load_document(cursor, document_id)
                    self._event(
                        cursor,
                        project_id=project_id,
                        document_id=document_id,
                        event_type="document.created",
                        actor_json=actor_json,
                        data={
                            "document_type": "receipt",
                            "allocation_count": len(prepared),
                            "allocation_total": sum(item[1] for item in prepared),
                        },
                    )
                    return self._complete(cursor, key_hash, document)
        except (ProjectDocumentError, DocumentCalculationError, ValueError, TypeError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def create_document_draft(
        self,
        project_id: str,
        *,
        document_type: str,
        values: Mapping[str, Any],
        idempotency_key: str,
        actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        if document_type == "invoice":
            return self.create_invoice_draft(
                project_id,
                values=values,
                idempotency_key=idempotency_key,
                actor=actor,
            )
        if document_type == "receipt":
            raise ProjectDocumentConflict(
                "receipt drafts require atomic authoritative allocations"
            )
        if document_type != "sales_order":
            raise ValueError("unsupported document type")
        invoice_kind = values.get("invoice_kind")
        if invoice_kind is not None:
            raise ValueError("invoice_kind is only valid for invoices")
        actor_json, _ = _actor(actor)
        document_id = str(uuid.uuid4())
        request = {
            "project_id": project_id,
            "document_type": document_type,
            "values": dict(values),
        }
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(cursor, "document.create", idempotency_key, request)
                    if replay is not None:
                        return replay
                    cursor.execute(
                        "SELECT issuer_key, status, company FROM projects WHERE id = %s FOR UPDATE",
                        (project_id,),
                    )
                    project = cursor.fetchone()
                    if not project:
                        raise ProjectDocumentNotFound("project not found")
                    if document_type == "invoice" and str(project[1]) not in {"planned", "active"}:
                        raise ProjectDocumentConflict(
                            "invoices require a planned or active project"
                        )
                    prepared_values = self._numeric_document_values(
                        self._with_document_defaults(document_type, values)
                    )
                    template_key, template_version, payment_profile_key = self._document_identity(
                        prepared_values, company=str(project[2]), issuer_key=str(project[0]),
                    )
                    prepared_values.update({
                        "template_key": template_key,
                        "template_version": template_version,
                        "payment_profile_key": payment_profile_key,
                    })
                    document = self._insert_document(
                        cursor,
                        document_id=document_id,
                        project_id=project_id,
                        issuer_key=str(project[0]),
                        document_type=document_type,
                        invoice_kind=str(invoice_kind) if invoice_kind else None,
                        values=prepared_values,
                        actor_json=actor_json,
                    )
                    if prepared_values.get("lines"):
                        self._replace_lines(cursor, document_id, prepared_values["lines"])
                    self._event(
                        cursor,
                        project_id=project_id,
                        document_id=document_id,
                        event_type="document.created",
                        actor_json=actor_json,
                        data={"document_type": document_type, "invoice_kind": invoice_kind},
                    )
                    return self._complete(cursor, key_hash, self._load_document(cursor, document_id))
        except (ProjectDocumentError, ValueError, TypeError):
            raise
        except Exception as exc:
            if "uq_project_active_final_invoice" in str(exc):
                raise ProjectDocumentConflict("a live FINAL invoice already exists") from exc
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    @staticmethod
    def _line_values(line: Mapping[str, Any], position: int) -> tuple[Any, ...]:
        description = str(line.get("description") or "").strip()
        unit = str(line.get("unit") or "unit").strip()
        if not description or not unit:
            raise DocumentCalculationError("document line description and unit are required")
        try:
            with localcontext() as context:
                context.prec = 64
                quantity = decimal_value(
                    line.get("quantity"),
                    field=f"line {position} quantity",
                    minimum=Decimal("0.0001"),
                    maximum=QUANTITY_MAX,
                    max_fractional_digits=4,
                )
                unit_price = integer_rupiah(
                    line.get("unit_price"), field=f"line {position} unit_price"
                )
                discount_percent = decimal_value(
                    line.get("line_discount_percent", "0"),
                    field=f"line {position} line_discount_percent",
                    maximum=PERCENT_MAX,
                    max_fractional_digits=4,
                )
                gross = bounded_idr(
                    int(
                        (quantity * Decimal(unit_price)).quantize(
                            Decimal("1"), rounding=ROUND_HALF_UP
                        )
                    ),
                    field=f"line {position} line_gross",
                )
                discount = bounded_idr(
                    int(
                        (Decimal(gross) * discount_percent / Decimal("100")).quantize(
                            Decimal("1"), rounding=ROUND_HALF_UP
                        )
                    ),
                    field=f"line {position} line_discount",
                )
                line_total = bounded_idr(
                    gross - discount, field=f"line {position} line_total"
                )
        except DocumentCalculationError:
            raise
        except DecimalException as exc:
            raise DocumentCalculationError(
                f"line {position} is outside supported numeric bounds"
            ) from exc
        commercial_meta = ProjectDocumentRepository._commercial_line_meta(line).get("commercial_meta", {})
        return (
            str(uuid.uuid4()), position, description, str(quantity), unit,
            unit_price, str(discount_percent), gross, discount, line_total,
            json.dumps(commercial_meta, ensure_ascii=False, sort_keys=True, separators=(",", ":")),
        )

    @classmethod
    def _replace_lines(cls, cursor: Any, document_id: str, lines: Sequence[Mapping[str, Any]]) -> None:
        if not isinstance(lines, Sequence) or isinstance(lines, (str, bytes)):
            raise DocumentCalculationError("document lines must be a sequence")
        if len(lines) > MAX_DOCUMENT_LINES:
            raise DocumentCalculationError(
                f"document may contain at most {MAX_DOCUMENT_LINES} lines"
            )
        cursor.execute("DELETE FROM project_document_lines WHERE document_id = %s", (document_id,))
        for position, line in enumerate(lines, start=1):
            values = cls._line_values(line, position)
            cursor.execute(
                """
                INSERT INTO project_document_lines (
                    id, document_id, position, description, quantity, unit,
                    unit_price, line_discount_percent, line_gross,
                    line_discount, line_total, commercial_meta
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb)
                """,
                (values[0], document_id, *values[1:]),
            )

    @staticmethod
    def _load_lines(cursor: Any, document_id: str) -> list[dict[str, Any]]:
        columns = [
            "id", "position", "description", "quantity", "unit", "unit_price",
            "line_discount_percent", "line_gross", "line_discount", "line_total",
            "commercial_meta",
        ]
        cursor.execute(
            """
            SELECT id, position, description, quantity, unit, unit_price,
                   line_discount_percent, line_gross, line_discount, line_total,
                   commercial_meta
            FROM project_document_lines WHERE document_id = %s ORDER BY position
            """,
            (document_id,),
        )
        lines = [_row_dict(cursor, columns, row) or {} for row in cursor.fetchall()]
        for line in lines:
            line["commercial_meta"] = _safe_json_object(line.get("commercial_meta")) or {}
        return lines

    @staticmethod
    def _load_allocations(cursor: Any, document_id: str) -> list[dict[str, Any]]:
        columns = ["id", "ledger_source_key", "amount", "ledger_amount", "ledger_snapshot", "created_at"]
        cursor.execute(
            """
            SELECT id, ledger_source_key, amount, ledger_amount, ledger_snapshot, created_at
            FROM project_document_allocations
            WHERE document_id = %s
            ORDER BY ledger_source_key, id
            """,
            (document_id,),
        )
        return [_row_dict(cursor, columns, row) or {} for row in cursor.fetchall()]

    @classmethod
    def _load_document(cls, cursor: Any, document_id: str, *, for_update: bool = False) -> dict[str, Any]:
        cursor.execute(
            "SELECT " + _SELECT_DOCUMENT + " FROM project_documents WHERE id = %s" + (" FOR UPDATE" if for_update else ""),  # nosec B608 -- columns and lock suffix are internal constants
            (document_id,),
        )
        document = _row_dict(cursor, _DOCUMENT_COLUMNS, cursor.fetchone())
        if not document:
            raise ProjectDocumentNotFound("document not found")
        document["immutable_snapshot"] = _safe_json_object(document.get("immutable_snapshot"))
        document["created_by"] = _safe_json_object(document.get("created_by"))
        document["updated_by"] = _safe_json_object(document.get("updated_by"))
        document["lines"] = cls._load_lines(cursor, document_id)
        document["allocations"] = cls._load_allocations(cursor, document_id)
        return document

    def get_document(self, document_id: str) -> dict[str, Any]:
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    return self._load_document(cursor, document_id)
        except ProjectDocumentError:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def list_documents(self, project_id: str) -> list[dict[str, Any]]:
        try:
            with self._connect() as connection:
                connection.autocommit = True
                with connection.pipeline():
                    documents_cursor = connection.cursor()
                    documents_cursor.execute(
                        "SELECT " + _SELECT_DOCUMENT +  # nosec B608 -- selected columns are module constants
                        " FROM project_documents WHERE project_id = %s "
                        "ORDER BY CASE document_type WHEN 'sales_order' THEN 0 ELSE 1 END, created_at, id",
                        (project_id,),
                    )
                    lines_cursor = connection.cursor()
                    lines_cursor.execute(
                        """
                        SELECT line.document_id, line.id, line.position, line.description,
                               line.quantity, line.unit, line.unit_price,
                               line.line_discount_percent, line.line_gross,
                               line.line_discount, line.line_total, line.commercial_meta
                        FROM project_document_lines line
                        JOIN project_documents document ON document.id = line.document_id
                        WHERE document.project_id = %s
                        ORDER BY line.document_id, line.position
                        """,
                        (project_id,),
                    )
                    allocations_cursor = connection.cursor()
                    allocations_cursor.execute(
                        """
                        SELECT allocation.document_id, allocation.id,
                               allocation.ledger_source_key, allocation.amount,
                               allocation.ledger_amount, allocation.ledger_snapshot,
                               allocation.created_at
                        FROM project_document_allocations allocation
                        JOIN project_documents document ON document.id = allocation.document_id
                        WHERE document.project_id = %s
                        ORDER BY allocation.document_id,
                                 allocation.ledger_source_key, allocation.id
                        """,
                        (project_id,),
                    )

                document_rows = documents_cursor.fetchall()
                line_rows = lines_cursor.fetchall()
                allocation_rows = allocations_cursor.fetchall()

            documents: list[dict[str, Any]] = []
            documents_by_id: dict[str, dict[str, Any]] = {}
            for row in document_rows:
                document = _row_dict(None, _DOCUMENT_COLUMNS, row) or {}
                document["immutable_snapshot"] = _safe_json_object(
                    document.get("immutable_snapshot")
                )
                document["created_by"] = _safe_json_object(document.get("created_by"))
                document["updated_by"] = _safe_json_object(document.get("updated_by"))
                document["lines"] = []
                document["allocations"] = []
                document_id = str(document.get("id") or "")
                if not document_id or document_id in documents_by_id:
                    raise ProjectDocumentUnavailable(
                        "database returned an invalid document read model"
                    )
                documents_by_id[document_id] = document
                documents.append(document)

            line_columns = (
                "id", "position", "description", "quantity", "unit", "unit_price",
                "line_discount_percent", "line_gross", "line_discount", "line_total",
                "commercial_meta",
            )
            for row in line_rows:
                if len(row) != len(line_columns) + 1:
                    raise ProjectDocumentUnavailable(
                        "database returned an invalid document line read model"
                    )
                document = documents_by_id.get(str(row[0]))
                if document is None:
                    raise ProjectDocumentUnavailable(
                        "database returned an orphan document line"
                    )
                line = _row_dict(None, line_columns, row[1:]) or {}
                line["commercial_meta"] = _safe_json_object(
                    line.get("commercial_meta")
                ) or {}
                document["lines"].append(line)

            allocation_columns = (
                "id", "ledger_source_key", "amount", "ledger_amount",
                "ledger_snapshot", "created_at",
            )
            for row in allocation_rows:
                if len(row) != len(allocation_columns) + 1:
                    raise ProjectDocumentUnavailable(
                        "database returned an invalid document allocation read model"
                    )
                document = documents_by_id.get(str(row[0]))
                if document is None:
                    raise ProjectDocumentUnavailable(
                        "database returned an orphan document allocation"
                    )
                document["allocations"].append(
                    _row_dict(None, allocation_columns, row[1:]) or {}
                )
            return documents
        except ProjectDocumentError:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def update_draft(
        self,
        document_id: str,
        changes: Mapping[str, Any],
        *,
        expected_version: int,
        idempotency_key: str,
        actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        allowed = {
            "issue_date", "due_date", "valid_until", "document_discount_amount",
            "document_discount_percent", "tax_percent", "notes", "payment_terms",
            "prepared_by", "client_signatory", "project_image_url", "lines",
        }
        supplied = dict(changes)
        if not supplied or set(supplied) - allowed:
            raise ValueError("document changes are empty or unsupported")
        if "document_discount_amount" in supplied:
            supplied["document_discount_amount"] = integer_rupiah(
                supplied["document_discount_amount"], field="document_discount_amount"
            )
        for field in ("document_discount_percent", "tax_percent"):
            if field in supplied:
                supplied[field] = str(
                    decimal_value(
                        supplied[field],
                        field=field,
                        maximum=PERCENT_MAX,
                        max_fractional_digits=4,
                    )
                )
        if "project_image_url" in supplied:
            supplied["project_image_url"] = _project_image_url(
                supplied["project_image_url"]
            )
        actor_json, _ = _actor(actor)
        request = {"document_id": document_id, "changes": supplied, "expected_version": expected_version}
        fields = {key: value for key, value in supplied.items() if key != "lines"}
        assignments = [f"{key} = %s" for key in fields]
        params = list(fields.values())
        assignments.extend(["lock_version = lock_version + 1", "updated_by = %s::jsonb", "updated_at = NOW()"])
        params.extend([actor_json, document_id, expected_version])
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(cursor, "document.update", idempotency_key, request)
                    if replay is not None:
                        return replay
                    existing = self._load_document(
                        cursor,
                        document_id,
                        for_update=True,
                    )
                    issued_edit = (
                        existing["status"] == "issued"
                        and existing["document_type"] == "invoice"
                    )
                    if existing["status"] != "draft" and not issued_edit:
                        raise ProjectDocumentConflict(
                            "only a draft document may be changed"
                        )
                    monetary_fields = {
                        "lines",
                        "document_discount_amount",
                        "document_discount_percent",
                        "tax_percent",
                    }
                    if (
                        existing["document_type"] == "receipt"
                        and monetary_fields.intersection(supplied)
                    ):
                        raise ProjectDocumentConflict(
                            "receipt amount is derived from authoritative allocations"
                        )
                    if issued_edit:
                        document = self._edit_issued_invoice(
                            cursor, existing, supplied,
                            expected_version=expected_version, actor_json=actor_json,
                        )
                        return self._complete(cursor, key_hash, document)
                    cursor.execute(
                        f"UPDATE project_documents SET {', '.join(assignments)} "  # nosec B608 -- assignments come from a field allowlist
                        "WHERE id = %s AND lock_version = %s AND status = 'draft' RETURNING project_id",
                        tuple(params),
                    )
                    row = cursor.fetchone()
                    if not row:
                        self._raise_document_draft_conflict(cursor, document_id, expected_version)
                    project_id = str(row[0])
                    if "lines" in supplied:
                        self._replace_lines(cursor, document_id, supplied["lines"])
                    document = self._load_document(cursor, document_id)
                    self._event(
                        cursor,
                        project_id=project_id,
                        document_id=document_id,
                        event_type="document.updated",
                        actor_json=actor_json,
                        data={"fields": sorted(supplied), "lock_version": document["lock_version"]},
                    )
                    return self._complete(cursor, key_hash, document)
        except (ProjectDocumentError, ValueError, TypeError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def _edit_issued_invoice(
        self,
        cursor: Any,
        existing: Mapping[str, Any],
        changes: Mapping[str, Any],
        *,
        expected_version: int,
        actor_json: str,
    ) -> dict[str, Any]:
        """Correct an issued invoice and reprint it under the same number.

        Receipts point at this row, so they stay attached. The only limit is
        money already received against it.
        """
        if int(existing["lock_version"]) != int(expected_version):
            raise ProjectDocumentConflict("optimistic lock version conflict")
        if self._renderer is None:
            raise ProjectDocumentUnavailable("document renderer is not configured")
        document_id, project_id = str(existing["id"]), str(existing["project_id"])
        cursor.execute(
            "SELECT " + _SELECT_PROJECT + " FROM projects WHERE id = %s FOR UPDATE",  # nosec B608 -- selected columns are module constants
            (project_id,),
        )
        project = _row_dict(cursor, _PROJECT_COLUMNS, cursor.fetchone())
        if not project or project["status"] == "cancelled":
            raise ProjectDocumentConflict("invoices cannot be changed for a cancelled project")
        project["created_by"] = _safe_json_object(project.get("created_by"))
        project["updated_by"] = _safe_json_object(project.get("updated_by"))
        previous = _safe_json_object(existing.get("immutable_snapshot")) or {}

        # The database only lets this one row, and its lines, change.
        cursor.execute(
            "SELECT set_config('hollawall.document_edit_target', %s, true)", (document_id,)
        )
        fields = {key: value for key, value in changes.items() if key != "lines"}
        if fields:
            cursor.execute(
                "UPDATE project_documents SET "  # nosec B608 -- names come from update_draft's allowlist
                + ", ".join(f"{key} = %s" for key in fields) + " WHERE id = %s",
                (*fields.values(), document_id),
            )
        if "lines" in changes:
            self._replace_lines(cursor, document_id, changes["lines"])
        document = self._load_document(cursor, document_id)
        if not document.get("lines"):
            raise ProjectDocumentConflict("sales_order and invoice require at least one line")
        total = int(self._calculate_totals(document)["total"])
        if total <= 0:
            raise DocumentCalculationError("invoice total must be positive")
        cursor.execute(
            """SELECT COALESCE(SUM(allocation.amount), 0)
               FROM project_documents receipt
               JOIN project_document_allocations allocation ON allocation.document_id = receipt.id
               WHERE receipt.document_type = 'receipt' AND receipt.status = 'issued'
                 AND receipt.applies_to_invoice_id = %s""",
            (document_id,),
        )
        paid = int(cursor.fetchone()[0] or 0)
        if total < paid:
            raise ProjectDocumentConflict("invoice total cannot be below the amount already paid")

        issuer_columns = [
            "issuer_key", "legal_name", "display_name", "number_code",
            "address", "phone", "email", "tax_identity", "bank_details",
            "logo_path", "profile_version",
        ]
        cursor.execute(
            "SELECT " + ", ".join(issuer_columns) +  # nosec B608 -- issuer columns are internal constants
            " FROM project_issuer_profiles WHERE issuer_key = %s",
            (document["issuer_key"],),
        )
        issuer = _row_dict(cursor, issuer_columns, cursor.fetchone())
        if not issuer:
            raise ProjectDocumentConflict("issuer profile is missing")
        issuer["bank_details"] = _safe_json_object(issuer.get("bank_details")) or {}
        self._require_payment_profile(
            cursor, project_id=project_id,
            payment_profile_key=document.get("payment_profile_key"),
        )
        issued_at = existing.get("issued_at")
        instant = _instant(
            datetime.fromisoformat(issued_at) if isinstance(issued_at, str) else issued_at
        )
        issue_date = document.get("issue_date") or instant.astimezone(JAKARTA).date()
        snapshot = self._canonical_snapshot(
            document=document,
            project=project,
            issuer=issuer,
            official_number=str(existing["official_number"]),
            issue_date=date.fromisoformat(issue_date) if isinstance(issue_date, str) else issue_date,
            instant=instant,
        )
        agreement = self._invoice_agreement(cursor, project_id)
        if agreement:
            snapshot["agreement"] = agreement
        snapshot_json, canonical_snapshot = _json(snapshot, label="snapshot")
        snapshot_hash = hashlib.sha256(snapshot_json.encode("utf-8")).hexdigest()
        pdf_bytes, renderer_version = self._rendered_pdf(canonical_snapshot)
        cursor.execute(
            """UPDATE project_documents
               SET immutable_snapshot = %s::jsonb, snapshot_sha256 = %s, renderer_version = %s,
                   lock_version = lock_version + 1, updated_by = %s::jsonb, updated_at = NOW()
               WHERE id = %s AND status = 'issued'""",
            (snapshot_json, snapshot_hash, renderer_version, actor_json, document_id),
        )
        cursor.execute(
            "DELETE FROM project_document_artifacts WHERE document_id = %s", (document_id,)
        )
        cursor.execute(
            """INSERT INTO project_document_artifacts (
                   document_id, byte_size, sha256, renderer_version, pdf_bytes
               ) VALUES (%s, %s, %s, %s, %s)""",
            (document_id, len(pdf_bytes), hashlib.sha256(pdf_bytes).hexdigest(),
             renderer_version, pdf_bytes),
        )
        cursor.execute("SELECT set_config('hollawall.document_edit_target', '', true)")
        self._event(
            cursor,
            project_id=project_id,
            document_id=document_id,
            event_type="document.edited",
            actor_json=actor_json,
            data={
                "fields": sorted(changes),
                "official_number": str(existing["official_number"]),
                "snapshot_sha256": snapshot_hash,
                # What the client may already hold, kept for the audit trail.
                "previous": {
                    "snapshot_sha256": existing.get("snapshot_sha256"),
                    "totals": previous.get("totals"),
                    "lines": previous.get("lines"),
                },
            },
        )
        return self._load_document(cursor, document_id)

    def _rendered_pdf(self, snapshot: Mapping[str, Any]) -> tuple[bytes, str]:
        rendered = self._renderer(snapshot)
        if (
            not isinstance(rendered, tuple)
            or len(rendered) != 2
            or not isinstance(rendered[0], bytes)
        ):
            raise ProjectDocumentUnavailable(
                "document renderer must return (pdf_bytes, renderer_version)"
            )
        pdf_bytes, renderer_version = rendered
        renderer_version = str(renderer_version or "").strip()
        if (
            not pdf_bytes.startswith(b"%PDF-")
            or len(pdf_bytes) > 10 * 1024 * 1024
            or not renderer_version
        ):
            raise ProjectDocumentUnavailable("document renderer returned an invalid PDF")
        return pdf_bytes, renderer_version

    @staticmethod
    def _raise_document_draft_conflict(cursor: Any, document_id: str, expected_version: int) -> None:
        cursor.execute("SELECT status, lock_version FROM project_documents WHERE id = %s", (document_id,))
        row = cursor.fetchone()
        if not row:
            raise ProjectDocumentNotFound("document not found")
        if str(row[0]) != "draft":
            raise ProjectDocumentConflict("only a draft document may be changed")
        if int(row[1]) != int(expected_version):
            raise ProjectDocumentConflict("optimistic lock version conflict")
        raise ProjectDocumentConflict("document draft update conflicted")

    @staticmethod
    def _ledger_row(cursor: Any, source_key: str, *, for_update: bool = True) -> dict[str, Any]:
        columns = [
            "source_key", "source_sheet", "source_row", "source_block", "message_id",
            "transaction_date", "amount", "transaction_type", "company", "wallet",
            "project", "project_id", "category", "description", "is_valid", "payload",
        ]
        if source_key.startswith("canonical:"):
            try:
                transaction_id = str(uuid.UUID(source_key.removeprefix("canonical:")))
            except ValueError as exc:
                raise ProjectDocumentConflict("receipt allocation source is invalid") from exc
            cursor.execute(
                """
                WITH RECURSIVE transaction_chain AS (
                    SELECT root.id AS root_id, root.id AS transaction_id
                    FROM financial_transactions root
                    WHERE root.id = %s
                      AND root.revision_of_id IS NULL
                      AND root.reversal_of_id IS NULL
                    UNION ALL
                    SELECT chain.root_id, successor.id
                    FROM transaction_chain chain
                    JOIN financial_transactions successor
                      ON successor.revision_of_id = chain.transaction_id
                      OR successor.reversal_of_id = chain.transaction_id
                )
                SELECT 'canonical:' || chain.root_id::text,
                       wallet.display_name,
                       1,
                       'pemasukan',
                       finance_transaction.source_reference,
                       (finance_transaction.occurred_at AT TIME ZONE 'Asia/Jakarta')::date,
                       finance_transaction.amount,
                       'Pemasukan',
                       project.company,
                       wallet.display_name,
                       project.name,
                       finance_transaction.project_id,
                       finance_transaction.category,
                       finance_transaction.description,
                       TRUE,
                       jsonb_build_object(
                           'cash_authority', 'postgresql',
                           'canonical_transaction_id', finance_transaction.id::text,
                           'transaction_version', finance_transaction.version,
                           'transaction_status', finance_transaction.status
                       )
                FROM transaction_chain chain
                JOIN financial_transactions finance_transaction
                  ON finance_transaction.id = chain.transaction_id
                JOIN projects project ON project.id = finance_transaction.project_id
                JOIN financial_postings posting
                  ON posting.transaction_id = finance_transaction.id
                 AND posting.wallet_id IS NOT NULL
                 AND posting.business_unit_id IS NOT NULL
                JOIN wallets wallet ON wallet.id = posting.wallet_id
                WHERE finance_transaction.transaction_type = 'inflow'
                  AND finance_transaction.status <> 'reversal'
                  AND NOT EXISTS (
                      SELECT 1 FROM financial_transactions successor
                      WHERE successor.revision_of_id = finance_transaction.id
                         OR successor.reversal_of_id = finance_transaction.id
                  )
                ORDER BY posting.id
                LIMIT 1
                FOR UPDATE OF finance_transaction
                """,
                (transaction_id,),
            )
        else:
            cursor.execute(
                "SELECT " + ", ".join(columns) + " FROM financial_ledger WHERE source_key = %s" +  # nosec B608 -- columns and lock suffix are internal constants
                (" FOR UPDATE" if for_update else ""),
                (source_key,),
            )
        row = _row_dict(cursor, columns, cursor.fetchone())
        if not row:
            raise ProjectDocumentConflict("receipt allocation source no longer exists")
        row["payload"] = _safe_json_object(row.get("payload")) or {}
        return row

    @staticmethod
    def _validate_income_row(row: Mapping[str, Any], *, project_id: str, issuer: Mapping[str, Any]) -> None:
        direction = str(row.get("transaction_type") or "").casefold()
        block = str(row.get("source_block") or "").casefold()
        if not row.get("is_valid") or direction not in {"pemasukan", "income"} or block in {
            "operasional", "office", "internal_transfer", "transfer", "hutang", "debt",
        }:
            raise ProjectDocumentConflict("receipt allocation must reference valid project income")
        if str(row.get("project_id") or "") != project_id:
            raise ProjectDocumentConflict("receipt allocation project does not match canonical project identity")
        wallet = str(issuer.get("wallet") or "").strip()
        company = str(issuer.get("company") or "").strip()
        if not wallet or not company:
            raise ProjectDocumentConflict(
                "receipt allocation requires non-empty project wallet and company"
            )
        if str(row.get("wallet") or "") != wallet:
            raise ProjectDocumentConflict("receipt allocation issuer wallet does not match")
        if str(row.get("company") or "") != company:
            raise ProjectDocumentConflict("receipt allocation issuer company does not match")
        if int(row.get("amount") or 0) <= 0:
            raise ProjectDocumentConflict("receipt allocation income amount is invalid")

    @classmethod
    def _locked_invoice_payment_state(
        cls,
        cursor: Any,
        *,
        invoice_id: str,
        project_id: str,
        excluding_receipt_id: str | None = None,
    ) -> dict[str, int]:
        cursor.execute(
            """
            SELECT immutable_snapshot
            FROM project_documents
            WHERE id = %s AND project_id = %s
              AND document_type = 'invoice' AND status = 'issued'
            FOR UPDATE
            """,
            (invoice_id, project_id),
        )
        row = cursor.fetchone()
        if not row:
            raise ProjectDocumentConflict(
                "receipt invoice target must be an issued invoice from the same project"
            )
        invoice_total = cls._issued_snapshot_total(row[0], label="invoice")
        if excluding_receipt_id is None:
            cursor.execute(
                """
                SELECT COALESCE(SUM(allocation.amount), 0)
                FROM project_documents receipt
                JOIN project_document_allocations allocation
                  ON allocation.document_id = receipt.id
                WHERE receipt.document_type = 'receipt'
                  AND receipt.status = 'issued'
                  AND receipt.applies_to_invoice_id = %s
                """,
                (invoice_id,),
            )
        else:
            cursor.execute(
                """
                SELECT COALESCE(SUM(allocation.amount), 0)
                FROM project_documents receipt
                JOIN project_document_allocations allocation
                  ON allocation.document_id = receipt.id
                WHERE receipt.document_type = 'receipt'
                  AND receipt.status = 'issued'
                  AND receipt.applies_to_invoice_id = %s
                  AND receipt.id <> %s
                """,
                (invoice_id, excluding_receipt_id),
            )
        paid = int(cursor.fetchone()[0] or 0)
        if paid > invoice_total:
            raise ProjectDocumentConflict("issued receipt allocations exceed invoice total")
        return {
            "invoice_total": invoice_total,
            "paid_total": paid,
            "outstanding": invoice_total - paid,
        }

    @staticmethod
    def _allocated_amount(cursor: Any, source_key: str, *, excluding_document_id: str) -> int:
        cursor.execute(
            """
            SELECT COALESCE(SUM(a.amount), 0)
            FROM project_document_allocations a
            JOIN project_documents d ON d.id = a.document_id
            WHERE a.ledger_source_key = %s
              AND a.document_id <> %s
              AND d.status <> 'void'
            """,
            (source_key, excluding_document_id),
        )
        return int(cursor.fetchone()[0] or 0)

    @staticmethod
    def _normalize_allocations(
        allocations: Sequence[Mapping[str, Any]],
    ) -> list[tuple[str, int]]:
        materialized = [dict(item) for item in allocations]
        if not materialized:
            raise ValueError("at least one allocation is required")
        if len(materialized) > MAX_RECEIPT_ALLOCATIONS:
            raise ValueError(
                f"receipt may contain at most {MAX_RECEIPT_ALLOCATIONS} allocations"
            )
        seen: set[str] = set()
        normalized: list[tuple[str, int]] = []
        for allocation in materialized:
            source_key = str(allocation.get("ledger_source_key") or "").strip()
            amount = allocation.get("amount")
            if (
                not source_key
                or source_key in seen
                or isinstance(amount, bool)
                or not isinstance(amount, int)
                or amount <= 0
            ):
                raise ValueError("receipt allocation is invalid")
            amount = bounded_idr(amount, field="receipt allocation amount")
            seen.add(source_key)
            normalized.append((source_key, amount))
        return sorted(normalized)

    def _read_receipt_authority(
        self,
        ledger: Mapping[str, Any],
        project: Mapping[str, Any],
        *,
        stage: str,
    ) -> dict[str, Any]:
        payload = _safe_json_object(ledger.get("payload")) or {}
        if payload.get("cash_authority") == "postgresql":
            canonical_id = str(payload.get("canonical_transaction_id") or "")
            if not canonical_id:
                raise ProjectDocumentConflict("canonical receipt source has invalid evidence")
            return {
                "schema_version": 1,
                "adapter_version": "postgresql-canonical-finance/1",
                "verification_stage": stage,
                "verified_at": _instant(self._now()).isoformat(),
                "source_key": str(ledger.get("source_key") or ""),
                "canonical_transaction_id": canonical_id,
                "transaction_version": int(payload.get("transaction_version") or 0),
                "direction": "Pemasukan",
                "amount": int(ledger.get("amount") or 0),
                "project_id": str(project.get("id") or ""),
                "wallet": str(project.get("wallet") or ""),
                "company": str(project.get("company") or ""),
            }
        if self._receipt_authority_reader is None:
            raise ProjectDocumentUnavailable(
                "receipt authority reader is not configured"
            )
        try:
            observed = dict(self._receipt_authority_reader(ledger, project))
        except ProjectDocumentError:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                "authoritative receipt Sheet verification failed"
            ) from exc
        expected = {
            "source_key": str(ledger.get("source_key") or ""),
            "source_sheet": str(ledger.get("source_sheet") or ""),
            "source_block": "pemasukan",
            "message_id": str(ledger.get("message_id") or "") or None,
            "direction": "Pemasukan",
            "amount": int(ledger.get("amount") or 0),
            "project_id": str(project.get("id") or ""),
            "wallet": str(project.get("wallet") or ""),
            "company": str(project.get("company") or ""),
        }
        mismatches = [
            field
            for field, value in expected.items()
            if observed.get(field) != value
        ]
        if mismatches:
            raise ProjectDocumentConflict(
                "authoritative receipt source mismatch: "
                + ", ".join(sorted(mismatches))
            )
        raw_hash = str(observed.get("raw_cells_sha256") or "")
        if len(raw_hash) != 64:
            raise ProjectDocumentConflict(
                "authoritative receipt source has invalid evidence"
            )
        return {
            "schema_version": 1,
            "adapter_version": "google-sheets-split-ledger/1",
            "verification_stage": stage,
            "verified_at": _instant(self._now()).isoformat(),
            **observed,
        }

    def _prepare_receipt_allocations(
        self,
        cursor: Any,
        *,
        document_id: str,
        project: Mapping[str, Any],
        allocations: Sequence[Mapping[str, Any]],
        stage: str,
    ) -> list[tuple[str, int, dict[str, Any], dict[str, Any]]]:
        prepared = []
        for source_key, amount in self._normalize_allocations(allocations):
            ledger = self._ledger_row(cursor, source_key)
            self._validate_income_row(
                ledger,
                project_id=str(project["id"]),
                issuer=project,
            )
            authority = self._read_receipt_authority(
                ledger,
                project,
                stage=stage,
            )
            available = int(ledger["amount"]) - self._allocated_amount(
                cursor,
                source_key,
                excluding_document_id=document_id,
            )
            if amount > available:
                raise ProjectDocumentConflict(
                    "receipt allocation exceeds available income"
                )
            prepared.append((source_key, amount, ledger, authority))
        return prepared

    @staticmethod
    def _insert_receipt_allocations(
        cursor: Any,
        *,
        document_id: str,
        prepared: Sequence[tuple[str, int, Mapping[str, Any], Mapping[str, Any]]],
    ) -> None:
        for source_key, amount, ledger, authority in prepared:
            snapshot_json, _ = _json(
                {
                    "schema_version": 1,
                    "projection_snapshot": dict(ledger),
                    "draft_authority": dict(authority),
                },
                label="receipt authority snapshot",
            )
            cursor.execute(
                """
                INSERT INTO project_document_allocations (
                    id, document_id, ledger_source_key, amount,
                    ledger_amount, ledger_snapshot
                ) VALUES (%s, %s, %s, %s, %s, %s::jsonb)
                """,
                (
                    str(uuid.uuid4()),
                    document_id,
                    source_key,
                    amount,
                    int(ledger["amount"]),
                    snapshot_json,
                ),
            )

    def lock_allocations(
        self,
        document_id: str,
        allocations: Sequence[Mapping[str, Any]],
        *,
        expected_version: int,
        idempotency_key: str,
        actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        normalized_allocations = self._normalize_allocations(allocations)
        materialized = [
            {"ledger_source_key": source_key, "amount": amount}
            for source_key, amount in normalized_allocations
        ]
        actor_json, _ = _actor(actor)
        request = {"document_id": document_id, "allocations": materialized, "expected_version": expected_version}
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(cursor, "document.allocate", idempotency_key, request)
                    if replay is not None:
                        return replay
                    cursor.execute(
                        "SELECT project_id FROM project_documents WHERE id = %s",
                        (document_id,),
                    )
                    identity = cursor.fetchone()
                    if not identity:
                        raise ProjectDocumentNotFound("document not found")
                    cursor.execute(
                        "SELECT id, wallet, company FROM projects WHERE id = %s FOR UPDATE",
                        (identity[0],),
                    )
                    project = _row_dict(
                        cursor, ["id", "wallet", "company"], cursor.fetchone()
                    ) or {}
                    if not project:
                        raise ProjectDocumentConflict("document project is missing")
                    document = self._load_document(cursor, document_id, for_update=True)
                    if document["status"] != "draft" or document["document_type"] != "receipt":
                        raise ProjectDocumentConflict("allocations require a receipt draft")
                    if int(document["lock_version"]) != int(expected_version):
                        raise ProjectDocumentConflict("optimistic lock version conflict")
                    if str(document["project_id"]) != str(project["id"]):
                        raise ProjectDocumentConflict("document project changed")
                    prepared = self._prepare_receipt_allocations(
                        cursor,
                        document_id=document_id,
                        project=project,
                        allocations=materialized,
                        stage="draft",
                    )
                    cursor.execute(
                        "DELETE FROM project_document_allocations WHERE document_id = %s",
                        (document_id,),
                    )
                    self._insert_receipt_allocations(
                        cursor,
                        document_id=document_id,
                        prepared=prepared,
                    )
                    allocation_total = bounded_idr(
                        sum(item[1] for item in prepared),
                        field="receipt allocation total",
                    )
                    self._replace_lines(
                        cursor,
                        document_id,
                        [
                            {
                                "description": "Pembayaran diterima",
                                "quantity": "1",
                                "unit": "pembayaran",
                                "unit_price": allocation_total,
                            }
                        ],
                    )
                    cursor.execute(
                        """
                        UPDATE project_documents
                        SET lock_version = lock_version + 1,
                            updated_by = %s::jsonb, updated_at = NOW()
                        WHERE id = %s AND status = 'draft' AND lock_version = %s
                        """,
                        (actor_json, document_id, expected_version),
                    )
                    if cursor.rowcount != 1:
                        raise ProjectDocumentConflict("optimistic lock version conflict")
                    result = self._load_document(cursor, document_id)
                    self._event(
                        cursor,
                        project_id=document["project_id"],
                        document_id=document_id,
                        event_type="document.allocations_locked",
                        actor_json=actor_json,
                        data={"count": len(prepared), "total": sum(item[1] for item in prepared)},
                    )
                    return self._complete(cursor, key_hash, result)
        except (ProjectDocumentError, ValueError, TypeError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def _revalidate_allocations(self, cursor: Any, document: Mapping[str, Any]) -> None:
        if document["document_type"] != "receipt":
            return
        allocations = document.get("allocations") or []
        if not allocations:
            raise ProjectDocumentConflict("receipt requires verified income allocations")
        if len(allocations) > MAX_RECEIPT_ALLOCATIONS:
            raise ProjectDocumentConflict(
                f"receipt may contain at most {MAX_RECEIPT_ALLOCATIONS} allocations"
            )
        cursor.execute(
            "SELECT id, wallet, company FROM projects WHERE id = %s FOR UPDATE",
            (document["project_id"],),
        )
        project = _row_dict(
            cursor, ["id", "wallet", "company"], cursor.fetchone()
        ) or {}
        for allocation in sorted(allocations, key=lambda item: str(item["ledger_source_key"])):
            ledger = self._ledger_row(cursor, allocation["ledger_source_key"])
            self._validate_income_row(
                ledger,
                project_id=document["project_id"],
                issuer=project,
            )
            available = int(ledger["amount"]) - self._allocated_amount(
                cursor, allocation["ledger_source_key"], excluding_document_id=document["id"]
            )
            if int(allocation["amount"]) > available:
                raise ProjectDocumentConflict("receipt allocation exceeds available income")
            if int(allocation["ledger_amount"]) != int(ledger["amount"]):
                raise ProjectDocumentConflict("receipt allocation source amount changed")
            snapshot = _safe_json_object(allocation.get("ledger_snapshot")) or {}
            draft_authority = snapshot.get("draft_authority")
            if not isinstance(draft_authority, Mapping):
                raise ProjectDocumentConflict(
                    "receipt allocation has no authoritative draft evidence"
                )
            issue_authority = self._read_receipt_authority(
                ledger,
                project,
                stage="issue",
            )
            for field in (
                "source_key",
                "source_sheet",
                "source_block",
                "message_id",
                "direction",
                "amount",
                "transaction_date",
                "project_id",
                "wallet",
                "company",
                "raw_cells_sha256",
                "canonical_transaction_id",
                "transaction_version",
            ):
                if issue_authority.get(field) != draft_authority.get(field):
                    raise ProjectDocumentConflict(
                        f"authoritative receipt source changed after draft: {field}"
                    )
            snapshot["issue_authority"] = issue_authority
            snapshot_json, canonical_snapshot = _json(
                snapshot,
                label="receipt authority snapshot",
            )
            cursor.execute(
                "UPDATE project_document_allocations SET ledger_snapshot = %s::jsonb "
                "WHERE id = %s",
                (snapshot_json, allocation["id"]),
            )
            allocation["ledger_snapshot"] = canonical_snapshot
        allocation_total = bounded_idr(
            sum(int(item["amount"]) for item in allocations),
            field="receipt allocation total",
        )
        if int(self._calculate_totals(document)["total"]) != allocation_total:
            raise ProjectDocumentConflict(
                "receipt total must equal authoritative allocation total"
            )

    @staticmethod
    def _calculate_totals(document: Mapping[str, Any]) -> dict[str, int | str]:
        try:
            with localcontext() as context:
                context.prec = 64
                subtotal = 0
                source_amounts = (
                    [item["amount"] for item in document.get("allocations") or []]
                    if document["document_type"] == "receipt"
                    else [line["line_total"] for line in document.get("lines") or []]
                )
                for position, amount in enumerate(source_amounts, start=1):
                    subtotal = bounded_idr(
                        subtotal + integer_rupiah(
                            amount, field=f"document source amount {position}"
                        ),
                        field="document subtotal",
                    )
                fixed_discount = integer_rupiah(
                    document.get("document_discount_amount") or 0,
                    field="document_discount_amount",
                )
                percent = decimal_value(
                    document.get("document_discount_percent") or "0",
                    field="document_discount_percent",
                    maximum=PERCENT_MAX,
                    max_fractional_digits=4,
                )
                if fixed_discount and percent:
                    raise DocumentCalculationError(
                        "document discount may be fixed or percentage, never both"
                    )
                percentage_discount = bounded_idr(
                    int(
                        (Decimal(subtotal) * percent / Decimal("100")).quantize(
                            Decimal("1"), rounding=ROUND_HALF_UP
                        )
                    ),
                    field="document discount",
                )
                discount = fixed_discount or percentage_discount
                taxable_base = subtotal - discount
                if taxable_base < 0:
                    raise ProjectDocumentConflict("document discount exceeds subtotal")
                taxable_base = bounded_idr(taxable_base, field="taxable base")
                tax_percent = decimal_value(
                    document.get("tax_percent") or "0",
                    field="tax_percent",
                    maximum=PERCENT_MAX,
                    max_fractional_digits=4,
                )
                tax = bounded_idr(
                    int(
                        (Decimal(taxable_base) * tax_percent / Decimal("100")).quantize(
                            Decimal("1"), rounding=ROUND_HALF_UP
                        )
                    ),
                    field="tax",
                )
                total = bounded_idr(taxable_base + tax, field="document total")
        except (DocumentCalculationError, ProjectDocumentConflict):
            raise
        except DecimalException as exc:
            raise DocumentCalculationError(
                "document calculation is outside supported bounds"
            ) from exc
        return {
            "subtotal": subtotal,
            "document_discount": discount,
            "taxable_base": taxable_base,
            "tax_percent": str(tax_percent),
            "tax": tax,
            "total": total,
        }

    @staticmethod
    def _issued_snapshot_total(snapshot: Any, *, label: str) -> int:
        decoded = _safe_json_object(snapshot)
        totals = decoded.get("totals") if decoded else None
        if not isinstance(totals, Mapping):
            raise ProjectDocumentConflict(f"{label} has no authoritative issued total")
        total = totals.get("total")
        if isinstance(total, bool) or not isinstance(total, int) or total < 0:
            raise ProjectDocumentConflict(f"{label} has an invalid authoritative issued total")
        return total

    @classmethod
    def _locked_issued_invoice_state(
        cls,
        cursor: Any,
        project_id: str,
    ) -> dict[str, int]:
        cursor.execute(
            """
            SELECT id, invoice_kind, immutable_snapshot
            FROM project_documents
            WHERE project_id = %s
              AND document_type = 'invoice'
              AND status = 'issued'
            ORDER BY id
            FOR UPDATE
            """,
            (project_id,),
        )
        rows = cursor.fetchall()
        total = 0
        for _invoice_id, _kind, snapshot in rows:
            total = bounded_idr(
                total + cls._issued_snapshot_total(snapshot, label="issued invoice"),
                field="issued invoice total",
            )
        return {
            "count": len(rows),
            "total": total,
            "active_final_count": sum(str(row[1]) == "FINAL" for row in rows),
        }

    @classmethod
    def _validate_sales_order_commercial_state(
        cls,
        cursor: Any,
        document: Mapping[str, Any],
    ) -> None:
        if document.get("document_type") != "sales_order":
            return
        cursor.execute(
            """
            SELECT id, immutable_snapshot
            FROM project_documents
            WHERE project_id = %s
              AND document_type = 'sales_order'
              AND status = 'issued'
            ORDER BY id
            FOR UPDATE
            """,
            (document["project_id"],),
        )
        active_sales_orders = cursor.fetchall()
        active_ids = [str(row[0]) for row in active_sales_orders]
        revision_of_id = str(document.get("revision_of_id") or "")
        if revision_of_id:
            if active_ids != [revision_of_id]:
                raise ProjectDocumentConflict(
                    "Sales Order revision source must be the sole active issued Sales Order"
                )
        elif active_ids:
            raise ProjectDocumentConflict("an active issued Sales Order already exists")
        issued_invoices = cls._locked_issued_invoice_state(
            cursor,
            str(document["project_id"]),
        )
        proposed_total = int(cls._calculate_totals(document)["total"])
        cursor.execute(
            "SELECT quotation_required FROM projects WHERE id = %s FOR SHARE",
            (document["project_id"],),
        )
        quotation_required = bool((cursor.fetchone() or (False,))[0])
        if quotation_required and not revision_of_id:
            cursor.execute(
                """
                SELECT amount
                FROM project_quotation_handoffs
                WHERE project_id = %s
                  AND status = 'accepted'
                  AND sales_order_id = %s
                FOR SHARE
                """,
                (document["project_id"], document["id"]),
            )
            accepted = cursor.fetchone()
            if not accepted:
                raise ProjectDocumentConflict(
                    "Sales Order requires an accepted quotation handoff"
                )
            if int(accepted[0]) != proposed_total:
                raise ProjectDocumentConflict(
                    "Sales Order total must equal the accepted quotation"
                )
        if revision_of_id and issued_invoices["active_final_count"]:
            current_total = cls._issued_snapshot_total(
                active_sales_orders[0][1],
                label="active Sales Order",
            )
            if proposed_total != current_total:
                raise ProjectDocumentConflict(
                    "Sales Order total is immutable while an active FINAL invoice exists"
                )
        if proposed_total < issued_invoices["total"]:
            raise ProjectDocumentConflict(
                "Sales Order total cannot be below issued invoice total"
            )

    @staticmethod
    def _validate_invoice_commercial_state(
        document: Mapping[str, Any],
        *,
        project_issuer_key: str,
    ) -> None:
        if (
            document.get("document_type") == "invoice"
            and str(document["issuer_key"]) != str(project_issuer_key)
        ):
            raise ProjectDocumentConflict("document issuer does not match the current project issuer")

    @staticmethod
    def _canonical_snapshot(
        *,
        document: Mapping[str, Any],
        project: Mapping[str, Any],
        issuer: Mapping[str, Any],
        official_number: str,
        issue_date: date,
        instant: datetime,
    ) -> dict[str, Any]:
        document_data = {
            key: value
            for key, value in document.items()
            if key not in {
                "immutable_snapshot", "snapshot_sha256", "renderer_version",
                "official_number", "status", "issued_at", "voided_at",
                "superseded_at", "void_reason", "superseded_by_id", "lines",
                "allocations", "created_by", "updated_by",
            }
        }
        document_data.update(
            {
                "status": "issued",
                "official_number": official_number,
                "issue_date": issue_date,
            }
        )
        project_data = {
            key: value
            for key, value in project.items()
            if key not in {"created_by", "updated_by"}
        }
        issuer_data = dict(issuer)
        return _plain(
            {
                "schema_version": 1,
                "issued_at": instant,
                "issuer": issuer_data,
                "project": project_data,
                "document": document_data,
                "lines": list(document.get("lines") or []),
                "allocations": list(document.get("allocations") or []),
                "totals": ProjectDocumentRepository._calculate_totals(document),
            }
        )

    @classmethod
    def _invoice_agreement(cls, cursor: Any, project_id: str) -> dict[str, Any] | None:
        """The agreed work an instalment belongs to, so its sheet can list it."""
        agreed = cls._agreed_value(cursor, project_id)
        quotation = (agreed or {}).get("quotation")
        if quotation:
            if not quotation.get("lines"):
                return None
            totals = cls._quotation_totals(quotation)
            issued_at, valid_until = quotation.get("issued_at"), quotation.get("valid_until")
            sent_on = (
                datetime.fromisoformat(str(issued_at)).astimezone(JAKARTA).date()
                if issued_at else None
            )
            return {
                "lines": totals["lines"],
                "totals": {key: value for key, value in totals.items() if key != "lines"},
                "deposit_percent": str(quotation["deposit_percent"]) if quotation.get("deposit_percent") else None,
                "tax_percent": str(quotation.get("tax_percent") or "0"),
                "valid_days": (date.fromisoformat(str(valid_until)) - sent_on).days
                if sent_on and valid_until else None,
            }
        cursor.execute(
            """
            SELECT orders.immutable_snapshot,
                   quotation.valid_until
                       - (quotation.issued_at AT TIME ZONE 'Asia/Jakarta')::date
            FROM project_documents AS orders
            LEFT JOIN project_quotation_handoffs AS quotation
                   ON quotation.sales_order_id = orders.id AND quotation.status = 'accepted'
            WHERE orders.project_id = %s
              AND orders.document_type = 'sales_order' AND orders.status = 'issued'
            ORDER BY orders.issued_at DESC
            LIMIT 1
            """,
            (project_id,),
        )
        row = cursor.fetchone()
        order = _safe_json_object(row[0]) if row else None
        if not row or not order or not order.get("lines"):
            return None
        terms = order.get("document") or {}
        return {
            "lines": order["lines"], "totals": order.get("totals") or {},
            "deposit_percent": terms.get("deposit_percent"),
            "tax_percent": terms.get("tax_percent"), "valid_days": row[1],
        }

    def issue_document(
        self,
        document_id: str,
        *,
        expected_version: int,
        idempotency_key: str,
        actor: Mapping[str, Any],
        issued_at: datetime | None = None,
    ) -> dict[str, Any]:
        actor_json, _ = _actor(actor)
        request = {
            "document_id": document_id,
            "expected_version": expected_version,
            "issued_at": issued_at,
        }
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(
                        cursor, "document.issue", idempotency_key, request
                    )
                    if replay is not None:
                        return replay
                    if self._renderer is None:
                        raise ProjectDocumentUnavailable(
                            "document renderer is not configured"
                        )
                    instant = _instant(issued_at or self._now())
                    cursor.execute(
                        "SELECT project_id FROM project_documents WHERE id = %s",
                        (document_id,),
                    )
                    identity = cursor.fetchone()
                    if not identity:
                        raise ProjectDocumentNotFound("document not found")
                    cursor.execute(
                        "SELECT " + _SELECT_PROJECT + " FROM projects WHERE id = %s FOR UPDATE",  # nosec B608 -- selected columns are module constants
                        (identity[0],),
                    )
                    project = _row_dict(cursor, _PROJECT_COLUMNS, cursor.fetchone())
                    if not project:
                        raise ProjectDocumentConflict("document project is missing")
                    document = self._load_document(cursor, document_id, for_update=True)
                    if document["status"] != "draft":
                        raise ProjectDocumentConflict("only a draft document may be issued")
                    if int(document["lock_version"]) != int(expected_version):
                        raise ProjectDocumentConflict("optimistic lock version conflict")
                    if str(document["project_id"]) != str(project["id"]):
                        raise ProjectDocumentConflict("document project changed")
                    project["created_by"] = _safe_json_object(project.get("created_by"))
                    project["updated_by"] = _safe_json_object(project.get("updated_by"))
                    if (
                        document["document_type"] != "invoice"
                        and str(document["issuer_key"]) != str(project["issuer_key"])
                    ):
                        raise ProjectDocumentConflict(
                            "document issuer does not match the current project issuer"
                        )
                    if document["document_type"] == "invoice" and project["status"] == "cancelled":
                        raise ProjectDocumentConflict(
                            "invoices cannot be created for a cancelled project"
                        )
                    if (
                        document["document_type"] in {"sales_order", "invoice"}
                        and not document.get("lines")
                    ):
                        raise ProjectDocumentConflict(
                            "sales_order and invoice require at least one line"
                        )
                    self._revalidate_allocations(cursor, document)
                    if (
                        document["document_type"] == "receipt"
                        and document.get("applies_to_invoice_id")
                    ):
                        payment = self._locked_invoice_payment_state(
                            cursor,
                            invoice_id=str(document["applies_to_invoice_id"]),
                            project_id=str(document["project_id"]),
                            excluding_receipt_id=str(document["id"]),
                        )
                        receipt_total = int(self._calculate_totals(document)["total"])
                        if receipt_total > payment["outstanding"]:
                            raise ProjectDocumentConflict(
                                "receipt total exceeds invoice outstanding amount"
                            )
                        cursor.execute(
                            "SELECT official_number FROM project_documents WHERE id = %s",
                            (document["applies_to_invoice_id"],),
                        )
                        # Printed on the receipt so the payer sees which bill it settles.
                        document["applied_invoice_number"] = str((cursor.fetchone() or ("",))[0] or "")
                    if document["document_type"] == "sales_order":
                        cursor.execute(
                            "SELECT deposit_percent FROM project_quotation_handoffs "
                            "WHERE project_id = %s AND status = 'accepted' "
                            "ORDER BY version DESC LIMIT 1",
                            (document["project_id"],),
                        )
                        agreed = cursor.fetchone()
                        # The order states the deposit agreed at Deal, not a brand default.
                        if agreed and agreed[0] is not None:
                            document["deposit_percent"] = format(Decimal(str(agreed[0])).normalize(), "f")
                    self._validate_sales_order_commercial_state(cursor, document)
                    self._validate_invoice_commercial_state(
                        document,
                        project_issuer_key=str(project["issuer_key"]),
                    )
                    agreement = (
                        self._invoice_agreement(cursor, str(document["project_id"]))
                        if document["document_type"] == "invoice" else None
                    )
                    if (
                        not str(document.get("template_key") or "").strip()
                        or str(document.get("template_version") or "") != "commercial-v3"
                    ):
                        raise ProjectDocumentConflict("document template identity is incomplete")
                    self._require_payment_profile(
                        cursor,
                        project_id=str(document["project_id"]),
                        payment_profile_key=document.get("payment_profile_key"),
                    )
                    year = instant.astimezone(JAKARTA).year
                    cursor.execute(
                        """
                        INSERT INTO project_document_number_counters (
                            issuer_key, document_type, calendar_year, last_value
                        ) VALUES (%s, %s, %s, 1)
                        ON CONFLICT (issuer_key, document_type, calendar_year)
                        DO UPDATE SET last_value = project_document_number_counters.last_value + 1,
                                      updated_at = NOW()
                        RETURNING last_value
                        """,
                        (document["issuer_key"], document["document_type"], year),
                    )
                    sequence = int(cursor.fetchone()[0])
                    issuer_columns = [
                        "issuer_key", "legal_name", "display_name", "number_code",
                        "address", "phone", "email", "tax_identity", "bank_details",
                        "logo_path", "profile_version",
                    ]
                    cursor.execute(
                        "SELECT " + ", ".join(issuer_columns) +  # nosec B608 -- issuer columns are internal constants
                        " FROM project_issuer_profiles WHERE issuer_key = %s FOR UPDATE",
                        (document["issuer_key"],),
                    )
                    issuer = _row_dict(cursor, issuer_columns, cursor.fetchone())
                    if not issuer:
                        raise ProjectDocumentConflict("issuer profile is missing")
                    issuer["bank_details"] = _safe_json_object(issuer.get("bank_details")) or {}
                    official_number = format_official_number(
                        document["document_type"], str(issuer["number_code"]), sequence, instant
                    )
                    issue_date = document.get("issue_date") or instant.astimezone(JAKARTA).date()
                    snapshot = self._canonical_snapshot(
                        document=document,
                        project=project,
                        issuer=issuer,
                        official_number=official_number,
                        issue_date=date.fromisoformat(issue_date) if isinstance(issue_date, str) else issue_date,
                        instant=instant,
                    )
                    if agreement:
                        snapshot["agreement"] = agreement
                    snapshot_json, canonical_snapshot = _json(snapshot, label="snapshot")
                    snapshot_hash = hashlib.sha256(snapshot_json.encode("utf-8")).hexdigest()
                    pdf_bytes, renderer_version = self._rendered_pdf(canonical_snapshot)
                    pdf_hash = hashlib.sha256(pdf_bytes).hexdigest()
                    original_number = None
                    if document.get("revision_of_id"):
                        cursor.execute(
                            """
                            UPDATE project_documents
                            SET status = 'superseded', superseded_by_id = %s,
                                superseded_at = %s, lock_version = lock_version + 1,
                                updated_by = %s::jsonb, updated_at = NOW()
                            WHERE id = %s AND status = 'issued'
                            RETURNING official_number
                            """,
                            (document_id, instant, actor_json, document["revision_of_id"]),
                        )
                        original_row = cursor.fetchone()
                        if not original_row:
                            raise ProjectDocumentConflict(
                                "revision source is not an issued document"
                            )
                        original_number = str(original_row[0])
                    cursor.execute(
                        """
                        UPDATE project_documents
                        SET status = 'issued', official_number = %s,
                            issue_date = %s, immutable_snapshot = %s::jsonb,
                            snapshot_sha256 = %s, renderer_version = %s, issued_at = %s,
                            lock_version = lock_version + 1,
                            updated_by = %s::jsonb, updated_at = NOW()
                        WHERE id = %s AND status = 'draft' AND lock_version = %s
                        """,
                        (
                            official_number, issue_date, snapshot_json, snapshot_hash,
                            renderer_version, instant, actor_json, document_id, expected_version,
                        ),
                    )
                    if cursor.rowcount != 1:
                        raise ProjectDocumentConflict("document issuance conflicted")
                    cursor.execute(
                        """
                        INSERT INTO project_document_artifacts (
                            document_id, byte_size, sha256, renderer_version, pdf_bytes
                        ) VALUES (%s, %s, %s, %s, %s)
                        """,
                        (document_id, len(pdf_bytes), pdf_hash, renderer_version, pdf_bytes),
                    )
                    issued = self._load_document(cursor, document_id)
                    if issued["immutable_snapshot"] != canonical_snapshot:
                        raise ProjectDocumentUnavailable("stored snapshot readback mismatch")
                    revision_links = {}
                    if document.get("revision_of_id"):
                        revision_links = {
                            "original_document_id": document["revision_of_id"],
                            "original_official_number": original_number,
                            "replacement_document_id": document_id,
                            "replacement_official_number": official_number,
                        }
                        self._event(
                            cursor,
                            project_id=document["project_id"],
                            document_id=document["revision_of_id"],
                            event_type="document.superseded",
                            actor_json=actor_json,
                            data=revision_links,
                        )
                    self._event(
                        cursor,
                        project_id=document["project_id"],
                        document_id=document_id,
                        event_type="document.issued",
                        actor_json=actor_json,
                        data={
                            "official_number": official_number,
                            "snapshot_sha256": snapshot_hash,
                            "pdf_sha256": pdf_hash,
                            "renderer_version": renderer_version,
                            **revision_links,
                        },
                    )
                    return self._complete(cursor, key_hash, issued)
        except (ProjectDocumentError, ValueError, TypeError):
            raise
        except Exception as exc:
            if _constraint_name(exc) == "uq_project_active_final_invoice":
                raise ProjectDocumentConflict(
                    "an active FINAL invoice already exists"
                ) from exc
            if _constraint_name(exc) == "uq_project_active_sales_order":
                raise ProjectDocumentConflict(
                    "an active issued Sales Order already exists"
                ) from exc
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def get_artifact(self, document_id: str) -> dict[str, Any]:
        columns = ["document_id", "mime_type", "byte_size", "sha256", "renderer_version", "pdf_bytes", "created_at"]
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    cursor.execute(
                        "SELECT document_id, mime_type, byte_size, sha256, renderer_version, pdf_bytes, created_at "
                        "FROM project_document_artifacts WHERE document_id = %s",
                        (document_id,),
                    )
                    row = cursor.fetchone()
            if not row:
                raise ProjectDocumentNotFound("document artifact not found")
            artifact = _row_dict(None, columns, row) or {}
            stored = artifact.pop("pdf_bytes")
            artifact["bytes"] = bytes(stored)
            return artifact
        except ProjectDocumentError:
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def _discard_draft_document(
        self,
        cursor: Any,
        document: Mapping[str, Any],
        *,
        reason: str,
        actor_json: str,
    ) -> None:
        """Remove a never-issued draft, leaving one project-level audit event.

        Drafts hold no official number or PDF, so nothing official is lost. The
        project-scoped delete gate is opened only around this draft's own rows.
        """
        document_id = str(document["id"])
        project_id = str(document["project_id"])
        cursor.execute(
            "SELECT 1 FROM project_quotation_handoffs "
            "WHERE sales_order_id = %s OR dp_invoice_id = %s LIMIT 1",
            (document_id, document_id),
        )
        if cursor.fetchone():
            raise ProjectDocumentConflict("Deal draft cannot be discarded")
        cursor.execute(
            "SELECT set_config('hollawall.project_hard_delete_target', %s, true)",
            (project_id,),
        )
        for statement in (
            "DELETE FROM project_document_allocations WHERE document_id = %s",
            "DELETE FROM project_document_lines WHERE document_id = %s",
            "DELETE FROM project_document_events WHERE document_id = %s",
            "DELETE FROM project_documents WHERE id = %s AND status = 'draft'",
        ):
            cursor.execute(statement, (document_id,))
        if cursor.rowcount != 1:
            raise ProjectDocumentConflict("draft document transition conflicted")
        cursor.execute("SELECT set_config('hollawall.project_hard_delete_target', '', true)")
        self._event(
            cursor,
            project_id=project_id,
            event_type="document.discarded",
            actor_json=actor_json,
            data={
                "document_id": document_id,
                "document_type": document["document_type"],
                "invoice_kind": document.get("invoice_kind"),
                "reason": reason,
            },
        )

    def void_document(
        self,
        document_id: str,
        *,
        reason: str,
        expected_version: int,
        idempotency_key: str,
        actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        reason = str(reason or "").strip()
        if not reason:
            raise ValueError("void reason is required")
        actor_json, _ = _actor(actor)
        request = {"document_id": document_id, "reason": reason, "expected_version": expected_version}
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(cursor, "document.void", idempotency_key, request)
                    if replay is not None:
                        return replay
                    cursor.execute(
                        "SELECT project_id FROM project_documents WHERE id = %s",
                        (document_id,),
                    )
                    identity = cursor.fetchone()
                    if not identity:
                        raise ProjectDocumentNotFound("document not found")
                    cursor.execute(
                        "SELECT id FROM projects WHERE id = %s FOR UPDATE",
                        (identity[0],),
                    )
                    project_row = cursor.fetchone()
                    if not project_row:
                        raise ProjectDocumentConflict("document project is missing")
                    current = self._load_document(cursor, document_id, for_update=True)
                    if current["status"] not in {"draft", "issued"}:
                        raise ProjectDocumentConflict(
                            "only a draft or issued document may be cancelled"
                        )
                    if int(current["lock_version"]) != int(expected_version):
                        raise ProjectDocumentConflict("optimistic lock version conflict")
                    if str(current["project_id"]) != str(project_row[0]):
                        raise ProjectDocumentConflict("document project changed")
                    if current["status"] == "draft":
                        self._discard_draft_document(
                            cursor, current, reason=reason, actor_json=actor_json
                        )
                        return self._complete(
                            cursor,
                            key_hash,
                            {
                                **current,
                                "status": "void",
                                "void_reason": reason,
                                "lock_version": int(current["lock_version"]) + 1,
                            },
                        )
                    if current["document_type"] == "sales_order":
                        issued_invoices = self._locked_issued_invoice_state(
                            cursor,
                            str(current["project_id"]),
                        )
                        if issued_invoices["count"]:
                            raise ProjectDocumentConflict(
                                "Sales Order cannot be voided while issued invoices exist"
                            )
                    cursor.execute(
                        """
                        UPDATE project_documents
                        SET status = 'void', void_reason = %s, voided_at = NOW(),
                            lock_version = lock_version + 1,
                            updated_by = %s::jsonb, updated_at = NOW()
                        WHERE id = %s AND status = 'issued' AND lock_version = %s
                        RETURNING project_id
                        """,
                        (reason, actor_json, document_id, expected_version),
                    )
                    row = cursor.fetchone()
                    if not row:
                        raise ProjectDocumentConflict("issued document transition conflicted")
                    document = self._load_document(cursor, document_id)
                    self._event(
                        cursor,
                        project_id=str(row[0]),
                        document_id=document_id,
                        event_type="document.voided",
                        actor_json=actor_json,
                        data={"reason": reason},
                    )
                    return self._complete(cursor, key_hash, document)
        except (ProjectDocumentError, ValueError, TypeError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    @staticmethod
    def _raise_issued_conflict(cursor: Any, document_id: str, expected_version: int) -> None:
        cursor.execute("SELECT status, lock_version FROM project_documents WHERE id = %s", (document_id,))
        row = cursor.fetchone()
        if not row:
            raise ProjectDocumentNotFound("document not found")
        if str(row[0]) != "issued":
            raise ProjectDocumentConflict("only an issued document may be changed")
        if int(row[1]) != int(expected_version):
            raise ProjectDocumentConflict("optimistic lock version conflict")
        raise ProjectDocumentConflict("issued document transition conflicted")

    def revise_document(
        self,
        document_id: str,
        *,
        expected_version: int,
        idempotency_key: str,
        actor: Mapping[str, Any],
    ) -> dict[str, Any]:
        actor_json, _ = _actor(actor)
        request = {"document_id": document_id, "expected_version": expected_version}
        revision_id = str(uuid.uuid4())
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    key_hash, _, replay = self._claim(cursor, "document.revise", idempotency_key, request)
                    if replay is not None:
                        return replay
                    original = self._load_document(cursor, document_id, for_update=True)
                    if original["status"] != "issued":
                        raise ProjectDocumentConflict("only an issued document may be revised")
                    if original["document_type"] == "receipt":
                        raise ProjectDocumentConflict(
                            "receipts cannot be revised; use payment reversal, receipt void, and a new receipt"
                        )
                    if int(original["lock_version"]) != int(expected_version):
                        raise ProjectDocumentConflict("optimistic lock version conflict")
                    revision = self._insert_document(
                        cursor,
                        document_id=revision_id,
                        project_id=original["project_id"],
                        issuer_key=original["issuer_key"],
                        document_type=original["document_type"],
                        invoice_kind=original.get("invoice_kind"),
                        values=original,
                        actor_json=actor_json,
                        revision_of_id=document_id,
                    )
                    if original.get("lines"):
                        self._replace_lines(cursor, revision_id, original["lines"])
                    self._event(
                        cursor,
                        project_id=original["project_id"],
                        document_id=revision_id,
                        event_type="document.revised",
                        actor_json=actor_json,
                        data={"revision_of_id": document_id},
                    )
                    return self._complete(cursor, key_hash, self._load_document(cursor, revision_id))
        except (ProjectDocumentError, ValueError, TypeError):
            raise
        except Exception as exc:
            if _constraint_name(exc) == "uq_project_pending_document_revision":
                raise ProjectDocumentConflict(
                    "a pending revision already exists for this document"
                ) from exc
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc

    def replay_audit(
        self,
        *,
        project_id: str | None = None,
        document_id: str | None = None,
    ) -> list[dict[str, Any]]:
        if bool(project_id) == bool(document_id):
            raise ValueError("provide exactly one of project_id or document_id")
        field = "project_id" if project_id else "document_id"
        value = project_id or document_id
        columns = ["id", "project_id", "document_id", "event_type", "event_data", "actor", "occurred_at"]
        try:
            with self._connect() as connection:
                with connection.cursor() as cursor:
                    cursor.execute(
                        f"SELECT {', '.join(columns)} FROM project_document_events "
                        f"WHERE {field} = %s ORDER BY id",  # nosec B608 -- field is selected from a two-value internal allowlist
                        (value,),
                    )
                    rows = cursor.fetchall()
            events = [_row_dict(None, columns, row) or {} for row in rows]
            for event in events:
                event["event_data"] = _safe_json_object(event["event_data"]) or {}
                event["actor"] = _safe_json_object(event["actor"]) or {}
            return events
        except (ProjectDocumentError, ValueError):
            raise
        except Exception as exc:
            raise ProjectDocumentUnavailable(
                f"Project document database unavailable: {type(exc).__name__}"
            ) from exc
