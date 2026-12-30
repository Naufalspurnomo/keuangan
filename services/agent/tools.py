"""Tools the model can call. Everything here reads; saves go through a plan."""

from __future__ import annotations

import ast
import json
import operator
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from decimal import Decimal, DivisionByZero, InvalidOperation, localcontext
from typing import Any

from services.agent.actions import ACTION_KINDS, PlanBuilder, Services, document_view, today
from services.agent.data import (
    GROUPS,
    STATUS_LABELS,
    DataError,
    Ledger,
    Row,
    company_label,
    group,
    parse_day,
    resolve_company,
    resolve_wallet,
    totals,
    wallet_label,
)

ROWS_FOR_MODEL = 40
MAX_FILE_ROWS = 5000
MAX_SECTIONS = 20
MAX_FILES = 6

_TEXT = {"type": "string"}
_INT = {"type": "integer"}


def _enum(*values: str, description: str = "") -> dict[str, Any]:
    return {"type": "string", "enum": list(values), **({"description": description} if description else {})}


def _text(description: str) -> dict[str, Any]:
    return {"type": "string", "description": description}


def _object(properties: dict[str, Any], required: list[str] | None = None) -> dict[str, Any]:
    return {"type": "object", "properties": properties, "required": required or []}


_FILTERS = {
    "kata": _text("Kata di keterangan, kategori, project, atau pembeli. Salah ketik kecil tetap ketemu."),
    "project": _text("Nama atau ref P- project."),
    "lingkup": _enum("project", "kantor", description="kantor = Operasional Kantor."),
    "arah": _enum("masuk", "keluar"),
    "kategori": _TEXT,
    "dompet": _text("CV HB, TX SBY, atau TX BALI."),
    "unit": _text("Holla, Hojja, Texturin Surabaya, atau Texturin Bali."),
    "pembeli": _TEXT,
    "dari": _text("Tanggal awal YYYY-MM-DD, termasuk."),
    "sampai": _text("Tanggal akhir YYYY-MM-DD, termasuk."),
    "min_jumlah": _INT,
    "maks_jumlah": _INT,
}

_ACTION = _object({
    "jenis": _enum(*ACTION_KINDS),
    "project": _text("Nama/ref P-, atau 'langkah:N' untuk project yang dibuat di langkah N rencana ini."),
    "transaksi": _text("Ref T-, atau 'langkah:N' untuk pemasukan yang dicatat di langkah N (kuitansi)."),
    "hutang": _text("Ref H-."),
    "dokumen": _text("Ref D- (isi juga project), atau 'langkah:N'."),
    "invoice": _text("Ref D- invoice terbit yang dibayar (kuitansi)."),
    "arah": _enum("masuk", "keluar"),
    "lingkup": _enum("project", "kantor"),
    "jumlah": {"type": "integer", "description": "Rupiah penuh. 500rb = 500000, 1,2jt = 1200000."},
    "biaya_admin": _INT,
    "tanggal": _text("YYYY-MM-DD. Kosong = hari ini."),
    "keterangan": _text("Singkat dan jelas, dari kata-kata admin."),
    "kategori": _TEXT,
    "pembeli": _text("Yang membeli; hanya untuk kategori Bahan."),
    "dompet": _text("Wajib untuk biaya kantor."),
    "nama": _text("Nama project."),
    "klien": _TEXT, "klien_perusahaan": _TEXT, "klien_alamat": _TEXT, "klien_kontak": _TEXT,
    "unit": _text("Unit usaha project."),
    "referral": _TEXT, "catatan": _TEXT,
    "status": _enum("aktif", "selesai", "dibatalkan"),
    "tanggal_mulai": _TEXT, "tanggal_selesai": _TEXT,
    "dari_dompet": _text("Dompet pemberi pinjaman."),
    "ke_dompet": _text("Dompet peminjam."),
    "jatuh_tempo": _text("YYYY-MM-DD."),
    "bagian": _enum("pokok", "pembayaran", description="Bagian hutang yang dikoreksi, atau 'pembayaran' pada hapus_hutang untuk membatalkan pembayaran terakhir saja."),
    "jenis_invoice": _enum("DP", "TERMIN", "PELUNASAN"),
    "baris": {"type": "array", "description": "Baris invoice.", "items": _object(
        {"keterangan": _TEXT, "jumlah": {"type": "number"}, "satuan": _TEXT, "harga": _INT}, ["keterangan", "harga"])},
    "alasan": _TEXT,
}, ["jenis"])

