"""Durable PostgreSQL-to-Google-Sheets recap projection for a new workbook."""

from __future__ import annotations

import json
import os
import threading
from collections.abc import Callable, Mapping
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from typing import Any
from urllib.parse import quote

from security import secure_log
from services.canonical_dashboard_repository import CanonicalDashboardRepository
from services.canonical_dashboard_snapshot import build_canonical_dashboard_snapshot
from services.canonical_finance import CanonicalFinanceService
from services.financial_debt_repository import PostgresInterwalletDebtRepository
from services.financial_transaction_repository import PostgresFinancialTransactionRepository
from services.finance_sheets_recap import (
    FINANCE_TABS,
    FinanceRecapError,
    build_finance_recap_tables,
    finance_recap_snapshot_hash,
)
from services.interwallet_debt_service import InterwalletDebtService
from services.project_document_repository import ProjectDocumentRepository
from sheets_helper import authenticate


_RECAP_LOCK_ID = 764_341_986_015_202_635
_DEFAULT_INTERVAL_SECONDS = 30
_DEFAULT_BUILD_RETRY_SECONDS = 60
_MAX_BATCH_BYTES = 4_000_000
_MANAGED_MARKER = "hollawall.finance.recap.v1"

_state_lock = threading.Lock()
_state: dict[str, Any] = {
    "enabled": False,
    "running": False,
    "ready": False,
    "configured": False,
    "last_result": None,
    "last_error": None,
}


def _set_state(**values: Any) -> None:
    with _state_lock:
        _state.update(values)


def finance_sheets_recap_health() -> dict[str, Any]:
    with _state_lock:
        result = dict(_state)
    result["configured"] = bool(
        str(os.getenv("STATE_DATABASE_URL") or os.getenv("DATABASE_URL") or "").strip()
        and str(os.getenv("GOOGLE_CREDENTIALS") or "").strip()
        and str(os.getenv("FINANCIAL_RECAP_SHEETS_ID") or "").strip()
        and str(os.getenv("FINANCIAL_RECAP_SHEETS_TITLE") or "").strip()
        and str(os.getenv("FINANCIAL_RECAP_OWNER_EMAIL") or "").strip()
    )
    return result


