"""Pure queries over the dashboard snapshot, using the dashboard's own cash rules."""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, timedelta
from difflib import SequenceMatcher
from typing import Any

from config.wallets import (
    DOMPET_SHORT_NAMES,
    normalize_company_name,
    normalize_wallet_company_pair,
    resolve_dompet_from_text,
    resolve_dompet_name,
)

COMPANY_LABELS = {
    "HOLLA": "Holla",
    "HOJJA": "Hojja",
    "TEXTURIN-Surabaya": "Texturin Surabaya",
    "TEXTURIN-Bali": "Texturin Bali",
}
# Same investor share as dashboard/src/financeWorkspace.ts investorRate().
INVESTOR_COMPANIES = frozenset({"HOLLA", "TEXTURIN-Surabaya"})
STATUS_LABELS = {"active": "Aktif", "planned": "Aktif", "completed": "Selesai", "cancelled": "Dibatalkan"}
_WORD = re.compile(r"[a-z0-9]+")
# Everyday shorthand that would otherwise miss a literal search.
_SYNONYMS = {
    "sby": "surabaya", "bali": "bali", "jogja": "yogyakarta", "yogya": "yogyakarta", "bdg": "bandung",
    "jkt": "jakarta", "tx": "texturin", "proj": "project", "projek": "project", "proyek": "project",
}
_FILLER = frozenset({"project", "yang", "di", "dan", "untuk", "buat", "punya", "si", "itu"})


class DataError(ValueError):
    """The request cannot be answered as asked; the message tells the model why."""


@dataclass(frozen=True, slots=True)
class Row:
    ref: str
    transaction_id: str
    root_id: str
    version: int
    day: str
    income: int
    expense: int
    amount: int
    fee: int
    direction: str
    scope: str
    wallet: str
    company: str
    project: str
    project_id: str
    category: str
    description: str
    buyer: str
    recorded_by: str


def words(value: Any) -> list[str]:
    return [_SYNONYMS.get(word, word) for word in _WORD.findall(str(value or "").casefold())]


def short_ref(kind: str, identity: Any) -> str:
    return f"{kind}-{str(identity).replace('-', '')[:8]}"


def wallet_label(value: Any) -> str:
    return DOMPET_SHORT_NAMES.get(str(value or ""), str(value or ""))


def company_label(value: Any) -> str:
    return COMPANY_LABELS.get(str(value or ""), str(value or ""))


def resolve_wallet(value: Any) -> str:
    text = str(value or "").strip()
    found = resolve_dompet_name(text) if text.casefold() not in {"tx", "texturin", "dompet tx"} else None
    found = found or resolve_dompet_from_text(f"dompet {text}")
    if not found:
        raise DataError(f"Dompet '{text}' tidak dikenal. Pilihan: CV HB, TX SBY, TX BALI.")
    return found


def resolve_company(value: Any) -> str:
    text = str(value or "").strip()
    found = normalize_company_name(text)
    if not found:
        raise DataError(
            f"Unit '{text}' tidak jelas. Pilihan: Holla, Hojja, Texturin Surabaya, Texturin Bali."
        )
    return found


def parse_day(value: Any, field: str) -> str | None:
    if value in (None, ""):
        return None
    try:
        return date.fromisoformat(str(value).strip()[:10]).isoformat()
    except ValueError as exc:
        raise DataError(f"{field} harus tanggal YYYY-MM-DD yang benar, bukan '{value}'.") from exc


def _similar(left: str, right: str) -> float:
    if left == right:
        return 1.0
    if len(left) >= 3 and len(right) >= 3 and (left in right or right in left):
        return 0.9
    if len(left) < 4 or len(right) < 4:
        return 0.0
    return SequenceMatcher(None, left, right).ratio()


def match_score(query: str, text: str) -> float:
    """1.0 is a full match; every query word must resemble some word in ``text``."""
    wanted = [word for word in words(query) if word not in _FILLER] or words(query)
    present = words(text)
    if not wanted or not present:
        return 0.0
    if " ".join(wanted) == " ".join(present):
        return 1.0
    scores = [max(_similar(word, other) for other in present) for word in wanted]
    return 0.0 if min(scores) < 0.74 else 0.97 * sum(scores) / len(scores)