SCHEMAS: list[dict[str, Any]] = [
    {"name": "ringkasan_keuangan", "description": "Total arus kas sesuai tanggal, cakupan bulan, saldo dompet dan status project saat ini (bukan historis), biaya kantor, hutang terbuka. Untuk evaluasi tahunan wajib isi dari dan sampai.",
     "parameters": _object({key: _FILTERS[key] for key in ("dari", "sampai")})},
    {"name": "cari_project", "description": "Daftar project beserta pemasukan, pengeluaran, dan selisih kas. Isi dari/sampai untuk project yang bertransaksi dalam periode itu dan ranking arus kas periode tersebut. Tanpa tanggal: seumur project. Status selalu status saat ini, bukan status historis.",
     "parameters": _object({"kata": _TEXT, "status": _enum("aktif", "selesai", "dibatalkan"), "unit": _FILTERS["unit"],
                            "dari": _FILTERS["dari"], "sampai": _FILTERS["sampai"],
                            "urut": _enum("nama", "selisih", "pemasukan", "pengeluaran", "terbaru", "terlama")})},
    {"name": "detail_project", "description": "Kabar lengkap satu project: status saat ini, umur, uang masuk/keluar sepanjang project, biaya per kategori, pembayaran kontrak, dokumen, transaksi terakhir. Untuk periode tertentu gunakan cari_project atau analisis_transaksi dengan tanggal.",
     "parameters": _object({"project": _FILTERS["project"]}, ["project"])},
    {"name": "cari_transaksi", "description": "Transaksi yang cocok beserta total semuanya. Hasilnya juga jadi dataset untuk file.",
     "parameters": _object({**_FILTERS, "urut": _enum("terbaru", "terlama", "terbesar", "terkecil")})},
    {"name": "analisis_transaksi", "description": "Kelompokkan transaksi menurut satu atau dua hal, opsional dibandingkan dengan periode lain. Hasilnya juga jadi dataset untuk file.",
     "parameters": _object({"kelompok": {"type": "array", "items": _enum(*GROUPS), "description": "Satu atau dua pengelompokan."},
                            **_FILTERS, "banding_dari": _TEXT, "banding_sampai": _TEXT}, ["kelompok"])},
    {"name": "daftar_hutang", "description": "Hutang antar dompet beserta sisa dan jatuh tempo.",
     "parameters": _object({"status": _enum("belum lunas", "lunas"), "dompet": _FILTERS["dompet"]})},
    {"name": "dokumen_project", "description": "Quotation, invoice, dan kuitansi satu project, plus pemasukan yang belum dibuatkan kuitansi.",
     "parameters": _object({"project": _FILTERS["project"]}, ["project"])},
    {"name": "hitung", "description": "Kalkulator pasti untuk + - * / ( ) dan %. Pakai untuk setiap hitungan sendiri.",
     "parameters": _object({"ekspresi": _text("Contoh: (12500000-3400000)*5/100")}, ["ekspresi"])},
    {"name": "buat_file", "description": "Buat file PDF, Excel, atau CSV yang bisa diunduh admin. Tabel diambil dari dataset hasil alat lain, jadi cari datanya dulu.",
     "parameters": _object({
         "format": _enum("pdf", "xlsx", "csv"),
         "judul": _TEXT,
         "subjudul": _text("Periode atau cakupan."),
         "bagian": {"type": "array", "items": _object({
             "jenis": _enum("teks", "tabel"),
             "judul": _TEXT,
             "isi": _text("Isi paragraf untuk jenis teks."),
             "dataset": _text("ID dataset (D1, D2, …) untuk jenis tabel."),
             "kolom": {"type": "array", "items": _TEXT, "description": "Opsional: pilih dan urutkan kolom dataset."},
         }, ["jenis"])},
     }, ["format", "judul", "bagian"])},
    {"name": "ingat", "description": "Simpan kebiasaan atau istilah kantor yang berguna di percakapan berikutnya, saat admin menyebutkannya. Jangan simpan angka keuangan.",
     "parameters": _object({"isi": _TEXT}, ["isi"])},
    {"name": "lupakan", "description": "Hapus satu ingatan.", "parameters": _object({"id": _text("ID ingatan.")}, ["id"])},
    {"name": "ajukan_rencana", "description": "Satu-satunya cara menyimpan, mengubah, atau menghapus data. Admin melihat kartu berisi semua langkah lalu menekan Konfirmasi. Gabungkan semua langkah satu permintaan dalam satu rencana.",
     "parameters": _object({"judul": _text("Judul pendek."), "aksi": {"type": "array", "items": _ACTION}}, ["judul", "aksi"])},
]
TOOL_LABELS = {
    "ringkasan_keuangan": "Membaca ringkasan keuangan", "cari_project": "Mencari project",
    "detail_project": "Membuka project", "cari_transaksi": "Mencari transaksi",
    "analisis_transaksi": "Menganalisis transaksi", "daftar_hutang": "Membaca hutang",
    "dokumen_project": "Membuka dokumen project", "hitung": "Menghitung", "buat_file": "Membuat file",
    "ingat": "Menyimpan ingatan", "lupakan": "Menghapus ingatan", "ajukan_rencana": "Menyusun rencana",
}