def _env_bool(name: str, *, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    normalized = value.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise RuntimeError(f"{name} must be a boolean")


def _recap_enabled() -> bool:
    configured = bool(
        str(os.getenv("KOYEB_SERVICE_ID") or "").strip()
        and str(os.getenv("STATE_DATABASE_URL") or os.getenv("DATABASE_URL") or "").strip()
        and str(os.getenv("GOOGLE_CREDENTIALS") or "").strip()
        and str(os.getenv("FINANCIAL_RECAP_SHEETS_ID") or "").strip()
        and str(os.getenv("FINANCIAL_RECAP_SHEETS_TITLE") or "").strip()
        and str(os.getenv("FINANCIAL_RECAP_OWNER_EMAIL") or "").strip()
    )
    return _env_bool("FINANCIAL_RECAP_ENABLED", default=configured)


class PostgresFinanceRecapStore:
    """Destination-scoped checkpoint over transactional dirty signals."""

    def __init__(self, dsn: str, *, destination_key: str, workbook_id: str, connection_factory: Callable[..., Any] | None = None) -> None:
        self._dsn = str(dsn or "").strip()
        self.destination_key = destination_key
        self.workbook_id = workbook_id
        self._connection_factory = connection_factory
        if not self._dsn or not destination_key or not workbook_id:
            raise ValueError("Sheets recap requires a database and destination identity")

    def _connect(self):
        if self._connection_factory is not None:
            return self._connection_factory(self._dsn)
        import psycopg

        return psycopg.connect(self._dsn)

    @contextmanager
    def worker_lock(self):
        connection = self._connect()
        lock_key = f"{_RECAP_LOCK_ID}:{self.destination_key}"
        try:
            with connection.cursor() as cursor:
                cursor.execute("SELECT pg_advisory_lock(hashtextextended(%s, 0))", (lock_key,))
            connection.commit()
            yield
        finally:
            try:
                with connection.cursor() as cursor:
                    cursor.execute("SELECT pg_advisory_unlock(hashtextextended(%s, 0))", (lock_key,))
                connection.commit()
            except Exception:
                connection.rollback()
            connection.close()

    def current_outbox_id(self) -> int:
        connection = self._connect()
        try:
            with connection.cursor() as cursor:
                cursor.execute("SELECT COALESCE(MAX(id), 0) FROM financial_sheets_projection_outbox")
                row = cursor.fetchone()
            connection.commit()
            return int(row[0]) if row else 0
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def checkpoint(self) -> dict[str, Any] | None:
        connection = self._connect()
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT workbook_id, last_outbox_id, snapshot_sha256,
                           project_count, transaction_count, debt_count, status,
                           last_error_code, last_synced_at
                    FROM financial_sheets_projection_checkpoints
                    WHERE destination_key = %s
                    """,
                    (self.destination_key,),
                )
                row = cursor.fetchone()
            connection.commit()
            if row is None:
                return None
            return {
                "workbook_id": str(row[0]), "last_outbox_id": int(row[1]),
                "snapshot_sha256": str(row[2]) if row[2] else None,
                "project_count": int(row[3]), "transaction_count": int(row[4]),
                "debt_count": int(row[5]), "status": str(row[6]),
                "last_error_code": row[7], "last_synced_at": row[8],
            }
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def set_checkpoint(self, *, status: str, last_outbox_id: int | None = None,
                       snapshot_sha256: str | None = None, project_count: int | None = None,
                       transaction_count: int | None = None, debt_count: int | None = None,
                       error_code: str | None = None) -> None:
        if status not in {"pending", "syncing", "synced", "failed"}:
            raise ValueError("invalid recap checkpoint status")
        connection = self._connect()
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO financial_sheets_projection_checkpoints (
                        destination_key, workbook_id, last_outbox_id, snapshot_sha256,
                        project_count, transaction_count, debt_count, status,
                        last_error_code, last_synced_at, updated_at
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s,
                              CASE WHEN %s = 'synced' THEN now() ELSE NULL END, now())
                    ON CONFLICT (destination_key) DO UPDATE SET
                        status = EXCLUDED.status,
                        last_outbox_id = CASE WHEN %s THEN EXCLUDED.last_outbox_id ELSE financial_sheets_projection_checkpoints.last_outbox_id END,
                        snapshot_sha256 = COALESCE(EXCLUDED.snapshot_sha256, financial_sheets_projection_checkpoints.snapshot_sha256),
                        project_count = CASE WHEN %s THEN EXCLUDED.project_count ELSE financial_sheets_projection_checkpoints.project_count END,
                        transaction_count = CASE WHEN %s THEN EXCLUDED.transaction_count ELSE financial_sheets_projection_checkpoints.transaction_count END,
                        debt_count = CASE WHEN %s THEN EXCLUDED.debt_count ELSE financial_sheets_projection_checkpoints.debt_count END,
                        last_error_code = EXCLUDED.last_error_code,
                        last_synced_at = CASE WHEN EXCLUDED.status = 'synced' THEN now() ELSE financial_sheets_projection_checkpoints.last_synced_at END,
                        updated_at = now()
                    WHERE financial_sheets_projection_checkpoints.workbook_id = EXCLUDED.workbook_id
                    """,
                    (
                        self.destination_key, self.workbook_id, last_outbox_id or 0,
                        snapshot_sha256, project_count or 0, transaction_count or 0,
                        debt_count or 0, status, error_code, status,
                        last_outbox_id is not None,
                        project_count is not None, transaction_count is not None,
                        debt_count is not None,
                    ),
                )
                if cursor.rowcount != 1:
                    raise FinanceRecapError("recap checkpoint workbook identity changed")
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def export_events(self) -> list[dict[str, Any]]:
        connection = self._connect()
        try:
            connection.autocommit = True
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT id, aggregate_type, aggregate_id, aggregate_version,
                           export_key, payload, payload_sha256, created_at
                    FROM financial_export_outbox
                    ORDER BY export_ordinal, id
                    """
                )
                rows = cursor.fetchall()
            result = []
            for row in rows:
                payload = row[5]
                if isinstance(payload, str):
                    payload = json.loads(payload)
                result.append({
                    "id": str(row[0]), "aggregate_type": str(row[1]),
                    "aggregate_id": str(row[2]), "aggregate_version": int(row[3]),
                    "export_key": str(row[4]), "payload": dict(payload),
                    "payload_sha256": str(row[6]),
                    "created_at": row[7].isoformat() if hasattr(row[7], "isoformat") else str(row[7]),
                })
            return result
        finally:
            connection.close()


def ensure_financial_sheets_recap_schema(
    dsn: str, *, connection_factory: Callable[..., Any] | None = None,
) -> None:
    """Apply the recap's additive, idempotent schema before its worker starts."""
    selected_dsn = str(dsn or "").strip()
    if not selected_dsn:
        raise FinanceRecapError("finance Sheets recap requires a database connection")
    if connection_factory is None:
        import psycopg

        connector = psycopg.connect
    else:
        connector = connection_factory
    migration_path = Path(__file__).parents[1] / "dashboard_api" / "migrations" / "035_financial_sheets_recap.sql"
    migration_sql = migration_path.read_text(encoding="utf-8")
    from services.financial_schema import MIGRATION_LOCK_ID, _runner_sql

    with connector(selected_dsn) as connection:
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_xact_lock(%s)", (MIGRATION_LOCK_ID,))
            cursor.execute(
                "SELECT to_regclass('public.projects'), to_regclass('public.financial_export_outbox')"
            )
            required_tables = cursor.fetchone()
            if not required_tables or not all(required_tables):
                raise FinanceRecapError("canonical Project and finance export tables are unavailable")
            for statement in _runner_sql(migration_sql):
                cursor.execute(statement)
        connection.commit()