class Ledger:
    """One consistent snapshot, indexed for the agent's tools."""

    def __init__(self, snapshot: Mapping[str, Any]) -> None:
        self.data_through = snapshot["meta"].get("data_through")
        self.wallets = [
            {"dompet": wallet_label(row["name"]), "saldo": int(row["balance"])} for row in snapshot["wallets"]
        ]
        self.rows = [
            self._row(row)
            for row in snapshot["transactions"]
            if not row.get("internal_movement") and (row.get("scope") == "office" or row.get("project"))
        ]
        self.projects = [self._project(row) for row in snapshot["project_summaries"]]
        self.debts = [self._debt(row) for row in snapshot["debts"]]
        self._rows_by_project: dict[str, list[Row]] = {}
        for row in self.rows:
            self._rows_by_project.setdefault(row.project_id, []).append(row)

    @staticmethod
    def _row(row: Mapping[str, Any]) -> Row:
        incoming = row["transaction_type"] == "Pemasukan"
        amount, fee = int(row["amount"]), int(row.get("admin_fee") or 0)
        office = row.get("scope") == "office"
        root = str(row.get("canonical_transaction_root_id") or row["canonical_transaction_id"])
        pair = normalize_wallet_company_pair(str(row.get("wallet") or ""), str(row.get("company") or ""))
        return Row(
            ref=short_ref("T", root),
            transaction_id=str(row["canonical_transaction_id"]),
            root_id=root,
            version=int(row["transaction_version"]),
            day=str(row["transaction_date"]),
            income=amount if incoming else 0,
            expense=fee if incoming else amount + fee,
            amount=amount,
            fee=fee,
            direction="masuk" if incoming else "keluar",
            scope="kantor" if office else "project",
            wallet=str(row.get("wallet") or ""),
            company="" if office else (pair[1] if pair else str(row.get("company") or "")),
            project=str(row.get("project") or ""),
            project_id=str(row.get("project_id") or ""),
            category=str(row.get("category") or ""),
            description=str(row.get("notes") or ""),
            buyer=str(row.get("purchased_by") or ""),
            recorded_by=str(row.get("recorded_by") or ""),
        )

    @staticmethod
    def _project(row: Mapping[str, Any]) -> dict[str, Any]:
        pair = normalize_wallet_company_pair(str(row.get("wallet") or ""), str(row.get("company") or ""))
        return {
            "id": str(row["project_id"]),
            "ref": short_ref("P", row["project_id"]),
            "nama": row["name"],
            "status": row["lifecycle_status"],
            "wallet": pair[0] if pair else str(row.get("wallet") or ""),
            "company": pair[1] if pair else str(row.get("company") or ""),
            "mulai": row.get("started_on"),
            "selesai": row.get("completed_on"),
            "umur_hari": row.get("age_days"),
            "transaksi_terakhir": row.get("last_activity_on"),
        }

    @staticmethod
    def _debt(row: Mapping[str, Any]) -> dict[str, Any]:
        return {
            "id": row["debt_id"],
            "ref": short_ref("H", row["debt_id"]),
            "tanggal": row["date"],
            "jatuh_tempo": row.get("due_at"),
            "pokok": int(row["principal"]),
            "terbayar": int(row["repaid"]),
            "sisa": int(row["outstanding"]),
            "pemberi": row["lender"],
            "peminjam": row["borrower"],
            "status": "lunas" if row["status"] == "PAID" else "belum lunas",
            "keterangan": row["notes"],
            "project_id": row.get("project_id"),
            "version": int(row["version"]),
            "events": row["events"],
        }

    # ---- lookups -------------------------------------------------------
    def _by_ref(self, items: Iterable[Any], value: str, identity) -> Any | None:
        text = value.strip().casefold()
        found = [item for item in items if text in identity(item)]
        return found[0] if len(found) == 1 else None

    def find_projects(self, query: str) -> list[tuple[float, dict[str, Any]]]:
        scored = [
            (max(match_score(query, item["nama"]),
                 0.9 * match_score(query, f"{item['nama']} {company_label(item['company'])}")), item)
            for item in self.projects
        ]
        return sorted((pair for pair in scored if pair[0] > 0), key=lambda pair: -pair[0])

    def project(self, value: Any) -> dict[str, Any]:
        text = str(value or "").strip()
        if not text:
            raise DataError("Project belum disebut.")
        exact = self._by_ref(self.projects, text, lambda item: (item["ref"].casefold(), item["id"], item["nama"].casefold()))
        if exact:
            return exact
        found = self.find_projects(text)
        if not found:
            raise DataError(f"Tidak ada project yang mirip '{text}'. Pakai cari_project untuk melihat daftar.")
        best = [item for score, item in found if score >= found[0][0] - 0.08]
        if len(best) > 1:
            names = "; ".join(
                f"{item['nama']} ({item['ref']}, {company_label(item['company'])}, "
                f"{STATUS_LABELS.get(item['status'], item['status'])})"
                for item in best[:8]
            )
            raise DataError(f"'{text}' cocok dengan beberapa project: {names}. Pilih memakai ref P-.")
        return best[0]

    def transaction(self, value: Any) -> Row:
        text = str(value or "").strip()
        found = self._by_ref(self.rows, text, lambda row: (row.ref.casefold(), row.root_id, row.transaction_id))
        if found is None:
            raise DataError(f"Transaksi '{text}' tidak ditemukan. Cari dulu dengan cari_transaksi, lalu pakai ref T-.")
        return found

    def debt(self, value: Any) -> dict[str, Any]:
        text = str(value or "").strip()
        found = self._by_ref(self.debts, text, lambda item: (item["ref"].casefold(), item["id"]))
        if found is None:
            raise DataError(f"Hutang '{text}' tidak ditemukan. Lihat daftar_hutang, lalu pakai ref H-.")
        return found

    def project_rows(self, project_id: str) -> list[Row]:
        return self._rows_by_project.get(project_id, [])

    def project_totals(self, project: Mapping[str, Any]) -> dict[str, Any]:
        rows = self.project_rows(project["id"])
        income = sum(row.income for row in rows)
        expense = sum(row.expense for row in rows)
        result = {"pemasukan": income, "pengeluaran": expense, "selisih": income - expense, "jumlah_transaksi": len(rows)}
        if project["status"] == "completed":
            share = max(0, income) * 5 // 100 if project["company"] in INVESTOR_COMPANIES else 0
            result["bagian_investor"] = share
            result["laba_bersih"] = income - expense - share
        return result

    # ---- filtering and grouping ---------------------------------------
    def filter(self, args: Mapping[str, Any]) -> list[Row]:
        start, end = parse_day(args.get("dari"), "dari"), parse_day(args.get("sampai"), "sampai")
        if start and end and start > end:
            raise DataError("Tanggal 'dari' lebih akhir daripada 'sampai'.")
        project = self.project(args["project"]) if args.get("project") else None
        wallet = resolve_wallet(args["dompet"]) if args.get("dompet") else None
        company = resolve_company(args["unit"]) if args.get("unit") else None
        scope, direction = args.get("lingkup"), args.get("arah")
        if scope and scope not in {"project", "kantor"}:
            raise DataError("lingkup harus 'project' atau 'kantor'.")
        if direction and direction not in {"masuk", "keluar"}:
            raise DataError("arah harus 'masuk' atau 'keluar'.")
        category = str(args.get("kategori") or "").strip().casefold()
        buyer = str(args.get("pembeli") or "").strip()
        query = str(args.get("kata") or "").strip()
        low, high = args.get("min_jumlah"), args.get("maks_jumlah")

        def keep(row: Row) -> bool:
            return (
                (not start or row.day >= start)
                and (not end or row.day <= end)
                and (project is None or row.project_id == project["id"])
                and (wallet is None or row.wallet == wallet)
                and (company is None or row.company == company)
                and (not scope or row.scope == scope)
                and (not direction or row.direction == direction)
                and (not category or category in row.category.casefold())
                and (not buyer or match_score(buyer, row.buyer) > 0)
                and (low is None or row.amount >= int(low))
                and (high is None or row.amount <= int(high))
                and (not query or match_score(
                    query, f"{row.description} {row.category} {row.project} {row.buyer}") > 0)
            )

        return [row for row in self.rows if keep(row)]