@dataclass
class Toolbox:
    """Tool state for one step. ``datasets`` keeps queries, not rows."""

    load_ledger: Callable[[], Ledger]
    services: Services
    store: Any
    run_id: str
    plan_key: str
    datasets: dict[str, dict[str, Any]]
    files: list[dict[str, Any]]
    plan: dict[str, Any] | None = None
    _ledger: Ledger | None = field(default=None, repr=False)

    @property
    def ledger(self) -> Ledger:
        if self._ledger is None:
            self._ledger = self.load_ledger()
        return self._ledger

    def call(self, name: str, raw_arguments: str) -> tuple[str, str, bool]:
        """Return (output for the model, short note for the admin, succeeded)."""
        try:
            arguments = json.loads(raw_arguments or "{}")
        except ValueError:
            return "GAGAL: argumen bukan JSON yang benar. Ulangi pemanggilan.", "Mengulang", False
        if not isinstance(arguments, dict):
            return "GAGAL: argumen harus objek JSON.", "Mengulang", False
        arguments = {key: value for key, value in arguments.items() if value not in (None, "", [])}
        handler = getattr(self, f"_{name}", None) if name in TOOL_LABELS else None
        if handler is None:
            return f"GAGAL: alat '{name}' tidak ada.", "Alat tidak ada", False
        try:
            result, note = handler(arguments)
        except DataError as exc:
            return f"GAGAL: {exc}", str(exc)[:160], False
        except (TypeError, ValueError, KeyError, AttributeError) as exc:
            # A malformed argument is the model's to fix, not a server fault.
            return f"GAGAL: argumen tidak cocok ({type(exc).__name__}). Periksa skema alat.", "Argumen tidak cocok", False
        return json.dumps(result, ensure_ascii=False, separators=(",", ":"), default=str), note, True

    def _dataset(self, tool: str, arguments: Mapping[str, Any]) -> str:
        spec = {"tool": tool, "args": dict(arguments)}
        for key, value in self.datasets.items():
            if value == spec:
                return key
        key = f"D{len(self.datasets) + 1}"
        self.datasets[key] = spec
        return key

    # ---- reads ---------------------------------------------------------
    def _coverage(self, rows: list[Row], args: Mapping[str, Any]) -> dict[str, Any]:
        """Report observed coverage, never infer full books from zero rows."""
        start = parse_day(args.get("dari"), "dari")
        end = parse_day(args.get("sampai"), "sampai")
        counts: dict[str, int] = {}
        for row in rows:
            month = row.day[:7]
            counts[month] = counts.get(month, 0) + 1
        coverage: dict[str, Any] = {
            "data_sampai": self.ledger.data_through,
            "transaksi_pertama": min((row.day for row in rows), default=None),
            "transaksi_terakhir": max((row.day for row in rows), default=None),
            "jumlah_transaksi": len(rows),
            "bulan_bertransaksi": sorted(counts),
            "kelengkapan_buku": "Tidak dapat dipastikan hanya dari transaksi yang tercatat.",
        }
        if start and end:
            first = int(start[:4]) * 12 + int(start[5:7]) - 1
            last = int(end[:4]) * 12 + int(end[5:7]) - 1
            if 0 <= last - first < 120:
                coverage["jumlah_transaksi_per_bulan"] = [
                    {"bulan": f"{month // 12:04d}-{month % 12 + 1:02d}", "jumlah": counts.get(f"{month // 12:04d}-{month % 12 + 1:02d}", 0)}
                    for month in range(first, last + 1)
                ]
        return coverage

    def _period_project_totals(self, args: Mapping[str, Any]) -> dict[str, dict[str, int]] | None:
        if not (args.get("dari") or args.get("sampai")):
            return None
        grouped: dict[str, list[Row]] = {}
        for row in self.ledger.filter({key: args[key] for key in ("dari", "sampai", "unit") if args.get(key)}):
            if row.project_id and row.scope == "project":
                grouped.setdefault(row.project_id, []).append(row)
        return {key: totals(rows) for key, rows in grouped.items()}

    def _ringkasan_keuangan(self, args):
        ledger = self.ledger
        rows = ledger.filter(args)
        months = group(rows, ["bulan"])[-12:]
        open_debts = [item for item in ledger.debts if item["sisa"] > 0]
        statuses: dict[str, int] = {}
        for item in ledger.projects:
            label = STATUS_LABELS.get(item["status"], item["status"])
            statuses[label] = statuses.get(label, 0) + 1
        result = {
            "periode": {"dari": args.get("dari") or "awal", "sampai": args.get("sampai") or "sekarang"},
            "saldo_dompet_sekarang": ledger.wallets,
            "total_saldo": sum(item["saldo"] for item in ledger.wallets),
            "total_periode": totals(rows),
            "cakupan": self._coverage(rows, args),
            "makna_selisih": "Pemasukan dikurangi pengeluaran kas, bukan otomatis laba bersih.",
            "biaya_kantor": totals(row for row in rows if row.scope == "kantor")["pengeluaran"],
            "per_bulan": [{"bulan": key[0], **value} for key, value in months],
            "cakupan_per_bulan": "Maksimal 12 bulan bertransaksi terakhir; lihat cakupan untuk bulan tanpa transaksi.",
            "hutang_terbuka": {"jumlah": len(open_debts), "sisa": sum(item["sisa"] for item in open_debts)},
            "project": statuses,
            "cakupan_project": "Status seluruh project saat ini, bukan jumlah project atau status historis dalam periode.",
            "jumlah_project_bertransaksi_periode": len({row.project_id for row in rows if row.project_id and row.scope == "project"}),
            "dataset": self._dataset("ringkasan_keuangan", args),
        }
        return result, f"{len(rows)} transaksi, {len(ledger.wallets)} dompet"

    def _select_projects(self, args, period_totals=None) -> list[dict[str, Any]]:
        found = (
            [item for _score, item in self.ledger.find_projects(args["kata"])] if args.get("kata") else list(self.ledger.projects)
        )
        if args.get("status"):
            found = [item for item in found if STATUS_LABELS.get(item["status"], "").casefold() == args["status"]]
        if args.get("unit"):
            company = resolve_company(args["unit"])
            found = [item for item in found if item["company"] == company]
        if period_totals is not None:
            found = [item for item in found if item["id"] in period_totals]
        order = args.get("urut")
        if order in {"selisih", "pemasukan", "pengeluaran"}:
            found.sort(key=lambda item: -(period_totals[item["id"]] if period_totals is not None else self.ledger.project_totals(item))[order])
        elif order in {"terbaru", "terlama"}:
            found.sort(key=lambda item: item["mulai"] or "", reverse=order == "terbaru")
        elif not args.get("kata"):
            found.sort(key=lambda item: item["nama"].casefold())
        return found

    def _project_line(self, item, period_totals=None) -> dict[str, Any]:
        amounts = period_totals[item["id"]] if period_totals is not None else self.ledger.project_totals(item)
        return {"ref": item["ref"], "nama": item["nama"], "status": STATUS_LABELS.get(item["status"], item["status"]),
                "unit": company_label(item["company"]), "mulai": item["mulai"], **amounts}

    def _cari_project(self, args):
        period_totals = self._period_project_totals(args)
        found = self._select_projects(args, period_totals)
        result = {"jumlah": len(found), "project": [self._project_line(item, period_totals) for item in found[:ROWS_FOR_MODEL]],
                  "cakupan": "project bertransaksi dalam periode" if period_totals is not None else "seluruh umur project",
                  "periode": {"dari": args.get("dari"), "sampai": args.get("sampai")},
                  "status_scope": "status saat ini; bukan status historis pada akhir periode",
                  "data_sampai": self.ledger.data_through,
                  "dataset": self._dataset("cari_project", args)}
        if len(found) > ROWS_FOR_MODEL:
            result["catatan"] = "Daftar project dipotong; jumlah dan dataset mencakup semuanya."
        return result, f"{len(found)} project"

    def _detail_project(self, args):
        item = self.ledger.project(args.get("project"))
        rows = self.ledger.project_rows(item["id"])
        result = {
            **self._project_line(item), "cakupan": "seluruh umur project; status dan kontrak saat ini",
            "data_sampai": self.ledger.data_through, "dompet": wallet_label(item["wallet"]), "selesai": item["selesai"],
            "umur_hari": item["umur_hari"], "transaksi_terakhir_pada": item["transaksi_terakhir"],
            "pengeluaran_per_kategori": [{"kategori": key[0], "jumlah": value["pengeluaran"]}
                                         for key, value in group((row for row in rows if row.expense), ["kategori"])],
            "transaksi_terakhir": [self._transaction_line(row) for row in rows[:8]],
        }
        record = self.services.documents.get_project(item["id"])
        result["klien"] = {key: record[source] for key, source in (
            ("nama", "client_name"), ("perusahaan", "client_company"), ("kontak", "client_contact")) if record.get(source)}
        if record.get("contract_notes"):
            result["catatan"] = str(record["contract_notes"])[:600]
        result["pembayaran_kontrak"] = self._payment(item["id"])
        return result, item["nama"]

    def _payment(self, project_id: str) -> dict[str, Any] | str:
        try:
            summary = self.services.documents.get_project_payment_summary(project_id)
        except Exception:
            # Missing or inconsistent documents must not hide the project's cash.
            return "belum bisa dihitung; dokumen dan pemasukan perlu dicocokkan di halaman Project"
        if summary["contract_total"] is None:
            return "belum ada quotation"
        return {"nilai_kontrak": summary["contract_total"], "sudah_ditagih": summary["invoiced_total"],
                "belum_ditagih": summary["unbilled_total"], "sudah_dibayar": summary["paid_total"],
                "sisa_kontrak": summary["contract_outstanding"]}

    @staticmethod
    def _transaction_line(row: Row) -> dict[str, Any]:
        line = {"ref": row.ref, "tanggal": row.day, "arah": row.direction, "jumlah": row.amount,
                "untuk": row.project or "Operasional Kantor", "kategori": row.category, "keterangan": row.description,
                "dompet": wallet_label(row.wallet)}
        if row.fee:
            line["biaya_admin"] = row.fee
        if row.buyer:
            line["pembeli"] = row.buyer
        return line

    def _select_rows(self, args) -> list[Row]:
        rows = self.ledger.filter(args)
        order = args.get("urut") or "terbaru"
        if order in {"terbesar", "terkecil"}:
            return sorted(rows, key=lambda row: row.amount, reverse=order == "terbesar")
        return sorted(rows, key=lambda row: row.day, reverse=order == "terbaru")

    def _cari_transaksi(self, args):
        rows = self._select_rows(args)
        result = {"total_semua_yang_cocok": totals(rows), "transaksi": [self._transaction_line(row) for row in rows[:ROWS_FOR_MODEL]],
                  "dataset": self._dataset("cari_transaksi", args)}
        if len(rows) > ROWS_FOR_MODEL:
            result["catatan"] = f"Hanya {ROWS_FOR_MODEL} dari {len(rows)} baris ditampilkan; total dan dataset mencakup semuanya."
        return result, f"{len(rows)} transaksi"

    def _groups(self, args):
        keys = args.get("kelompok")
        keys = [keys] if isinstance(keys, str) else list(keys or [])
        if not 1 <= len(keys) <= 2 or any(key not in GROUPS for key in keys):
            raise DataError(f"kelompok harus satu atau dua dari: {', '.join(GROUPS)}.")
        current = group(self.ledger.filter(args), keys)
        previous = None
        if args.get("banding_dari") or args.get("banding_sampai"):
            if not (args.get("banding_dari") and args.get("banding_sampai")):
                raise DataError("Isi banding_dari dan banding_sampai dua-duanya.")
            previous = dict(group(self.ledger.filter({**args, "dari": args["banding_dari"], "sampai": args["banding_sampai"]}), keys))
            present = {key for key, _value in current}
            current += [(key, totals(())) for key in previous if key not in present]
        return keys, current, previous

    def _analisis_transaksi(self, args):
        keys, current, previous = self._groups(args)
        lines = []
        for key, value in current[:60]:
            line = {**dict(zip(keys, key)), **value}
            if previous is not None:
                old = previous.get(key) or totals(())
                line["pembanding"] = {name: old[name] for name in ("pemasukan", "pengeluaran", "selisih")}
                line["perubahan"] = {name: value[name] - old[name] for name in ("pemasukan", "pengeluaran", "selisih")}
            lines.append(line)
        result = {"total": totals(self.ledger.filter(args)), "kelompok": lines, "dataset": self._dataset("analisis_transaksi", args)}
        if previous is not None:
            result["total_pembanding"] = totals(self.ledger.filter(
                {**args, "dari": args["banding_dari"], "sampai": args["banding_sampai"]}))
        if len(current) > 60:
            result["catatan"] = f"Hanya 60 dari {len(current)} kelompok ditampilkan; dataset mencakup semuanya."
        return result, f"{len(current)} kelompok per {' dan '.join(keys)}"

    def _select_debts(self, args):
        wallet = resolve_wallet(args["dompet"]) if args.get("dompet") else None
        return [
            item for item in self.ledger.debts
            if (not args.get("status") or item["status"] == args["status"])
            and (wallet is None or wallet in {item["pemberi"], item["peminjam"]})
        ]

    def _debt_line(self, item) -> dict[str, Any]:
        project = next((row["nama"] for row in self.ledger.projects if row["id"] == item["project_id"]), None)
        line = {key: item[key] for key in ("ref", "tanggal", "jatuh_tempo", "pokok", "terbayar", "sisa", "status", "keterangan")}
        line.update(pemberi=wallet_label(item["pemberi"]), peminjam=wallet_label(item["peminjam"]))
        if project:
            line["project"] = project
        if item["jatuh_tempo"] and item["sisa"] > 0 and item["jatuh_tempo"] < today().isoformat():
            line["terlambat"] = True
        return line

    def _daftar_hutang(self, args):
        found = self._select_debts(args)
        return {"jumlah": len(found), "total_sisa": sum(item["sisa"] for item in found),
                "hutang": [self._debt_line(item) for item in found[:ROWS_FOR_MODEL]],
                "dataset": self._dataset("daftar_hutang", args)}, f"{len(found)} hutang"

    def _dokumen_project(self, args):
        item = self.ledger.project(args.get("project"))
        documents = [document_view(entry) for entry in self.services.documents.list_documents(item["id"])
                     if entry["document_type"] != "sales_order"]
        quotations = [
            {"versi": entry.get("version"), "status": entry.get("status"), "nilai": entry.get("amount")}
            for entry in self.services.documents.list_project_quotations(item["id"])
        ]
        candidates = [
            {"transaksi": f"T-{entry['source_key'].split(':')[-1].replace('-', '')[:8]}", "tanggal": entry["transaction_date"],
             "keterangan": entry["description"], "bisa_dikuitansikan": entry["available_amount"]}
            for entry in self.services.documents.list_receipt_candidates(item["id"])[:20]
            if entry["source_key"].startswith("canonical:")
        ]
        return {"project": item["nama"], "ref": item["ref"], "dokumen": documents, "penawaran": quotations,
                "pembayaran_kontrak": self._payment(item["id"]), "pemasukan_belum_berkuitansi": candidates,
                }, f"{len(documents)} dokumen di {item['nama']}"

    def _hitung(self, args):
        expression = str(args.get("ekspresi") or "")
        value = calculate(expression)
        return {"hasil": int(value) if value == value.to_integral_value() else str(value)}, expression[:80]

    # ---- memory --------------------------------------------------------
    def _ingat(self, args):
        content = " ".join(str(args.get("isi") or "").split())
        if not 3 <= len(content) <= 400:
            raise DataError("isi ingatan harus 3 sampai 400 karakter.")
        if any(content.casefold() == item["content"].casefold() for item in self.store.memories()):
            return {"tersimpan": True}, content
        try:
            self.store.remember(content)
        except RuntimeError as exc:
            raise DataError("Ingatan sudah penuh (100). Hapus yang tidak terpakai dulu.") from exc
        return {"tersimpan": True}, content

    def _lupakan(self, args):
        wanted = str(args.get("id") or "")
        found = [item for item in self.store.memories() if wanted and item["id"].startswith(wanted)]
        if len(found) != 1:
            raise DataError("Ingatan itu tidak ditemukan.")
        self.store.forget(found[0]["id"])
        return {"terhapus": True}, found[0]["content"]

    # ---- plan ----------------------------------------------------------
    def _ajukan_rencana(self, args):
        if self.plan is not None:
            raise DataError("Hanya satu rencana per balasan. Gabungkan langkahnya.")
        self.plan = PlanBuilder(self.ledger, self.services, self.plan_key).build(args)
        return {"menunggu_konfirmasi": True}, self.plan["judul"]

    # ---- files ---------------------------------------------------------
    def table(self, dataset: str) -> dict[str, Any]:
        spec = self.datasets.get(str(dataset or "").upper())
        if spec is None:
            raise DataError(f"Dataset '{dataset}' tidak ada. Yang ada: {', '.join(self.datasets) or 'belum ada; cari datanya dulu'}.")
        columns, rows, footer = getattr(self, f"_table_{spec['tool']}")(spec["args"])
        if len(rows) > MAX_FILE_ROWS:
            raise DataError(f"Terlalu banyak baris ({len(rows)}). Persempit periodenya, maksimal {MAX_FILE_ROWS}.")
        return {"columns": [{"label": label, "type": kind} for label, kind in columns], "rows": rows, "totals": footer}

    @staticmethod
    def _money_totals(value: Mapping[str, int]) -> list[list[Any]]:
        return [["Pemasukan", value["pemasukan"]], ["Pengeluaran", value["pengeluaran"]], ["Selisih", value["selisih"]]]

    def _table_cari_transaksi(self, args):
        rows = self._select_rows(args)
        columns = [("Tanggal", "date"), ("Untuk", "text"), ("Kategori", "text"), ("Keterangan", "text"),
                   ("Dompet", "text"), ("Pemasukan", "money"), ("Pengeluaran", "money")]
        return columns, [[row.day, row.project or "Operasional Kantor", row.category, row.description,
                          wallet_label(row.wallet), row.income, row.expense] for row in rows], self._money_totals(totals(rows))

    def _table_analisis_transaksi(self, args):
        keys, current, previous = self._groups(args)
        columns = [*((GROUPS[key][0], "text") for key in keys), ("Transaksi", "number"), ("Pemasukan", "money"),
                   ("Pengeluaran", "money"), ("Selisih", "money")]
        if previous is not None:
            columns += [("Selisih pembanding", "money"), ("Perubahan", "money")]
        rows = []
        for key, value in current:
            line = [*key, value["jumlah_transaksi"], value["pemasukan"], value["pengeluaran"], value["selisih"]]
            if previous is not None:
                old = (previous.get(key) or totals(()))["selisih"]
                line += [old, value["selisih"] - old]
            rows.append(line)
        return columns, rows, self._money_totals(totals(self.ledger.filter(args)))

    def _table_cari_project(self, args):
        period_totals = self._period_project_totals(args)
        lines = [self._project_line(item, period_totals) for item in self._select_projects(args, period_totals)]
        columns = [("Project", "text"), ("Unit", "text"), ("Status saat ini", "text"), ("Mulai", "date"), ("Transaksi", "number"),
                   ("Pemasukan", "money"), ("Pengeluaran", "money"), ("Selisih", "money")]
        rows = [[line["nama"], line["unit"], line["status"], line["mulai"] or "", line["jumlah_transaksi"],
                 line["pemasukan"], line["pengeluaran"], line["selisih"]] for line in lines]
        return columns, rows, [["Pemasukan", sum(row[5] for row in rows)], ["Pengeluaran", sum(row[6] for row in rows)],
                               ["Selisih", sum(row[7] for row in rows)]]

    def _table_daftar_hutang(self, args):
        lines = [self._debt_line(item) for item in self._select_debts(args)]
        columns = [("Tanggal", "date"), ("Jatuh tempo", "date"), ("Pemberi", "text"), ("Peminjam", "text"),
                   ("Keterangan", "text"), ("Pokok", "money"), ("Terbayar", "money"), ("Sisa", "money")]
        rows = [[line["tanggal"], line["jatuh_tempo"] or "", line["pemberi"], line["peminjam"], line["keterangan"],
                 line["pokok"], line["terbayar"], line["sisa"]] for line in lines]
        return columns, rows, [["Total sisa", sum(row[7] for row in rows)]]

    def _table_ringkasan_keuangan(self, args):
        if args.get("dari") or args.get("sampai"):
            selected = self.ledger.filter(args)
            rows = [[key[0], value["pemasukan"], value["pengeluaran"], value["selisih"], value["jumlah_transaksi"]]
                    for key, value in group(selected, ["bulan"])]
            return [("Bulan", "text"), ("Pemasukan", "money"), ("Pengeluaran", "money"),
                    ("Selisih kas", "money"), ("Transaksi", "number")], rows, self._money_totals(totals(selected))
        rows = [[item["dompet"], item["saldo"]] for item in self.ledger.wallets]
        return [("Dompet", "text"), ("Saldo sekarang", "money")], rows, [["Total saldo", sum(row[1] for row in rows)]]

    def _buat_file(self, args):
        if len(self.files) >= MAX_FILES:
            raise DataError(f"Maksimal {MAX_FILES} file per permintaan.")
        kind = args.get("format")
        if kind not in {"pdf", "xlsx", "csv"}:
            raise DataError("format harus pdf, xlsx, atau csv.")
        title = " ".join(str(args.get("judul") or "").split())[:120]
        if not title:
            raise DataError("judul file belum diisi.")
        sections, count = [], 0
        for item in list(args.get("bagian") or [])[:MAX_SECTIONS]:
            heading = " ".join(str(item.get("judul") or "").split())[:120]
            if item.get("jenis") == "tabel":
                table = self.table(item.get("dataset"))
                wanted = [str(value).casefold() for value in item.get("kolom") or []]
                if wanted:
                    labels = [column["label"].casefold() for column in table["columns"]]
                    if "status saat ini" in labels:
                        wanted = ["status saat ini" if value == "status" else value for value in wanted]
                    unknown = [value for value in wanted if value not in labels]
                    if unknown:
                        raise DataError(f"Kolom {', '.join(unknown)} tidak ada. Pilihan: {', '.join(column['label'] for column in table['columns'])}.")
                    picks = [labels.index(value) for value in wanted]
                    table["columns"] = [table["columns"][index] for index in picks]
                    table["rows"] = [[row[index] for index in picks] for row in table["rows"]]
                spec = self.datasets[str(item["dataset"]).upper()]
                scope = spec["args"]
                if spec["tool"] in {"cari_project", "ringkasan_keuangan", "cari_transaksi", "analisis_transaksi"}:
                    if scope.get("dari") or scope.get("sampai"):
                        period = f"Periode transaksi: {scope.get('dari') or 'awal'} s.d. {scope.get('sampai') or 'sekarang'}"
                    elif spec["tool"] == "cari_project":
                        period = "Sepanjang umur project"
                    elif spec["tool"] == "ringkasan_keuangan":
                        period = "Saldo dompet saat ini"
                    else:
                        period = "Seluruh transaksi yang cocok"
                    if spec["tool"] == "cari_project":
                        period += "; status project saat ini"
                    heading = f"{heading} | {period}" if heading else period
                count += len(table["rows"])
                sections.append({"kind": "table", "title": heading, **table})
            elif str(item.get("isi") or "").strip():
                sections.append({"kind": "text", "title": heading, "text": str(item["isi"]).strip()[:4000]})
        if count > MAX_FILE_ROWS:
            raise DataError(f"Terlalu banyak baris untuk satu file. Maksimal {MAX_FILE_ROWS}.")
        if not sections or (kind != "pdf" and not any(section["kind"] == "table" for section in sections)):
            raise DataError("File ini belum berisi tabel. Isi bagian dengan dataset dari alat pencarian.")
        position = len(self.files)
        subtitle = " ".join(str(args.get("subjudul") or "").split())[:200]
        self.store.save_file(self.run_id, position, {
            "format": kind, "title": title, "subtitle": subtitle, "sections": sections,
            "data_through": self.ledger.data_through})
        self.files.append({"position": position, "format": kind, "title": title, "subtitle": subtitle, "rows": count})
        return {"file_siap": title, "format": kind, "baris": count,
                "total_tabel": [section["totals"] for section in sections if section["kind"] == "table"],
                "catatan": "Tombol unduh muncul otomatis di balasan."}, f"{title}.{kind}"


_OPERATORS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv}


def calculate(expression: str) -> Decimal:
    """Exact arithmetic without names, calls, or powers."""
    if not expression or len(expression) > 500:
        raise DataError("Tulis satu ekspresi hitung yang pendek.")

    def visit(node: ast.AST) -> Decimal:
        if isinstance(node, ast.Expression):
            return visit(node.body)
        if isinstance(node, ast.Constant) and type(node.value) in (int, float):
            return Decimal(str(node.value))
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
            return -visit(node.operand) if isinstance(node.op, ast.USub) else visit(node.operand)
        if isinstance(node, ast.BinOp) and type(node.op) in _OPERATORS:
            return _OPERATORS[type(node.op)](visit(node.left), visit(node.right))
        raise DataError("Hanya angka dan + - * / ( ) yang didukung. Tulis angka tanpa titik ribuan.")

    try:
        with localcontext() as context:
            context.prec = 40
            return visit(ast.parse(expression.replace("%", "/100").strip(), mode="eval")).quantize(Decimal("0.0001")).normalize() + 0
    except (SyntaxError, InvalidOperation, DivisionByZero, RecursionError) as exc:
        raise DataError("Ekspresi hitung tidak valid.") from exc