def verify_financial_recap_drive_file(
    client: Any, *, workbook_id: str, expected_title: str, expected_owner_email: str,
) -> None:
    """Fail closed unless the configured destination is the intended private file."""
    expected_owner = expected_owner_email.strip().casefold()
    if not expected_owner or "@" not in expected_owner:
        raise FinanceRecapError("finance recap owner identity is not configured")
    metadata = client.request(
        "get",
        f"https://www.googleapis.com/drive/v3/files/{quote(workbook_id, safe='')}",
        params={
            "supportsAllDrives": "true",
            "includeItemsFromAllDrives": "true",
            "fields": "id,name,mimeType,trashed,owners(emailAddress)",
        },
    ).json()
    owners = metadata.get("owners")
    observed_owners = {
        str(owner.get("emailAddress") or "").strip().casefold()
        for owner in owners if isinstance(owner, Mapping)
    } if isinstance(owners, list) else set()
    if (str(metadata.get("id") or "") != workbook_id
            or str(metadata.get("name") or "") != expected_title
            or metadata.get("mimeType") != "application/vnd.google-apps.spreadsheet"
            or metadata.get("trashed") is not False
            or observed_owners != {expected_owner}):
        raise FinanceRecapError("Google Drive file does not match the configured recap identity")


class GoogleFinanceRecapWorkbook:
    """Create, protect, replace, and read back the dedicated recap workbook."""

    def __init__(self, spreadsheet: Any, *, workbook_id: str, expected_title: str, service_account_email: str) -> None:
        if str(getattr(spreadsheet, "id", "")) != workbook_id:
            raise FinanceRecapError("Google Sheets workbook ID does not match configuration")
        if str(getattr(spreadsheet, "title", "")) != expected_title:
            raise FinanceRecapError("Google Sheets workbook title does not match configuration")
        self.spreadsheet = spreadsheet
        self.workbook_id = workbook_id
        self.expected_title = expected_title
        self.service_account_email = service_account_email
        self.worksheets: dict[str, Any] = {}

    @staticmethod
    def _quoted_tab(title: str) -> str:
        return "'" + title.replace("'", "''") + "'"

    @staticmethod
    def _column_name(index: int) -> str:
        result = ""
        while index:
            index, remainder = divmod(index - 1, 26)
            result = chr(65 + remainder) + result
        return result

    @staticmethod
    def _cell(value: Any) -> Any:
        if value is None:
            return ""
        if isinstance(value, (str, int, float, bool)):
            return value
        if hasattr(value, "isoformat"):
            return value.isoformat()
        raise FinanceRecapError("Sheets projection contains an unsupported cell value")

    def ensure_layout(self) -> None:
        titles = list(FINANCE_TABS)
        existing = {worksheet.title: worksheet for worksheet in self.spreadsheet.worksheets()}
        unexpected = set(existing) - set(titles)
        for title in unexpected:
            worksheet = existing[title]
            if title == "Sheet1" and not worksheet.get_all_values():
                continue
            raise FinanceRecapError("target workbook contains an unexpected tab")

        sync = existing.get("_SINKRONISASI")
        marker_rows = sync.get_all_values() if sync is not None else []
        marker = {row[0]: row[1] for row in marker_rows[1:] if len(row) >= 2}
        managed = marker.get("app") == _MANAGED_MARKER and marker.get("workbook_id") == self.workbook_id
        if not managed:
            for title, headers in FINANCE_TABS.items():
                worksheet = existing.get(title)
                if worksheet is None:
                    continue
                observed = worksheet.get_all_values()
                if observed and (observed[0] != list(headers) or any(any(cell for cell in row) for row in observed[1:])):
                    raise FinanceRecapError("target workbook already contains unrecognized data")
        elif any(
            title not in existing or not existing[title].get_all_values()
            or existing[title].get_all_values()[0] != list(headers)
            for title, headers in FINANCE_TABS.items()
        ):
            raise FinanceRecapError("managed recap workbook tabs do not match the expected layout")

        if "Sheet1" in existing and not existing["Sheet1"].get_all_values():
            self.spreadsheet.del_worksheet(existing["Sheet1"])
            existing.pop("Sheet1", None)
        for title, headers in FINANCE_TABS.items():
            worksheet = existing.get(title)
            if worksheet is None:
                worksheet = self.spreadsheet.add_worksheet(title=title, rows=100, cols=max(20, len(headers)))
            self.worksheets[title] = worksheet

        if managed:
            self._ensure_protection(initialize_layout=False)
            return
        self.spreadsheet.values_batch_clear(body={"ranges": ["'" + title.replace("'", "''") + "'!A:Z" for title in titles]})
        self.spreadsheet.values_batch_update(body={
            "valueInputOption": "RAW",
            "data": [
                {"range": "'_SINKRONISASI'!A1:B4", "values": [
                    list(FINANCE_TABS["_SINKRONISASI"]),
                    ["app", _MANAGED_MARKER],
                    ["workbook_id", self.workbook_id],
                    ["status", "initializing"],
                ]},
                *[{
                    "range": f"{self._quoted_tab(title)}!A1:{self._column_name(len(headers))}1",
                    "values": [list(headers)],
                } for title, headers in FINANCE_TABS.items() if title != "_SINKRONISASI"],
            ],
        })
        self._ensure_protection(initialize_layout=True)

    def _ensure_protection(self, *, initialize_layout: bool) -> None:
        metadata = self.spreadsheet.fetch_sheet_metadata(params={
            "fields": "sheets(properties(sheetId,title,gridProperties(frozenRowCount,hidden)),protectedRanges(protectedRangeId,description,range,warningOnly),basicFilter)"
        })
        requests = []
        if initialize_layout:
            requests.append({"updateSpreadsheetProperties": {
                "properties": {"locale": "id_ID", "timeZone": "Asia/Jakarta"},
                "fields": "locale,timeZone",
            }})
        sheet_meta = {sheet["properties"]["title"]: sheet for sheet in metadata.get("sheets", [])}
        widths = {
            "Holla": {0: 110, 1: 145, 2: 230, 3: 270, 4: 165, 9: 155, 10: 115, 11: 205, 12: 75},
            "Hojja": {0: 110, 1: 145, 2: 230, 3: 270, 4: 165, 9: 155, 10: 115, 11: 205, 12: 75},
            "TX Bali": {0: 110, 1: 145, 2: 230, 3: 270, 4: 165, 9: 155, 10: 115, 11: 205, 12: 75},
            "TX Surabaya": {0: 110, 1: 145, 2: 230, 3: 270, 4: 165, 9: 155, 10: 115, 11: 205, 12: 75},
            "Operasional Kantor": {0: 110, 1: 290, 2: 185, 7: 155, 8: 115, 9: 205, 10: 75},
            "Lainnya": {0: 110, 1: 180, 2: 230, 3: 270, 4: 165, 9: 155, 10: 115, 11: 205, 12: 75},
            "Daftar Project": {0: 205, 1: 280, 2: 155, 3: 230, 4: 130, 7: 155, 8: 145},
            "Hutang": {0: 205, 3: 190, 4: 190, 8: 130, 9: 205, 10: 250, 11: 75},
            "_CANONICAL_FINANCE_EXPORT": {0: 145, 1: 205, 3: 205, 4: 250, 5: 185, 6: 260, 7: 420},
            "_SINKRONISASI": {0: 180, 1: 420},
        }
        amount_columns = {
            "Holla": (5, 6, 7, 8), "Hojja": (5, 6, 7, 8),
            "TX Bali": (5, 6, 7, 8), "TX Surabaya": (5, 6, 7, 8),
            "Operasional Kantor": (3, 4, 5, 6), "Lainnya": (5, 6, 7, 8),
            "Daftar Project": (9, 10, 11, 12), "Hutang": (5, 6, 7),
        }
        date_columns = {
            "Holla": (0,), "Hojja": (0,), "TX Bali": (0,), "TX Surabaya": (0,),
            "Operasional Kantor": (0,), "Lainnya": (0,),
            "Daftar Project": (5, 6), "Hutang": (1, 2),
        }
        tab_colors = {
            "Holla": {"red": 0.0, "green": 0.62, "blue": 0.69},
            "Hojja": {"red": 0.52, "green": 0.48, "blue": 0.34},
            "TX Bali": {"red": 0.27, "green": 0.57, "blue": 0.54},
            "TX Surabaya": {"red": 0.08, "green": 0.24, "blue": 0.35},
            "Operasional Kantor": {"red": 0.78, "green": 0.31, "blue": 0.02},
        }
        for title, worksheet in self.worksheets.items():
            sheet = sheet_meta.get(title, {})
            sheet_id = int(sheet.get("properties", {}).get("sheetId", getattr(worksheet, "id")))
            if initialize_layout:
                properties = {"sheetId": sheet_id, "gridProperties": {"frozenRowCount": 1}, "hidden": title.startswith("_")}
                if title in tab_colors:
                    properties["tabColor"] = tab_colors[title]
                requests.append({"updateSheetProperties": {
                    "properties": properties,
                    "fields": "gridProperties.frozenRowCount,hidden" + (",tabColor" if title in tab_colors else ""),
                }})
                for column, pixel_size in widths.get(title, {}).items():
                    requests.append({"updateDimensionProperties": {
                        "range": {"sheetId": sheet_id, "dimension": "COLUMNS", "startIndex": column, "endIndex": column + 1},
                        "properties": {"pixelSize": pixel_size}, "fields": "pixelSize",
                    }})
                requests.append({"updateDimensionProperties": {
                    "range": {"sheetId": sheet_id, "dimension": "ROWS", "startIndex": 0, "endIndex": 1},
                    "properties": {"pixelSize": 34}, "fields": "pixelSize",
                }})
                requests.append({"repeatCell": {
                    "range": {"sheetId": sheet_id, "startRowIndex": 0, "endRowIndex": 1},
                    "cell": {"userEnteredFormat": {
                        "backgroundColor": {"red": 0.07, "green": 0.20, "blue": 0.29},
                        "textFormat": {"foregroundColor": {"red": 1, "green": 1, "blue": 1}, "bold": True},
                        "verticalAlignment": "MIDDLE", "wrapStrategy": "WRAP",
                    }}, "fields": "userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)",
                }})
                for column in amount_columns.get(title, ()):
                    requests.append({"repeatCell": {
                        "range": {"sheetId": sheet_id, "startRowIndex": 1, "startColumnIndex": column, "endColumnIndex": column + 1},
                        "cell": {"userEnteredFormat": {"numberFormat": {
                            "type": "NUMBER", "pattern": '"Rp" #,##0;[Red]"Rp" -#,##0;0',
                        }}}, "fields": "userEnteredFormat.numberFormat",
                    }})
                for column in date_columns.get(title, ()):
                    requests.append({"repeatCell": {
                        "range": {"sheetId": sheet_id, "startRowIndex": 1, "startColumnIndex": column, "endColumnIndex": column + 1},
                        "cell": {"userEnteredFormat": {"numberFormat": {"type": "DATE", "pattern": "d mmm yyyy"}}},
                        "fields": "userEnteredFormat.numberFormat",
                    }})
            if initialize_layout and not title.startswith("_") and not sheet.get("basicFilter"):
                requests.append({"setBasicFilter": {"filter": {
                    "range": {"sheetId": sheet_id, "startRowIndex": 0, "endColumnIndex": len(FINANCE_TABS[title])},
                }}})
            ranges = sheet.get("protectedRanges", [])
            if not any(item.get("description") == _MANAGED_MARKER and not item.get("warningOnly") for item in ranges):
                requests.append({"addProtectedRange": {"protectedRange": {
                    "range": {"sheetId": sheet_id}, "description": _MANAGED_MARKER,
                    "warningOnly": False,
                    "editors": {"users": [self.service_account_email]},
                }}})
            if not any(item.get("description") == _MANAGED_MARKER + ":header" and not item.get("warningOnly") for item in ranges):
                requests.append({"addProtectedRange": {"protectedRange": {
                    "range": {"sheetId": sheet_id, "startRowIndex": 0, "endRowIndex": 1},
                    "description": _MANAGED_MARKER + ":header", "warningOnly": False,
                    "editors": {"users": [self.service_account_email]},
                }}})
        if requests:
            self.spreadsheet.batch_update({"requests": requests})

    def replace_tables(self, tables: Mapping[str, list[list[Any]]], *, status_rows: list[list[Any]]) -> None:
        self.ensure_layout()
        prepared: dict[str, list[list[Any]]] = {}
        for title, headers in FINANCE_TABS.items():
            if title == "_SINKRONISASI":
                values = status_rows
            else:
                values = [list(headers), *tables.get(title, [])]
            prepared[title] = [
                [self._sheet_cell(title, column, cell) for column, cell in enumerate(row)]
                for row in values
            ]

        self.spreadsheet.values_batch_clear(body={"ranges": [f"{self._quoted_tab(title)}!A:Z" for title in FINANCE_TABS]})
        batches: list[list[dict[str, Any]]] = []
        current: list[dict[str, Any]] = []
        current_size = 0
        for title, values in prepared.items():
            width = len(FINANCE_TABS[title])
            sheet = self.worksheets[title]
            needed_rows = max(100, len(values))
            if needed_rows > sheet.row_count:
                sheet.add_rows(needed_rows - sheet.row_count)
            if width > sheet.col_count:
                sheet.add_cols(width - sheet.col_count)
            for offset in range(0, len(values), 500):
                chunk = values[offset:offset + 500]
                first = offset + 1
                last = first + len(chunk) - 1
                entry = {"range": f"{self._quoted_tab(title)}!A{first}:{self._column_name(width)}{last}", "values": chunk}
                size = len(json.dumps(entry, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
                if current and current_size + size > _MAX_BATCH_BYTES:
                    batches.append(current)
                    current, current_size = [], 0
                current.append(entry)
                current_size += size
        if current:
            batches.append(current)
        for batch in batches:
            self.spreadsheet.values_batch_update(body={"valueInputOption": "RAW", "data": batch})

        read_ranges = [
            f"{self._quoted_tab(title)}!A1:{self._column_name(len(FINANCE_TABS[title]))}{len(values)}"
            for title, values in prepared.items()
        ]
        observed = self.spreadsheet.values_batch_get(read_ranges, params={"valueRenderOption": "UNFORMATTED_VALUE"}).get("valueRanges", [])
        if len(observed) != len(read_ranges):
            raise FinanceRecapError("Google Sheets readback is incomplete")
        for title, expected, response in zip(FINANCE_TABS, prepared.values(), observed, strict=True):
            actual = response.get("values", [])
            if not _rows_equivalent(expected, actual):
                raise FinanceRecapError(f"Google Sheets readback differs in tab {title}")

    def write_sync_status(self, status_rows: list[list[Any]]) -> None:
        self.ensure_layout()
        expected = [[self._cell(cell) for cell in row] for row in status_rows]
        self.spreadsheet.values_batch_clear(body={"ranges": ["'_SINKRONISASI'!A:Z"]})
        self.spreadsheet.values_batch_update(body={
            "valueInputOption": "RAW",
            "data": [{"range": "'_SINKRONISASI'!A1:B" + str(len(expected)), "values": expected}],
        })
        observed = self.spreadsheet.values_batch_get(
            ["'_SINKRONISASI'!A1:B" + str(len(expected))],
            params={"valueRenderOption": "UNFORMATTED_VALUE"},
        ).get("valueRanges", [])
        if len(observed) != 1 or not _rows_equivalent(expected, observed[0].get("values", [])):
            raise FinanceRecapError("Google Sheets sync status readback differs")

    @classmethod
    def _sheet_cell(cls, title: str, column: int, value: Any) -> Any:
        cell = cls._cell(value)
        date_columns = {
            "Holla": (0,), "Hojja": (0,), "TX Bali": (0,), "TX Surabaya": (0,),
            "Operasional Kantor": (0,), "Lainnya": (0,),
            "Daftar Project": (5, 6), "Hutang": (1, 2),
        }
        if title in date_columns and column in date_columns[title] and isinstance(cell, str) and cell:
            try:
                parsed = date.fromisoformat(cell[:10])
            except ValueError:
                return cell
            return (parsed - date(1899, 12, 30)).days
        return cell


def _numeric_cell(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _rows_equivalent(expected: list[list[Any]], actual: list[list[Any]]) -> bool:
    if len(expected) != len(actual):
        return False
    for expected_row, actual_row in zip(expected, actual, strict=True):
        if len(expected_row) != len(actual_row):
            return False
        for left, right in zip(expected_row, actual_row, strict=True):
            if _numeric_cell(left) and _numeric_cell(right):
                if float(left) != float(right):
                    return False
            elif str(left) != str(right):
                return False
    return True


class FinancialSheetsRecapWorker:
    def __init__(self, *, dsn: str, workbook_id: str, expected_title: str, store: PostgresFinanceRecapStore | None = None, workbook: GoogleFinanceRecapWorkbook | None = None, snapshot_loader: Callable[[], tuple[Mapping[str, Any], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]] | None = None) -> None:
        self.workbook_id = workbook_id
        self.expected_title = expected_title
        self.destination_key = "hollawall-finance-recap:" + workbook_id
        self.store = store or PostgresFinanceRecapStore(dsn, destination_key=self.destination_key, workbook_id=workbook_id)
        self.workbook = workbook
        self._snapshot_loader = snapshot_loader or (lambda: _load_canonical_snapshot(dsn))

    def _workbook(self) -> GoogleFinanceRecapWorkbook:
        if self.workbook is not None:
            return self.workbook
        client = authenticate()
        spreadsheet = client.open_by_key(self.workbook_id)
        credentials = getattr(client, "auth", None)
        service_account_email = str(getattr(credentials, "service_account_email", "") or "")
        if not service_account_email:
            raise FinanceRecapError("Google service-account identity is unavailable")
        verify_financial_recap_drive_file(
            client, workbook_id=self.workbook_id, expected_title=self.expected_title,
            expected_owner_email=str(os.getenv("FINANCIAL_RECAP_OWNER_EMAIL") or ""),
        )
        self.workbook = GoogleFinanceRecapWorkbook(
            spreadsheet, workbook_id=self.workbook_id,
            expected_title=self.expected_title, service_account_email=service_account_email,
        )
        return self.workbook

    def sync_once(self) -> dict[str, Any]:
        if str(os.getenv("GOOGLE_SHEETS_ID") or "").strip() == self.workbook_id:
            raise FinanceRecapError("new recap destination must be different from the historic workbook")
        with self.store.worker_lock():
            checkpoint = self.store.checkpoint()
            if checkpoint and checkpoint["workbook_id"] != self.workbook_id:
                raise FinanceRecapError("recap checkpoint is bound to a different workbook")
            for attempt in range(3):
                target_outbox_id = self.store.current_outbox_id()
                if checkpoint and checkpoint["status"] == "synced" and checkpoint["last_outbox_id"] == target_outbox_id:
                    return {"status": "idle", "outbox_id": target_outbox_id, "snapshot_sha256": checkpoint["snapshot_sha256"]}
                self.store.set_checkpoint(status="syncing")
                snapshot, project_records, debt_records, export_events = self._snapshot_loader()
                tables = build_finance_recap_tables(
                    snapshot, project_records=project_records,
                    debt_records=debt_records, export_events=export_events,
                )
                snapshot_hash = finance_recap_snapshot_hash(tables)
                if self.store.current_outbox_id() != target_outbox_id and attempt < 2:
                    continue
                table_counts = {
                    "project_count": len(tables["Daftar Project"]),
                    "transaction_count": sum(len(tables[name]) for name in ("Holla", "Hojja", "TX Bali", "TX Surabaya", "Operasional Kantor", "Lainnya")),
                    "debt_count": len(tables["Hutang"]),
                }
                status_rows = [
                    list(FINANCE_TABS["_SINKRONISASI"]),
                    ["app", _MANAGED_MARKER], ["workbook_id", self.workbook_id],
                    ["status", "syncing"], ["last_outbox_id", target_outbox_id],
                    ["snapshot_sha256", snapshot_hash],
                ]
                recap = self._workbook()
                recap.replace_tables(tables, status_rows=status_rows)
                last_id = self.store.current_outbox_id()
                status = "synced" if last_id == target_outbox_id else "pending"
                completed_status_rows = [
                    list(FINANCE_TABS["_SINKRONISASI"]),
                    ["app", _MANAGED_MARKER], ["workbook_id", self.workbook_id],
                    ["status", status], ["last_outbox_id", target_outbox_id],
                    ["snapshot_sha256", snapshot_hash],
                ]
                recap.write_sync_status(completed_status_rows)
                self.store.set_checkpoint(
                    status=status, last_outbox_id=target_outbox_id,
                    snapshot_sha256=snapshot_hash, **table_counts,
                )
                return {"status": status, "outbox_id": target_outbox_id,
                        "current_outbox_id": last_id, "snapshot_sha256": snapshot_hash,
                        **table_counts}
            raise FinanceRecapError("finance data changed during three consecutive snapshot reads")


def _load_canonical_snapshot(dsn: str) -> tuple[Mapping[str, Any], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    transactions = CanonicalFinanceService(PostgresFinancialTransactionRepository(dsn))
    debts_service = InterwalletDebtService(PostgresInterwalletDebtRepository(dsn))
    projects_repository = ProjectDocumentRepository(dsn)
    dashboard_source = CanonicalDashboardRepository(dsn)

    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=5) as executor:
        transactions_future = executor.submit(transactions.list_effective_transactions)
        projects_future = executor.submit(projects_repository.list_projects)
        debts_future = executor.submit(debts_service.list_debts)
        registry_future = executor.submit(dashboard_source.registry)
        export_future = executor.submit(_read_export_events, dsn)
        current_transactions = transactions_future.result()
        projects = projects_future.result()
        debts = debts_future.result()
        registry = registry_future.result()
        export_events = export_future.result()
    snapshot = build_canonical_dashboard_snapshot(
        transaction_chains=[[record] for record in current_transactions],
        projects=projects, debts=debts, registry=registry,
    )
    return snapshot, projects, debts, export_events


def _read_export_events(dsn: str) -> list[dict[str, Any]]:
    import psycopg

    with psycopg.connect(dsn) as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT id, aggregate_type, aggregate_id, aggregate_version,
                       export_key, payload, payload_sha256, created_at
                FROM financial_export_outbox
                ORDER BY export_ordinal, id
                """
            )
            rows = cursor.fetchall()
    result = []
    for row in rows:
        payload = row[5]
        if isinstance(payload, str):
            payload = json.loads(payload)
        result.append({
            "id": str(row[0]), "aggregate_type": str(row[1]),
            "aggregate_id": str(row[2]), "aggregate_version": int(row[3]),
            "export_key": str(row[4]), "payload": dict(payload),
            "payload_sha256": str(row[6]),
            "created_at": row[7].isoformat() if hasattr(row[7], "isoformat") else str(row[7]),
        })
    return result


def build_financial_recap_worker() -> FinancialSheetsRecapWorker:
    dsn = str(os.getenv("STATE_DATABASE_URL") or os.getenv("DATABASE_URL") or "").strip()
    workbook_id = str(os.getenv("FINANCIAL_RECAP_SHEETS_ID") or "").strip()
    expected_title = str(os.getenv("FINANCIAL_RECAP_SHEETS_TITLE") or "").strip()
    owner_email = str(os.getenv("FINANCIAL_RECAP_OWNER_EMAIL") or "").strip()
    if (not dsn or not workbook_id or not expected_title or not owner_email
            or not str(os.getenv("GOOGLE_CREDENTIALS") or "").strip()):
        raise RuntimeError("finance Sheets recap requires the configured database, workbook, owner, title, and service account")
    if workbook_id == str(os.getenv("GOOGLE_SHEETS_ID") or "").strip():
        raise RuntimeError("finance Sheets recap workbook must differ from the historic workbook")
    return FinancialSheetsRecapWorker(dsn=dsn, workbook_id=workbook_id, expected_title=expected_title)


def run_financial_sheets_recap_service(*, stop_event: threading.Event | None = None) -> None:
    enabled = _recap_enabled()
    _set_state(enabled=enabled, running=False, ready=False, last_result=None, last_error=None)
    if not enabled:
        secure_log("INFO", "New finance Sheets recap worker disabled")
        return
    event = stop_event or threading.Event()
    interval = max(5, int(os.getenv("FINANCIAL_RECAP_INTERVAL_SECONDS") or _DEFAULT_INTERVAL_SECONDS))
    retry = max(5, int(os.getenv("FINANCIAL_RECAP_BUILD_RETRY_SECONDS") or _DEFAULT_BUILD_RETRY_SECONDS))
    _set_state(running=True)
    schema_ready = False
    while not event.is_set():
        try:
            worker = build_financial_recap_worker()
            if not schema_ready:
                ensure_financial_sheets_recap_schema(
                    str(os.getenv("STATE_DATABASE_URL") or os.getenv("DATABASE_URL") or "").strip()
                )
                schema_ready = True
            result = worker.sync_once()
            checkpoint = worker.store.checkpoint()
            latest = worker.store.current_outbox_id()
            ready = bool(checkpoint and checkpoint["status"] == "synced" and checkpoint["last_outbox_id"] == latest)
            _set_state(ready=ready, last_result=result, last_error=None)
            if result.get("status") != "idle":
                secure_log("INFO", f"Finance Sheets recap sync: {result}")
            wait_seconds = 2 if result.get("status") == "pending" else interval
        except Exception as exc:
            _set_state(ready=False, last_error=type(exc).__name__)
            secure_log("ERROR", f"Finance Sheets recap worker failed: {type(exc).__name__}: {exc}")
            wait_seconds = retry
        event.wait(wait_seconds)
    _set_state(running=False)