GROUPS = {
    "hari": ("Tanggal", lambda row: row.day),
    "minggu": ("Minggu mulai", lambda row: _week(row.day)),
    "bulan": ("Bulan", lambda row: row.day[:7]),
    "tahun": ("Tahun", lambda row: row.day[:4]),
    "project": ("Project", lambda row: row.project or "Operasional Kantor"),
    "unit": ("Unit", lambda row: company_label(row.company) or "Operasional Kantor"),
    "dompet": ("Dompet", lambda row: wallet_label(row.wallet)),
    "kategori": ("Kategori", lambda row: row.category or "Tanpa kategori"),
    "lingkup": ("Lingkup", lambda row: "Operasional Kantor" if row.scope == "kantor" else "Project"),
    "pembeli": ("Pembeli", lambda row: row.buyer or "Tidak dicatat"),
    "pencatat": ("Dicatat oleh", lambda row: row.recorded_by or "Tidak dicatat"),
}
_TIME_GROUPS = frozenset({"hari", "minggu", "bulan", "tahun"})


def _week(day: str) -> str:
    value = date.fromisoformat(day)
    return (value - timedelta(days=value.weekday())).isoformat()


def totals(rows: Iterable[Row]) -> dict[str, int]:
    materialized = list(rows)
    income = sum(row.income for row in materialized)
    expense = sum(row.expense for row in materialized)
    return {"pemasukan": income, "pengeluaran": expense, "selisih": income - expense, "jumlah_transaksi": len(materialized)}


def group(rows: Iterable[Row], keys: list[str]) -> list[tuple[tuple[str, ...], dict[str, int]]]:
    buckets: dict[tuple[str, ...], list[Row]] = {}
    for row in rows:
        buckets.setdefault(tuple(GROUPS[key][1](row) for key in keys), []).append(row)
    result = [(key, totals(items)) for key, items in buckets.items()]
    if keys[0] in _TIME_GROUPS:
        return sorted(result, key=lambda item: item[0])
    return sorted(result, key=lambda item: (-(item[1]["pemasukan"] + item[1]["pengeluaran"]), item[0]))
