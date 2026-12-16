"""Build an idempotent, human-readable Google Sheets recap from canonical finance."""

from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from collections.abc import Mapping, Sequence
from datetime import date, datetime
from typing import Any

from config.wallets import normalize_company_name


FINANCE_TABS = {
    "Holla": ("Tanggal", "Jenis", "Project", "Keterangan", "Kategori", "Nilai transaksi", "Pemasukan", "Pengeluaran", "Biaya admin", "Dompet", "Sumber", "ID Transaksi", "Versi"),
    "Hojja": ("Tanggal", "Jenis", "Project", "Keterangan", "Kategori", "Nilai transaksi", "Pemasukan", "Pengeluaran", "Biaya admin", "Dompet", "Sumber", "ID Transaksi", "Versi"),
    "TX Bali": ("Tanggal", "Jenis", "Project", "Keterangan", "Kategori", "Nilai transaksi", "Pemasukan", "Pengeluaran", "Biaya admin", "Dompet", "Sumber", "ID Transaksi", "Versi"),
    "TX Surabaya": ("Tanggal", "Jenis", "Project", "Keterangan", "Kategori", "Nilai transaksi", "Pemasukan", "Pengeluaran", "Biaya admin", "Dompet", "Sumber", "ID Transaksi", "Versi"),
    "Operasional Kantor": ("Tanggal", "Keterangan", "Kategori", "Nilai transaksi", "Pemasukan", "Pengeluaran", "Biaya admin", "Dompet", "Sumber", "ID Transaksi", "Versi"),
    "Lainnya": ("Tanggal", "Lingkup", "Project", "Keterangan", "Kategori", "Nilai transaksi", "Pemasukan", "Pengeluaran", "Biaya admin", "Dompet", "Sumber", "ID Transaksi", "Versi"),
    "Daftar Project": ("ID Project", "Nama Project", "Perusahaan", "Klien", "Status", "Tanggal mulai", "Tanggal selesai", "Dompet", "Jumlah transaksi", "Pemasukan", "Pengeluaran", "Arus kas", "Bagian investor 5% dari pemasukan"),
    "Hutang": ("ID Hutang", "Tanggal", "Jatuh tempo", "Pemberi", "Penerima", "Pokok", "Dibayar", "Sisa", "Status", "ID Project", "Nama Project", "Versi"),
    "_CANONICAL_FINANCE_EXPORT": ("Jenis data", "ID kanonis", "Versi", "ID ekspor", "Kunci ekspor", "Dibuat pada", "Hash payload sumber", "Payload JSON"),
    "_SINKRONISASI": ("Kunci", "Nilai"),
}

COMPANY_TABS = {
    "HOLLA": "Holla",
    "HOJJA": "Hojja",
    "TEXTURIN-BALI": "TX Bali",
    "TEXTURIN-SURABAYA": "TX Surabaya",
}
_INVESTOR_COMPANIES = frozenset({"HOLLA", "TEXTURIN-SURABAYA"})


class FinanceRecapError(RuntimeError):
    """The canonical snapshot cannot be safely represented in the recap."""


def _json(value: Any) -> str:
    def convert(item: Any) -> Any:
        if isinstance(item, (date, datetime)):
            return item.isoformat()
        return str(item)

    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=convert)


