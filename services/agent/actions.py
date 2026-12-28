"""Turn a proposed plan into exact, server-written commands and execute them.

The model only names what it wants. Every value shown on the confirmation card
and every value saved comes from the same validated command built here, so the
admin confirms precisely what will be stored.
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Any

from config.wallets import DOMPET_COMPANIES, is_canonical_wallet_company_pair
from dashboard_api.write_contracts import (
    DASHBOARD_TIMEZONE,
    OFFICE_CATEGORIES,
    PROJECT_EXPENSE_CATEGORIES,
    PROJECT_INCOME_CATEGORIES,
    validate_transaction_request,
)
from services.agent.data import (
    STATUS_LABELS,
    DataError,
    Ledger,
    Row,
    company_label,
    match_score,
    parse_day,
    resolve_company,
    resolve_wallet,
    short_ref,
    wallet_label,
)
from services.project_documents import calculate_document_totals

LOGGER = logging.getLogger(__name__)
MAX_ACTIONS = 20
DOCUMENT_LABELS = {"sales_order": "Sales Order", "invoice": "Invoice", "receipt": "Kuitansi"}


class ActionFailed(RuntimeError):
    """A save that did not go through; ``certain`` is False when that is unknown."""

    def __init__(self, message: str, *, certain: bool = True) -> None:
        super().__init__(message)
        self.certain = certain


@dataclass(frozen=True, slots=True)
class Services:
    transactions: Any
    canonical_transactions: Any
    debts: Any
    gateway: Any
    documents: Any
    document_service: Any
    finance_ready: Callable[[], bool]
    documents_ready: Callable[[], bool]


def rupiah(value: int) -> str:
    sign = "-" if value < 0 else ""
    return f"{sign}Rp{abs(int(value)):,}".replace(",", ".")


def today() -> date:
    return datetime.now(DASHBOARD_TIMEZONE).date()


def _instant(day: str) -> str:
    return datetime.combine(date.fromisoformat(day), time.min, tzinfo=DASHBOARD_TIMEZONE).isoformat()


def _money(value: Any, field: str, *, zero: bool = False) -> int:
    if isinstance(value, str) and value.strip().isdigit():
        value = int(value)
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, bool) or not isinstance(value, int) or value < (0 if zero else 1) or value > 10**15:
        raise DataError(f"{field} harus angka rupiah bulat, misalnya 500000 untuk 500rb.")
    return value


def _clean(value: Any, field: str, limit: int, *, required: bool = True) -> str:
    text = " ".join(str(value or "").split()).lstrip("=+-@ ")
    if required and not text:
        raise DataError(f"{field} belum diisi.")
    if len(text) > limit:
        raise DataError(f"{field} maksimal {limit} karakter.")
    return text


def _category(value: Any, allowed: frozenset[str], label: str) -> str:
    text = " ".join(str(value or "").split())
    for item in allowed:
        if text.casefold() == item.casefold():
            return item
    if label == "pemasukan project" and text.casefold().startswith("tendon ") and text[7:].isdigit():
        return f"Tendon {int(text[7:])}"
    best = max(allowed, key=lambda item: match_score(text, item)) if text else ""
    if best and match_score(text, best) >= 0.85:
        return best
    raise DataError(f"Kategori '{text}' tidak ada untuk {label}. Pilih salah satu: {', '.join(sorted(allowed))}.")


def _step(value: Any) -> int | None:
    text = str(value or "").strip().casefold()
    return int(text[8:]) if text.startswith("langkah:") and text[8:].isdigit() else None


class PlanBuilder:
    def __init__(self, ledger: Ledger, services: Services, key: str) -> None:
        self.ledger = ledger
        self.services = services
        self.key = key
        self.steps: list[dict[str, Any]] = []
        self._touched: set[str] = set()

    def build(self, args: Mapping[str, Any]) -> dict[str, Any]:
        actions = args.get("aksi")
        if not isinstance(actions, list) or not actions:
            raise DataError("Isi 'aksi' dengan minimal satu langkah.")
        if len(actions) > MAX_ACTIONS:
            raise DataError(f"Maksimal {MAX_ACTIONS} langkah per rencana. Pecah menjadi beberapa rencana.")
        problems = []
        for number, action in enumerate(actions, 1):
            kind = str(action.get("jenis") or "") if isinstance(action, Mapping) else ""
            try:
                handler = _HANDLERS.get(kind)
                if handler is None:
                    raise DataError(f"jenis '{kind}' tidak dikenal. Pilihan: {', '.join(_HANDLERS)}.")
                needs_documents = kind in _DOCUMENT_KINDS
                if needs_documents and not self.services.documents_ready():
                    raise DataError("Penyimpanan project dan dokumen sedang dinonaktifkan di server.")
                if not needs_documents and not self.services.finance_ready():
                    raise DataError("Penyimpanan transaksi sedang tidak tersedia di server.")
                step = handler(self, action, f"{self.key}-{number}")
            except DataError as exc:
                problems.append(f"Langkah {number}: {exc}")
                # Keep numbering intact so later "langkah:N" references still resolve.
                step = {"label": "", "fields": [], "warnings": [], "command": {"op": "invalid"}, "planned": {}}
            self.steps.append({"jenis": kind, "status": "menunggu", "hasil": None, **step})
        if problems:
            raise DataError(" ".join(problems))
        return {
            "judul": _clean(args.get("judul"), "judul", 120),
            "status": "menunggu",
            "butuh_hapus": any(step["jenis"] in DESTRUCTIVE for step in self.steps),
            "aksi": self.steps,
        }

    # ---- references ----------------------------------------------------
    def _touch(self, identity: str) -> None:
        if identity in self._touched:
            raise DataError("data yang sama diubah dua kali dalam satu rencana. Gabungkan menjadi satu langkah.")
        self._touched.add(identity)

    def _planned(self, number: int, key: str, meaning: str) -> dict[str, Any]:
        if not 1 <= number <= len(self.steps) or key not in self.steps[number - 1]["planned"]:
            raise DataError(f"langkah:{number} bukan langkah sebelumnya yang menghasilkan {meaning}.")
        return self.steps[number - 1]["planned"][key]

    def _project(self, value: Any) -> dict[str, Any]:
        number = _step(value)
        if number is not None:
            return self._planned(number, "project", "project")
        found = self.ledger.project(value)
        return {**found, "target": found["id"]}

    def _document(self, value: Any, project: Any) -> dict[str, Any]:
        number = _step(value)
        if number is not None:
            return self._planned(number, "document", "dokumen")
        text = str(value or "").strip().casefold()
        if not text or not project:
            raise DataError("Sebut dokumen (ref D-) beserta project-nya.")
        found = self.ledger.project(project)
        for item in self.services.documents.list_documents(found["id"]):
            if text in {short_ref("D", item["id"]).casefold(), item["id"], str(item.get("official_number") or "").casefold()}:
                return {**document_view(item), "target": item["id"], "id": item["id"], "raw": item,
                        "version": int(item["lock_version"]), "project": found["nama"]}
        raise DataError(f"Dokumen '{value}' tidak ada di project {found['nama']}. Lihat dokumen_project, lalu pakai ref D-.")

    # ---- transactions --------------------------------------------------
    def record_transaction(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        direction = data.get("arah")
        if direction not in {"masuk", "keluar"}:
            raise DataError("arah harus 'masuk' atau 'keluar'.")
        office = data.get("lingkup") == "kantor" or (not data.get("project") and data.get("lingkup") != "project")
        day = parse_day(data.get("tanggal"), "tanggal") or today().isoformat()
        amount = _money(data.get("jumlah"), "jumlah")
        fee = _money(data.get("biaya_admin") or 0, "biaya_admin", zero=True)
        description = _clean(data.get("keterangan"), "keterangan", 150 if office else 200)
        payload: dict[str, Any] = {
            "idempotency_key": key, "date": day, "scope": "office" if office else "project",
            "direction": "Pemasukan" if direction == "masuk" else "Pengeluaran",
            "amount": amount, "admin_fee": fee, "description": description,
        }
        warnings: list[str] = []
        fields = [["Jumlah", rupiah(amount)]]
        if fee:
            fields.append(["Biaya admin", rupiah(fee)])
        project_id = ""
        if office:
            if direction != "keluar":
                raise DataError("Operasional Kantor hanya untuk pengeluaran. Pemasukan harus punya project.")
            if not data.get("dompet"):
                raise DataError("Biaya kantor dibayar dari dompet mana? Tanyakan ke admin: CV HB, TX SBY, atau TX BALI.")
            wallet = resolve_wallet(data["dompet"])
            payload.update(wallet=wallet, company=DOMPET_COMPANIES[wallet][0],
                           category=_category(data.get("kategori"), OFFICE_CATEGORIES, "biaya kantor"))
            fields.append(["Untuk", "Operasional Kantor"])
        else:
            project = self._project(data.get("project"))
            if project["status"] not in {"active", "planned"}:
                raise DataError(
                    f"Project {project['nama']} berstatus {STATUS_LABELS.get(project['status'])}; transaksi baru "
                    "hanya bisa dicatat di project aktif. Tawarkan mengaktifkan project dulu (ubah_project)."
                )
            if project["status"] == "planned":
                raise DataError(f"Project {project['nama']} belum aktif. Tambahkan ubah_project status aktif di langkah sebelumnya, lalu ajukan transaksi setelah itu selesai.")
            if data.get("dompet") and resolve_wallet(data["dompet"]) != project["wallet"]:
                raise DataError(
                    f"Project {project['nama']} terikat ke dompet {wallet_label(project['wallet'])}. "
                    "Kalau dibayar dari dompet lain, catat transaksinya lalu catat_hutang antar dompet."
                )
            incoming = direction == "masuk"
            category = _category(
                data.get("kategori"),
                PROJECT_INCOME_CATEGORIES if incoming else PROJECT_EXPENSE_CATEGORIES,
                "pemasukan project" if incoming else "pengeluaran project",
            )
            payload.update(wallet=project["wallet"], company=project["company"], category=category)
            project_id = project["target"] if isinstance(project["target"], str) else ""
            fields.append(["Project", f"{project['nama']} · {company_label(project['company'])}"])
            if data.get("pembeli"):
                if category == "Bahan":
                    payload["purchased_by"] = _clean(data["pembeli"], "pembeli", 100)
                else:
                    warnings.append("Nama pembeli hanya bisa disimpan untuk kategori Bahan, jadi tidak ikut tercatat.")
            payload["project"] = project["target"]
        checked = {**payload, "project": "x"} if not office else payload
        try:
            validate_transaction_request(checked, project_exists=lambda _value: True)
        except ValueError as exc:
            raise DataError(f"Data transaksi belum valid ({exc}).") from exc
        fields += [["Kategori", payload["category"]], ["Keterangan", description], ["Tanggal", day],
                   ["Dompet", wallet_label(payload["wallet"])]]
        if payload.get("purchased_by"):
            fields.append(["Dibeli oleh", payload["purchased_by"]])
        warnings += self._date_warning(day)
        warnings += self._duplicates(amount, direction, day, project_id, office)
        planned = {"nama": description, "root": {"step": len(self.steps) + 1, "field": "transaction_id"}, "available": amount}
        return self._result(
            "Catat pemasukan" if direction == "masuk" else "Catat pengeluaran", fields, warnings,
            {"op": "record", "payload": payload}, {"transaction": planned} if direction == "masuk" and not office else {},
        )

    @staticmethod
    def _date_warning(day: str) -> list[str]:
        value = date.fromisoformat(day)
        if value > today():
            return ["Tanggalnya di masa depan."]
        if value < today() - timedelta(days=366):
            return ["Tanggalnya lebih dari setahun lalu."]
        return []

    def _duplicates(self, amount: int, direction: str, day: str, project_id: str, office: bool) -> list[str]:
        center = date.fromisoformat(day)
        for row in self.ledger.rows:
            if (
                row.amount == amount and row.direction == direction
                and (row.scope == "kantor") == office and row.project_id == project_id
                and abs((date.fromisoformat(row.day) - center).days) <= 3
            ):
                return [f"Mirip transaksi yang sudah ada: {row.day}, {rupiah(row.amount)}, {row.description} ({row.ref})."]
        for step in self.steps:
            payload = step["command"].get("payload") or {}
            if (step["jenis"] == "catat_transaksi" and payload.get("amount") == amount
                    and payload.get("date") == day and payload.get("project") == (project_id or payload.get("project"))):
                return ["Jumlah dan tanggalnya sama dengan langkah lain di rencana ini."]
        return []

    def _transaction_fields(self, row: Row) -> list[list[str]]:
        return [
            ["Transaksi", f"{row.description or '-'} ({row.ref})"],
            ["Untuk", row.project or "Operasional Kantor"],
            ["Tanggal", row.day],
        ]

    def correct_transaction(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        row = self.ledger.transaction(data.get("transaksi"))
        self._touch(row.root_id)
        payload: dict[str, Any] = {"idempotency_key": key, "expected_version": row.version}
        fields = self._transaction_fields(row)
        before = len(fields)

        def change(name: str, label: str, old: Any, new: Any, shown=str) -> None:
            if new != old:
                payload[name] = new
                fields.append([label, f"{shown(old) or '-'} → {shown(new) or '-'}"])

        category = row.category
        if data.get("jumlah") is not None:
            change("amount", "Jumlah", row.amount, _money(data["jumlah"], "jumlah"), rupiah)
        if data.get("biaya_admin") is not None:
            change("admin_fee", "Biaya admin", row.fee, _money(data["biaya_admin"], "biaya_admin", zero=True), rupiah)
        if data.get("keterangan"):
            change("description", "Keterangan", row.description,
                   _clean(data["keterangan"], "keterangan", 150 if row.scope == "kantor" else 200))
        if data.get("kategori"):
            allowed, label = (
                (OFFICE_CATEGORIES, "biaya kantor") if row.scope == "kantor"
                else (PROJECT_INCOME_CATEGORIES, "pemasukan project") if row.direction == "masuk"
                else (PROJECT_EXPENSE_CATEGORIES, "pengeluaran project")
            )
            category = _category(data["kategori"], allowed, label)
            change("category", "Kategori", row.category, category)
        if data.get("tanggal"):
            day = parse_day(data["tanggal"], "tanggal")
            if day != row.day:
                payload["occurred_at"] = _instant(str(day))
                fields.append(["Tanggal", f"{row.day} → {day}"])
        if data.get("pembeli"):
            if category != "Bahan" or row.scope == "kantor":
                raise DataError("pembeli hanya bisa diisi untuk pengeluaran project kategori Bahan.")
            change("purchased_by", "Dibeli oleh", row.buyer, _clean(data["pembeli"], "pembeli", 100))
        if len(fields) == before:
            raise DataError("tidak ada yang berubah. Isi nilai baru. Project, arah, dan dompet tidak bisa dikoreksi; "
                            "hapus lalu catat ulang untuk itu.")
        payload["reason"] = _clean(data.get("alasan") or "Koreksi lewat Agent", "alasan", 500)
        return self._result("Koreksi transaksi", fields, [], {
            "op": "correct_transaction", "id": row.transaction_id, "payload": payload})

    def delete_transaction(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        row = self.ledger.transaction(data.get("transaksi"))
        self._touch(row.root_id)
        fields = [*self._transaction_fields(row), ["Jumlah", f"{rupiah(row.amount)} ({row.direction})"]]
        return self._result("Hapus transaksi", fields, ["Transaksi hilang dari saldo, laporan, dan Spreadsheets."], {
            "op": "reverse_transaction", "id": row.transaction_id,
            "payload": {"idempotency_key": key, "expected_version": row.version,
                        "reason": _clean(data.get("alasan") or "Dihapus lewat Agent", "alasan", 500)}})

    # ---- projects ------------------------------------------------------
    def create_project(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        name = _clean(data.get("nama"), "nama", 200)
        client = _clean(data.get("klien"), "klien", 200)
        if not data.get("unit"):
            raise DataError("Unit belum disebut: Holla, Hojja, Texturin Surabaya, atau Texturin Bali.")
        company = resolve_company(data["unit"])
        wallet = next(wallet for wallet in DOMPET_COMPANIES if is_canonical_wallet_company_pair(wallet, company))
        start = parse_day(data.get("tanggal_mulai"), "tanggal_mulai") or today().isoformat()
        values = {
            "name": name, "client_name": client, "wallet": wallet, "company": company,
            "client_company": _clean(data.get("klien_perusahaan"), "klien_perusahaan", 200, required=False),
            "client_address": _clean(data.get("klien_alamat"), "klien_alamat", 500, required=False),
            "client_contact": _clean(data.get("klien_kontak"), "klien_kontak", 200, required=False),
            "contract_notes": _clean(data.get("catatan"), "catatan", 2000, required=False),
            "referral_name": _clean(data.get("referral"), "referral", 200, required=False),
            "start_date": start,
        }
        values = {field: value for field, value in values.items() if value}
        warnings = []
        similar = [item["nama"] for score, item in self.ledger.find_projects(name) if score >= 0.9]
        if similar:
            warnings.append(f"Sudah ada project dengan nama mirip: {', '.join(similar[:3])}.")
        labels = {"client_company": "Perusahaan klien", "client_address": "Alamat", "client_contact": "Kontak",
                  "contract_notes": "Catatan", "referral_name": "Referral"}
        fields = [["Nama", name], ["Klien", client], ["Unit", company_label(company)], ["Dompet", wallet_label(wallet)],
                  ["Mulai", start], *[[labels[field], values[field]] for field in labels if field in values]]
        number = len(self.steps) + 1
        return self._result("Buat project", fields, warnings, {"op": "create_project", "key": key, "values": values}, {
            "project": {"nama": name, "wallet": wallet, "company": company, "status": "active", "id": "",
                        "target": {"step": number, "field": "project_id"}}})

    def update_project(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        found = self.ledger.project(data.get("project"))
        self._touch(found["id"])
        current = self.services.documents.get_project(found["id"])
        changes: dict[str, Any] = {}
        fields = [["Project", found["nama"]]]
        plain = {
            "nama": ("name", "Nama", 200), "klien": ("client_name", "Klien", 200),
            "klien_perusahaan": ("client_company", "Perusahaan klien", 200),
            "klien_alamat": ("client_address", "Alamat", 500), "klien_kontak": ("client_contact", "Kontak", 200),
            "catatan": ("contract_notes", "Catatan", 2000), "referral": ("referral_name", "Referral", 200),
        }
        for source, (field, label, limit) in plain.items():
            if data.get(source):
                new = _clean(data[source], source, limit)
                if new != (current.get(field) or ""):
                    changes[field] = new
                    fields.append([label, f"{current.get(field) or '-'} → {new}"])
        warnings = []
        if data.get("status"):
            status = {"aktif": "active", "selesai": "completed", "dibatalkan": "cancelled"}.get(str(data["status"]).casefold())
            if status is None:
                raise DataError("status harus aktif, selesai, atau dibatalkan.")
            if status != current["status"]:
                changes["status"] = status
                fields.append(["Status", f"{STATUS_LABELS.get(current['status'])} → {STATUS_LABELS[status]}"])
                if status != "active":
                    warnings.append("Transaksi baru tidak bisa dicatat selama project tidak aktif.")
        for source, field, label in (("tanggal_mulai", "start_date", "Mulai"), ("tanggal_selesai", "completion_date", "Selesai")):
            day = parse_day(data.get(source), source)
            if day and day != current.get(field):
                changes[field] = day
                fields.append([label, f"{current.get(field) or '-'} → {day}"])
        if not changes:
            raise DataError("tidak ada yang berubah pada project itu.")
        return self._result("Ubah project", fields, warnings, {
            "op": "update_project", "key": key, "id": found["id"], "changes": changes,
            "expected_version": int(current["lock_version"])})

    def delete_project(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        found = self.ledger.project(data.get("project"))
        self._touch(found["id"])
        rows = self.ledger.project_rows(found["id"])
        documents = self.services.documents.list_documents(found["id"])
        totals = self.ledger.project_totals(found)
        fields = [["Project", f"{found['nama']} · {company_label(found['company'])}"],
                  ["Ikut terhapus", f"{len(rows)} transaksi dan {len(documents)} dokumen"],
                  ["Pemasukan", rupiah(totals["pemasukan"])], ["Pengeluaran", rupiah(totals["pengeluaran"])]]
        return self._result("Hapus project", fields, ["Project beserta semua transaksi dan dokumennya terhapus permanen."], {
            "op": "delete_project", "key": key, "id": found["id"]})

    # ---- debts ---------------------------------------------------------
    def record_debt(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        if not data.get("dari_dompet") or not data.get("ke_dompet"):
            raise DataError("Hutang perlu dari_dompet (pemberi) dan ke_dompet (peminjam).")
        lender, borrower = resolve_wallet(data["dari_dompet"]), resolve_wallet(data["ke_dompet"])
        if lender == borrower:
            raise DataError("Dompet pemberi dan peminjam tidak boleh sama.")
        amount = _money(data.get("jumlah"), "jumlah")
        day = parse_day(data.get("tanggal"), "tanggal") or today().isoformat()
        due = parse_day(data.get("jatuh_tempo"), "jatuh_tempo")
        if due and due < day:
            raise DataError("jatuh_tempo lebih awal daripada tanggal hutang.")
        description = _clean(data.get("keterangan"), "keterangan", 500)
        command: dict[str, Any] = {
            "kind": "debt", "idempotency_key": key, "lender_wallet_label": lender, "borrower_wallet_label": borrower,
            "project_id": None, "project_label": None, "principal": amount, "currency": "IDR",
            "occurred_at": _instant(day), "due_at": _instant(due) if due else None, "description": description,
        }
        fields = [["Pemberi", wallet_label(lender)], ["Peminjam", wallet_label(borrower)], ["Jumlah", rupiah(amount)],
                  ["Tanggal", day], ["Jatuh tempo", due or "Tidak ada"], ["Keterangan", description]]
        if data.get("project"):
            project = self._project(data["project"])
            command["project_id"] = project["target"]
            fields.append(["Project", project["nama"]])
        warnings = self._date_warning(day)
        if any(item["pokok"] == amount and item["tanggal"] == day and item["pemberi"] == lender for item in self.ledger.debts):
            warnings.append("Sudah ada hutang dengan jumlah, tanggal, dan pemberi yang sama.")
        return self._result("Catat hutang antar dompet", fields, warnings, {"op": "create_debt", "command": command})

    def _debt_fields(self, debt: Mapping[str, Any]) -> list[list[str]]:
        return [["Hutang", f"{debt['keterangan']} ({debt['ref']})"],
                ["Dompet", f"{wallet_label(debt['peminjam'])} ke {wallet_label(debt['pemberi'])}"]]

    def repay_debt(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        debt = self.ledger.debt(data.get("hutang"))
        self._touch(debt["id"])
        amount = _money(data["jumlah"], "jumlah") if data.get("jumlah") is not None else debt["sisa"]
        if debt["sisa"] <= 0:
            raise DataError("Hutang itu sudah lunas.")
        if amount > debt["sisa"]:
            raise DataError(f"Pembayaran melebihi sisa hutang {rupiah(debt['sisa'])}.")
        day = parse_day(data.get("tanggal"), "tanggal") or today().isoformat()
        fields = [*self._debt_fields(debt), ["Dibayar", rupiah(amount)], ["Tanggal", day],
                  ["Sisa", f"{rupiah(debt['sisa'])} → {rupiah(debt['sisa'] - amount)}"]]
        return self._result("Bayar hutang", fields, self._date_warning(day), {
            "op": "repay_debt", "id": debt["id"], "payload": {
                "idempotency_key": key, "expected_version": debt["version"], "amount": amount,
                "occurred_at": _instant(day),
                "description": _clean(data.get("keterangan") or "Pembayaran hutang", "keterangan", 500)}})

    @staticmethod
    def _effective_events(debt: Mapping[str, Any], kind: str | None = None) -> list[dict[str, Any]]:
        closed = {event.get("corrects_event_id") for event in debt["events"]} | {
            event.get("reverses_event_id") for event in debt["events"]}
        return [
            event for event in debt["events"]
            if event["event_type"] != "reversal" and event["id"] not in closed
            and (kind is None or (event.get("corrected_event_type") or event["event_type"]) == kind)
        ]

    def correct_debt(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        debt = self.ledger.debt(data.get("hutang"))
        self._touch(debt["id"])
        part = data.get("bagian") or "pokok"
        if part not in {"pokok", "pembayaran"}:
            raise DataError("bagian harus 'pokok' atau 'pembayaran'.")
        events = self._effective_events(debt, "disbursement" if part == "pokok" else "repayment")
        if not events:
            raise DataError("Hutang itu belum punya pembayaran.")
        event = events[-1]
        if event["event_type"] == "correction":
            raise DataError("Bagian itu sudah pernah dikoreksi sekali; hapus lalu catat ulang dengan jumlah yang benar.")
        amount, old = _money(data.get("jumlah"), "jumlah"), int(event["amount"])
        if amount == old:
            raise DataError("Jumlahnya sama dengan yang tercatat.")
        if part == "pokok" and amount < debt["terbayar"]:
            raise DataError(f"Pokok tidak boleh di bawah yang sudah dibayar ({rupiah(debt['terbayar'])}).")
        if part == "pembayaran" and debt["terbayar"] - old + amount > debt["pokok"]:
            raise DataError(f"Total pembayaran akan melebihi pokok {rupiah(debt['pokok'])}.")
        label = "Pokok" if part == "pokok" else "Pembayaran terakhir"
        return self._result("Koreksi hutang", [*self._debt_fields(debt), [label, f"{rupiah(old)} → {rupiah(amount)}"]], [], {
            "op": "correct_debt", "id": debt["id"], "event_id": event["id"], "payload": {
                "idempotency_key": key, "expected_version": debt["version"], "amount": amount,
                "reason": _clean(data.get("alasan") or "Koreksi lewat Agent", "alasan", 500),
                "occurred_at": datetime.fromisoformat(str(event["occurred_at"])).isoformat()}})

    def delete_debt(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        debt = self.ledger.debt(data.get("hutang"))
        self._touch(debt["id"])
        only_payment = data.get("bagian") == "pembayaran"
        payments = self._effective_events(debt, "repayment")
        if only_payment and not payments:
            raise DataError("Hutang itu belum punya pembayaran untuk dibatalkan.")
        events = payments[-1:] if only_payment else [*reversed(payments), *self._effective_events(debt, "disbursement")]
        fields = self._debt_fields(debt)
        fields.append(["Pembayaran dibatalkan", rupiah(int(payments[-1]["amount"]))] if only_payment
                      else ["Pokok", rupiah(debt["pokok"])])
        if not only_payment and payments:
            fields.append(["Ikut dibatalkan", f"{len(payments)} pembayaran, total {rupiah(debt['terbayar'])}"])
        reason = _clean(data.get("alasan") or "Dihapus lewat Agent", "alasan", 500)
        now = datetime.now(DASHBOARD_TIMEZONE).isoformat(timespec="seconds")
        return self._result("Batalkan pembayaran hutang" if only_payment else "Hapus hutang", fields, [], {
            "op": "reverse_debt", "id": debt["id"], "events": [
                {"event_id": event["id"], "payload": {
                    "idempotency_key": f"{key}-{index}", "expected_version": debt["version"] + index,
                    "reason": reason, "occurred_at": now}}
                for index, event in enumerate(events)]})

    # ---- documents -----------------------------------------------------
    @staticmethod
    def _lines(value: Any) -> tuple[list[dict[str, Any]], int]:
        if not isinstance(value, list) or not value:
            raise DataError("baris belum diisi.")
        lines = [{
            "description": _clean(line.get("keterangan"), "keterangan baris", 500),
            "quantity": str(line.get("jumlah") or 1), "unit": _clean(line.get("satuan") or "ls", "satuan", 40),
            "unit_price": _money(line.get("harga"), "harga baris"), "line_discount_percent": "0",
        } for line in value if isinstance(line, Mapping)]
        try:
            return lines, int(calculate_document_totals(lines)["total"])
        except ValueError as exc:
            raise DataError(f"Baris dokumen belum valid ({exc}).") from exc

    def create_invoice(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        found = self.ledger.project(data.get("project"))
        kind = str(data.get("jenis_invoice") or "").upper()
        kind = {"TERMIN": "PROGRESS", "PELUNASAN": "FINAL"}.get(kind, kind)
        if kind not in {"DP", "PROGRESS", "FINAL"}:
            raise DataError("jenis_invoice harus DP, TERMIN, atau PELUNASAN.")
        summary = self.services.documents.get_project_payment_summary(found["id"])
        # None when there is no quotation yet; an invoice does not need one.
        residual = None if summary["contract_total"] is None else int(summary["unbilled_total"])
        values: dict[str, Any] = {}
        if data.get("baris"):
            values["lines"], total = self._lines(data["baris"])
            shown = "; ".join(f"{line['description']} {rupiah(line['unit_price'])}" for line in values["lines"][:5])
        elif data.get("jumlah") is not None:
            total = _money(data["jumlah"], "jumlah")
            default = {"DP": "Uang muka", "PROGRESS": "Termin", "FINAL": "Pelunasan akhir"}[kind]
            shown = _clean(data.get("keterangan") or default, "keterangan", 500)
            values["lines"] = [{"description": shown, "quantity": "1", "unit": "termin", "unit_price": total,
                                "line_discount_percent": "0"}]
        elif kind == "FINAL" and residual:
            total, shown = residual, "Pelunasan akhir"
        else:
            hint = f" Sisa yang belum ditagih {rupiah(residual)}." if residual else ""
            raise DataError(f"Berapa nilai invoice-nya?{hint}")
        due = parse_day(data.get("jatuh_tempo"), "jatuh_tempo")
        if due:
            values["due_date"] = due
        if data.get("catatan"):
            values["notes"] = _clean(data["catatan"], "catatan", 2000)
        label = {"DP": "Invoice DP", "PROGRESS": "Invoice termin", "FINAL": "Invoice pelunasan"}[kind]
        fields = [["Project", found["nama"]], ["Isi", shown], ["Nilai", rupiah(total)],
                  ["Jatuh tempo", due or "7 hari dari sekarang"]]
        if residual is not None:
            left = residual - total
            fields.insert(3, ["Sisa belum ditagih", f"{rupiah(residual)} → {rupiah(max(left, 0))}"
                              + (f" (lebih {rupiah(-left)} dari quotation)" if left < 0 else "")])
        return self._draft(f"Buat draf {label}", label, found["nama"], fields, {
            "op": "create_invoice", "key": key, "id": found["id"], "kind": kind, "values": values})

    def create_receipt(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        found = self.ledger.project(data.get("project"))
        invoice_id, invoice_label = None, "Tanpa invoice"
        if data.get("invoice"):
            invoice = self._document(data["invoice"], found["id"])
            if invoice["jenis"] != "Invoice" or invoice["status"] != "terbit":
                raise DataError("Kuitansi hanya bisa dikaitkan ke invoice yang sudah terbit.")
            invoice_id, invoice_label = invoice["target"], invoice["nomor"]
        number = _step(data.get("transaksi"))
        if number is not None:
            planned = self._planned(number, "transaction", "pemasukan project")
            source: Any = {"step": planned["root"]["step"], "field": "receipt_source"}
            available, name = planned["available"], planned["nama"]
        else:
            row = self.ledger.transaction(data.get("transaksi"))
            source = f"canonical:{row.root_id}"
            candidate = next((item for item in self.services.documents.list_receipt_candidates(found["id"])
                              if item["source_key"] == source), None)
            if candidate is None:
                raise DataError(f"{row.ref} bukan pemasukan project itu, atau sudah habis dibuatkan kuitansi.")
            available, name = int(candidate["available_amount"]), row.description
        amount = _money(data["jumlah"], "jumlah") if data.get("jumlah") is not None else available
        if amount > available:
            raise DataError(f"Sisa yang bisa dibuatkan kuitansi hanya {rupiah(available)}.")
        fields = [["Project", found["nama"]], ["Dari pemasukan", name], ["Nilai", rupiah(amount)], ["Untuk invoice", invoice_label]]
        values = {"notes": _clean(data["catatan"], "catatan", 2000)} if data.get("catatan") else {}
        return self._draft("Buat draf Kuitansi", "Kuitansi", found["nama"], fields, {
            "op": "create_receipt", "key": key, "id": found["id"], "invoice_id": invoice_id,
            "source": source, "amount": amount, "values": values})

    def _draft(self, label: str, kind: str, project: str, fields: list, command: dict[str, Any]) -> dict[str, Any]:
        number = len(self.steps) + 1
        return self._result(label, fields, [], command, {"document": {
            "jenis": kind, "status": "draf", "nomor": "Draf", "project": project, "id": "", "raw": None,
            "nilai": next(value for name, value in fields if name == "Nilai"),
            "target": {"step": number, "field": "document_id"}, "version": {"step": number, "field": "version"}}})

    def update_draft(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        document = self._document(data.get("dokumen"), data.get("project"))
        issued_invoice = document["status"] == "terbit" and (document["raw"] or {}).get("document_type") == "invoice"
        if not document["raw"] or (document["status"] != "draf" and not issued_invoice):
            raise DataError("Yang bisa diubah hanya dokumen draf atau invoice terbit.")
        self._touch(document["id"])
        fields = [["Dokumen", f"{document['jenis']} {document['nomor']}"], ["Project", document["project"]]]
        changes: dict[str, Any] = {}
        if data.get("baris"):
            changes["lines"], total = self._lines(data["baris"])
            fields.append(["Nilai", f"{document['nilai']} → {rupiah(total)}"])
        due = parse_day(data.get("jatuh_tempo"), "jatuh_tempo")
        if due:
            changes["due_date"] = due
            fields.append(["Jatuh tempo", f"{document['raw'].get('due_date') or '-'} → {due}"])
        if data.get("catatan"):
            changes["notes"] = _clean(data["catatan"], "catatan", 2000)
            fields.append(["Catatan", changes["notes"]])
        if not changes:
            raise DataError("Isi baris, jatuh_tempo, atau catatan yang baru.")
        warnings = ["Nomor tetap sama dan PDF dicetak ulang."] if issued_invoice else []
        return self._result("Ubah invoice" if issued_invoice else "Ubah draf dokumen", fields, warnings, {
            "op": "update_draft", "key": key, "id": document["id"], "changes": changes,
            "expected_version": document["version"]})

    def issue_document(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        document = self._document(data.get("dokumen"), data.get("project"))
        if document["status"] != "draf":
            raise DataError(f"Dokumen itu berstatus {document['status']}, bukan draf.")
        if document["id"]:
            self._touch(document["id"])
        fields = [["Dokumen", document["jenis"]], ["Project", document["project"]], ["Nilai", document["nilai"]]]
        return self._result("Terbitkan dokumen", fields, ["Nomor resmi dibuat. Invoice masih bisa diubah, kuitansi terkunci."], {
            "op": "issue_document", "key": key, "id": document["target"], "expected_version": document["version"]})

    def void_document(self, data: Mapping[str, Any], key: str) -> dict[str, Any]:
        document = self._document(data.get("dokumen"), data.get("project"))
        if document["status"] not in {"terbit", "draf"}:
            raise DataError(f"Dokumen ini sudah {document['status']}.")
        draft = document["status"] == "draf"
        self._touch(document["id"])
        reason = _clean(data.get("alasan"), "alasan", 500)
        name = f"{document['jenis']} (draf)" if draft else f"{document['jenis']} {document['nomor']}"
        fields = [["Dokumen", name], ["Project", document["project"]],
                  ["Nilai", document["nilai"]], ["Alasan", reason]]
        warning = "Draf ini dihapus." if draft else "Dokumen menjadi batal dan nomornya tidak dipakai lagi."
        return self._result("Batalkan dokumen", fields, [warning], {
            "op": "void_document", "key": key, "id": document["id"], "reason": reason,
            "expected_version": document["version"]})

    @staticmethod
    def _result(label: str, fields: list, warnings: list[str], command: dict[str, Any], planned: dict | None = None):
        return {"label": label, "fields": fields, "warnings": warnings, "command": command, "planned": planned or {}}


_HANDLERS: dict[str, Callable[[PlanBuilder, Mapping[str, Any], str], dict[str, Any]]] = {
    "catat_transaksi": PlanBuilder.record_transaction,
    "koreksi_transaksi": PlanBuilder.correct_transaction,
    "hapus_transaksi": PlanBuilder.delete_transaction,
    "buat_project": PlanBuilder.create_project,
    "ubah_project": PlanBuilder.update_project,
    "hapus_project": PlanBuilder.delete_project,
    "catat_hutang": PlanBuilder.record_debt,
    "bayar_hutang": PlanBuilder.repay_debt,
    "koreksi_hutang": PlanBuilder.correct_debt,
    "hapus_hutang": PlanBuilder.delete_debt,
    "buat_invoice": PlanBuilder.create_invoice,
    "buat_kuitansi": PlanBuilder.create_receipt,
    "ubah_draf_dokumen": PlanBuilder.update_draft,
    "terbitkan_dokumen": PlanBuilder.issue_document,
    "batalkan_dokumen": PlanBuilder.void_document,
}
ACTION_KINDS = tuple(_HANDLERS)
_DOCUMENT_KINDS = frozenset({
    "buat_project", "ubah_project", "hapus_project", "buat_invoice", "buat_kuitansi", "ubah_draf_dokumen",
    "terbitkan_dokumen", "batalkan_dokumen",
})
DESTRUCTIVE = frozenset({"hapus_transaksi", "hapus_project", "hapus_hutang", "batalkan_dokumen"})


def document_view(item: Mapping[str, Any]) -> dict[str, Any]:
    snapshot = item.get("immutable_snapshot") or {}
    total = (snapshot.get("totals") or {}).get("total")
    if total is None:
        source = item.get("allocations") if item["document_type"] == "receipt" else item.get("lines")
        key = "amount" if item["document_type"] == "receipt" else "line_total"
        total = sum(int(entry[key]) for entry in source or [])
        # Draft discounts and tax are applied exactly as the document service does.
        if item["document_type"] != "receipt" and item.get("lines"):
            total = calculate_document_totals(
                item["lines"], document_discount_amount=int(item.get("document_discount_amount") or 0),
                document_discount_percent=item.get("document_discount_percent") or "0",
                tax_percent=item.get("tax_percent") or "0",
            )["total"]
    kind = DOCUMENT_LABELS.get(item["document_type"], item["document_type"])
    if item.get("invoice_kind"):
        kind_detail = {"DP": "DP", "PROGRESS": "termin", "FINAL": "pelunasan"}.get(item["invoice_kind"])
    else:
        kind_detail = None
    return {
        "ref": short_ref("D", item["id"]), "jenis": kind, "tahap": kind_detail,
        "nomor": item.get("official_number") or "Draf",
        "status": {"draft": "draf", "issued": "terbit", "void": "batal", "superseded": "diganti"}.get(item["status"], item["status"]),
        "nilai": rupiah(int(total)), "tanggal": item.get("issue_date"), "jatuh_tempo": item.get("due_date"),
    }


# ---- execution ---------------------------------------------------------
# The services answer in English for logs; the admin reads the card in Indonesian.
_REASONS = (
    ("issuer", "Profil perusahaan untuk unit ini belum diatur, jadi belum bisa diproses."),
    ("payment profile", "Rekening pembayaran unit ini belum lengkap di profil perusahaan."),
    ("version", "Datanya baru saja berubah. Minta Agent membaca ulang lalu coba lagi."),
    ("changed", "Datanya baru saja berubah. Minta Agent membaca ulang lalu coba lagi."),
    ("not found", "Datanya sudah tidak ada."),
    ("already exists", "Data yang sama sudah ada."),
    ("already", "Sudah pernah diproses sebelumnya."),
    ("exceed", "Jumlahnya melebihi sisa yang tersedia."),
)


def _reason(exc: Exception) -> str:
    detail = " ".join(str(exc).split())[:300]
    lowered = detail.casefold()
    known = next((text for word, text in _REASONS if word in lowered), None)
    return known or f"Ditolak server: {detail}"


def _resolve(value: Any, results: Mapping[int, Mapping[str, Any]]) -> Any:
    if isinstance(value, Mapping) and set(value) == {"step", "field"}:
        return results[value["step"]][value["field"]]
    return value


def execute(command: Mapping[str, Any], services: Services, actor: Mapping[str, str],
            results: Mapping[int, Mapping[str, Any]]) -> dict[str, Any]:
    """Run one confirmed command. The idempotency key makes a repeat harmless."""
    for attempt in (1, 2):
        try:
            return _EXECUTORS[command["op"]](command, services, actor, results)
        except Exception as raised:
            exc = raised.__cause__ if type(raised).__name__ == "CanonicalWriteUnavailable" and raised.__cause__ else raised
            name = type(exc).__name__
            if isinstance(exc, ValueError) or name.endswith(("Conflict", "NotFound", "ReconciliationRequired")):
                LOGGER.warning("agent command refused op=%s error=%s", command["op"], name)
                raise ActionFailed(_reason(exc)) from raised
            LOGGER.warning("agent command failed op=%s attempt=%s error=%s", command["op"], attempt, name)
            if attempt == 2:
                raise ActionFailed(
                    "Layanan data tidak menjawab dengan jelas, jadi belum pasti tersimpan. Periksa datanya dulu.",
                    certain=False,
                ) from raised
    raise AssertionError("unreachable")


def _owner(actor: Mapping[str, str]) -> dict[str, str]:
    return {"email": actor["email"], "role": "owner"}


def _record(command, services, actor, results):
    payload = dict(command["payload"])
    if "project" in payload:
        payload["project"] = _resolve(payload["project"], results)
    stored = services.transactions.record(payload, actor=_owner(actor), message_id=payload["idempotency_key"])
    identity = stored["transaction_id"]
    return {"transaction_id": identity, "receipt_source": f"canonical:{identity}", "ref": short_ref("T", identity)}


def _correct(command, services, actor, _results):
    services.canonical_transactions.correct_transaction(command["id"], command["payload"], actor=dict(actor))
    return {}


def _reverse(command, services, actor, _results):
    services.canonical_transactions.reverse_transaction(command["id"], command["payload"], actor=dict(actor))
    return {}


def _create_project(command, services, actor, _results):
    stored = services.document_service.create_project(command["values"], idempotency_key=command["key"], actor=_owner(actor))
    identity = stored["project"]["id"]
    return {"project_id": identity, "ref": short_ref("P", identity)}


def _update_project(command, services, actor, _results):
    services.documents.update_project(command["id"], command["changes"], expected_version=command["expected_version"],
                                      idempotency_key=command["key"], actor=_owner(actor))
    return {"ref": short_ref("P", command["id"])}


def _delete_project(command, services, actor, _results):
    services.documents.delete_project(command["id"], confirmation="hapus", idempotency_key=command["key"], actor=_owner(actor))
    return {}


def _create_debt(command, services, actor, results):
    debt = {**command["command"], "actor": dict(actor)}
    debt["project_id"] = _resolve(debt["project_id"], results)

    def refuse():
        raise RuntimeError("legacy debt writer is not available to the agent")

    outcome = services.gateway.dispatch(debt, legacy_write=refuse)
    if outcome.get("status") != "committed":
        raise ValueError(f"hutang tidak diterima: {outcome.get('reason_code')}")
    identity = outcome["result"]["debt"]["id"]
    return {"ref": short_ref("H", identity)}


def _repay(command, services, actor, _results):
    stored = services.debts.repay_debt(command["id"], command["payload"], actor=dict(actor))
    return {"ref": short_ref("H", command["id"]), "sisa": rupiah(int(stored["debt"]["outstanding"]))}


def _correct_debt(command, services, actor, _results):
    stored = services.debts.correct_event(command["id"], command["event_id"], command["payload"], actor=dict(actor))
    return {"ref": short_ref("H", command["id"]), "sisa": rupiah(int(stored["debt"]["outstanding"]))}


def _reverse_debt(command, services, actor, _results):
    current = services.debts.get_debt(command["id"])
    done = {event.get("reverses_event_id") for event in current["events"]}
    for item in command["events"]:
        if item["event_id"] not in done:
            services.debts.reverse_event(command["id"], item["event_id"], item["payload"], actor=dict(actor))
    return {}


def _document_result(document: Mapping[str, Any]) -> dict[str, Any]:
    return {"document_id": document["id"], "version": int(document["lock_version"]), "ref": short_ref("D", document["id"]),
            **({"nomor": document["official_number"]} if document.get("official_number") else {})}


def _create_invoice(command, services, actor, _results):
    return _document_result(services.document_service.create_invoice(
        command["id"], kind=command["kind"], values=command["values"], idempotency_key=command["key"], actor=_owner(actor)))


def _create_receipt(command, services, actor, results):
    return _document_result(services.document_service.create_receipt(
        command["id"], invoice_id=_resolve(command["invoice_id"], results),
        allocations=[{"ledger_source_key": _resolve(command["source"], results), "amount": command["amount"]}],
        values=command["values"], idempotency_key=command["key"], actor=_owner(actor)))


def _update_draft(command, services, actor, _results):
    return _document_result(services.document_service.update_draft(
        command["id"], command["changes"], expected_version=command["expected_version"],
        idempotency_key=command["key"], actor=_owner(actor)))


def _issue(command, services, actor, results):
    return _document_result(services.document_service.issue_document(
        _resolve(command["id"], results), expected_version=_resolve(command["expected_version"], results),
        idempotency_key=command["key"], actor=_owner(actor)))


def _void(command, services, actor, _results):
    return _document_result(services.document_service.void_document(
        command["id"], reason=command["reason"], expected_version=command["expected_version"],
        idempotency_key=command["key"], actor=_owner(actor)))


_EXECUTORS = {
    "record": _record, "correct_transaction": _correct, "reverse_transaction": _reverse,
    "create_project": _create_project, "update_project": _update_project, "delete_project": _delete_project,
    "create_debt": _create_debt, "repay_debt": _repay, "correct_debt": _correct_debt, "reverse_debt": _reverse_debt,
    "create_invoice": _create_invoice, "create_receipt": _create_receipt, "update_draft": _update_draft,
    "issue_document": _issue, "void_document": _void,
}