def _sha256(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _redact_export_payload(value: Any) -> Any:
    private_keys = {"email", "sender_id", "recorded_by", "purchased_by", "phone", "phone_number"}
    if isinstance(value, Mapping):
        result = {}
        for key, item in value.items():
            normalized = str(key).casefold()
            if normalized in private_keys or (normalized == "id" and "actor" in value):
                continue
            result[str(key)] = _redact_export_payload(item)
        return result
    if isinstance(value, (list, tuple)):
        return [_redact_export_payload(item) for item in value]
    return value


def _company_key(value: Any) -> str:
    normalized = normalize_company_name(str(value or ""))
    return str(normalized or "").strip().upper()


def _project_status(value: Any) -> str:
    return {
        "planned": "Direncanakan",
        "active": "Aktif",
        "completed": "Selesai",
        "cancelled": "Dibatalkan",
        "archived": "Arsip",
    }.get(str(value or "").casefold(), str(value or "Belum ditandai"))


def _transaction_values(row: Mapping[str, Any]) -> tuple[int, int, int, int]:
    amount = int(row.get("amount") or 0)
    fee = int(row.get("admin_fee") or 0)
    kind = str(row.get("transaction_type") or "").casefold()
    scope = str(row.get("scope") or "").casefold()
    if amount < 0 or fee < 0:
        raise FinanceRecapError("canonical transaction amount is negative")
    if scope == "internal_transfer":
        return amount, 0, 0, 0
    if kind == "pemasukan":
        return amount, amount, 0, fee
    if kind == "pengeluaran":
        return amount, 0, amount + fee, fee
    raise FinanceRecapError("canonical transaction direction is unsupported")


def _transaction_row(row: Mapping[str, Any], *, project_name: str = "", scope_label: str = "") -> list[Any]:
    amount, income, expense, fee = _transaction_values(row)
    kind = str(row.get("transaction_type") or "")
    if str(row.get("scope") or "") == "internal_transfer":
        kind = "Perpindahan internal"
    cells = [
        row.get("transaction_date") or "",
        scope_label or kind,
        project_name or row.get("project") or "",
        row.get("notes") or "",
        row.get("category") or "",
        amount,
        income,
        expense,
        fee,
        row.get("wallet") or "",
        row.get("input_source") or "",
        row.get("canonical_transaction_id") or row.get("source_key") or "",
        int(row.get("transaction_version") or 1),
    ]
    return cells


def build_finance_recap_tables(
    snapshot: Mapping[str, Any],
    *,
    project_records: Sequence[Mapping[str, Any]],
    debt_records: Sequence[Mapping[str, Any]],
    export_events: Sequence[Mapping[str, Any]] = (),
) -> dict[str, list[list[Any]]]:
    """Build all visible tabs from the same current canonical projection.

    Corrections and reversals follow the dashboard's effective-record model.
    The technical export tab keeps the immutable event chain for audit history.
    """
    transactions = snapshot.get("transactions")
    if not isinstance(transactions, Sequence) or isinstance(transactions, (str, bytes)):
        raise FinanceRecapError("canonical transaction list is invalid")
    projects_by_id: dict[str, Mapping[str, Any]] = {}
    for project in project_records:
        project_id = str(project.get("id") or "")
        if not project_id or project_id in projects_by_id:
            raise FinanceRecapError("canonical Project identity is missing or duplicated")
        projects_by_id[project_id] = project

    project_rollups: dict[str, dict[str, int]] = defaultdict(lambda: {"income": 0, "expense": 0, "count": 0})
    rows: dict[str, list[list[Any]]] = {name: [] for name in FINANCE_TABS}
    source_keys: set[str] = set()
    for raw in transactions:
        if not isinstance(raw, Mapping):
            raise FinanceRecapError("canonical transaction row is invalid")
        transaction_id = str(raw.get("canonical_transaction_id") or "")
        if not transaction_id or transaction_id in source_keys:
            raise FinanceRecapError("canonical transaction ID is missing or duplicated")
        source_keys.add(transaction_id)
        scope = str(raw.get("scope") or "").casefold()
        project_id = str(raw.get("project_id") or "")
        if scope == "project":
            project = projects_by_id.get(project_id)
            if project is None:
                raise FinanceRecapError("Project transaction references a missing Project")
            company = _company_key(project.get("company"))
            tab = COMPANY_TABS.get(company)
            if tab is None:
                raise FinanceRecapError("Project transaction company has no recap tab")
            _amount, income, expense, fee = _transaction_values(raw)
            project_rollups[project_id]["income"] += income
            project_rollups[project_id]["expense"] += expense + fee
            project_rollups[project_id]["count"] += 1
            rows[tab].append(_transaction_row(raw, project_name=str(project.get("name") or "")))
        elif scope == "office":
            amount, income, expense, fee = _transaction_values(raw)
            rows["Operasional Kantor"].append([
                raw.get("transaction_date") or "", raw.get("notes") or "",
                raw.get("office_category") or raw.get("category") or "", amount,
                income, expense, fee, raw.get("wallet") or "", raw.get("input_source") or "",
                transaction_id, int(raw.get("transaction_version") or 1),
            ])
        else:
            rows["Lainnya"].append(_transaction_row(raw, scope_label=scope or "Tidak diketahui"))

    projects_list: list[list[Any]] = []
    for project_id, project in projects_by_id.items():
        company = _company_key(project.get("company"))
        if company not in COMPANY_TABS:
            raise FinanceRecapError("Project company has no recap tab")
        totals = project_rollups[project_id]
        investor = totals["income"] * 5 // 100 if company in _INVESTOR_COMPANIES else 0
        projects_list.append([
            project_id, project.get("name") or "", COMPANY_TABS[company],
            project.get("client_company") or project.get("client_name") or "",
            _project_status(project.get("status")), project.get("start_date") or "",
            project.get("completion_date") or "", project.get("wallet") or "",
            totals["count"], totals["income"], totals["expense"],
            totals["income"] - totals["expense"], investor,
        ])
    projects_list.sort(key=lambda row: (str(row[2]).casefold(), str(row[1]).casefold(), str(row[0])))
    rows["Daftar Project"] = projects_list

    debts_seen: set[str] = set()
    wallet_names = {
        str(row.get("wallet_id") or ""): str(row.get("name") or "")
        for row in snapshot.get("wallets", [])
        if isinstance(row, Mapping)
    }
    for debt in debt_records:
        debt_id = str(debt.get("id") or debt.get("debt_id") or "")
        if not debt_id or debt_id in debts_seen:
            raise FinanceRecapError("canonical debt identity is missing or duplicated")
        debts_seen.add(debt_id)
        project_id = str(debt.get("project_id") or "")
        project = projects_by_id.get(project_id)
        rows["Hutang"].append([
            debt_id, debt.get("occurred_at") or "", debt.get("due_at") or "",
            debt.get("lender") or wallet_names.get(str(debt.get("lender_wallet_id") or ""), ""),
            debt.get("borrower") or wallet_names.get(str(debt.get("borrower_wallet_id") or ""), ""),
            int(debt.get("principal") or 0), int(debt.get("repaid") or 0),
            int(debt.get("outstanding") or 0), str(debt.get("status") or "").upper(),
            project_id, project.get("name", "") if project else "",
            int(debt.get("version") or 1),
        ])
    rows["Hutang"].sort(key=lambda row: (str(row[1]), str(row[0])), reverse=True)

    technical: list[list[Any]] = []
    for event in export_events:
        event_type = str(event.get("aggregate_type") or "")
        aggregate_id = str(event.get("aggregate_id") or "")
        event_version = int(event.get("aggregate_version") or 0)
        payload = _redact_export_payload(event.get("payload") or {})
        encoded = _json(payload)
        technical.append([
            event_type, aggregate_id, event_version, str(event.get("id") or ""),
            str(event.get("export_key") or ""), str(event.get("created_at") or ""),
            str(event.get("payload_sha256") or _sha256(encoded)), encoded,
        ])
    rows["_CANONICAL_FINANCE_EXPORT"] = technical
    rows["_SINKRONISASI"] = [["status", "siap"]]

    for tab in ("Holla", "Hojja", "TX Bali", "TX Surabaya", "Operasional Kantor", "Lainnya"):
        rows[tab].sort(key=lambda row: (str(row[0]), str(row[-2])), reverse=True)
    return rows


def finance_recap_snapshot_hash(tables: Mapping[str, Sequence[Sequence[Any]]]) -> str:
    return _sha256(_json({key: [list(row) for row in tables[key]] for key in sorted(tables)}))
