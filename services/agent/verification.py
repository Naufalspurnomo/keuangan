"""The delivery guard is deliberately conservative; it is not a semantic audit.

Only amounts supplied by this run's structured tool results (and confirmed
write steps) can support a monetary claim. Conversation text is not evidence.
"""
from __future__ import annotations

import ast
import json
import re
from collections.abc import Mapping
from decimal import Decimal, InvalidOperation
from typing import Any

UNVERIFIED_MESSAGE = (
    "Aku belum bisa memverifikasi angka laporan ini dari data. "
    "Jawaban dan file ditahan agar tidak menyesatkan. Coba lagi dengan cakupan yang lebih spesifik."
)

_UNITS = {"rb": 1000, "ribu": 1000, "k": 1000, "jt": 10**6, "juta": 10**6,
          "m": 10**9, "miliar": 10**9, "milyar": 10**9}
_MONEY = re.compile(
    r"(?<!\w)(?:(?P<before>[-−]\s*)?rp\.?\s*(?P<after>[-−]\s*)?"
    r"(?P<rupiah>\d+(?:[.,]\d+)*)(?:\s*(?P<unit>rb|ribu|k|jt|juta|miliar|milyar|m)\b)?"
    r"|(?P<sign>[-−]\s*)?(?P<short>\d+(?:[.,]\d+)*)\s*(?P<suffix>rb|ribu|jt|juta|miliar|milyar)\b"
    r"|(?P<bare_sign>[-−]\s*)?(?P<bare>\d{1,3}(?:[.,]\d{3}){1,})(?!\d|[.,]\d))", re.I,
)

# Only financial fields, not years, counts, reference IDs, free-text notes,
# names, periods, or numbers that happen to occur inside ledger descriptions.
_MONEY_KEYS = frozenset({
    "saldo", "total_saldo", "pemasukan", "pengeluaran", "selisih", "biaya_admin", "biaya_kantor",
    "jumlah", "pokok", "terbayar", "sisa", "nilai", "nilai_kontrak", "sudah_ditagih", "belum_ditagih",
    "sudah_dibayar", "sisa_kontrak", "bisa_dikuitansikan", "bagian_investor", "laba_bersih",
    "investor", "laba", "amount", "total", "nominal", "nilai_invoice",
})
_DATA_TOOLS = frozenset({"ringkasan_keuangan", "cari_project", "detail_project",
                         "cari_transaksi", "analisis_transaksi", "daftar_hutang", "dokumen_project"})


# Match explicit label/amount pairs. This closes the common swapped
# income/outflow or cash-surplus-as-profit failure without pretending to
# understand every possible sentence or project/period attribution.
_METRIC_ALIASES = {
    "masuk": "pemasukan", "pemasukan": "pemasukan",
    "keluar": "pengeluaran", "pengeluaran": "pengeluaran",
    "saldo": "saldo", "total_saldo": "saldo",
    "selisih": "selisih", "selisih kas": "selisih",
    "laba bersih": "laba_bersih", "laba_bersih": "laba_bersih",
    "bagian investor": "bagian_investor", "bagian_investor": "bagian_investor",
    "biaya kantor": "biaya_kantor", "biaya operasional kantor": "biaya_kantor", "biaya_kantor": "biaya_kantor",
}
_METRIC_LABEL = re.compile(
    r"\b(?P<label>biaya operasional kantor|bagian investor|laba bersih|biaya kantor|"
    r"selisih kas|selisih|pemasukan|pengeluaran|masuk|keluar|saldo)\b"
    r"(?:\s+(?:kas|total|sebesar|adalah|sekarang))?\s*[:=]?\s*[*_\x60]*\s*$", re.I,
)
_HYPOTHETICAL = re.compile(r"\b(?:target|proyeksi|asumsi|simulasi|skenario)\b", re.I)


def _decimal(value: Any) -> Decimal | None:
    if isinstance(value, bool):
        return None
    try:
        result = Decimal(str(value))
        return result if result.is_finite() else None
    except (InvalidOperation, ValueError):
        return None


def _claims(text: str):
    for match in _MONEY.finditer(text):
        number = match["rupiah"] or match["short"] or match["bare"]
        unit = match["unit"] or match["suffix"]
        # Three trailing digits are thousands separators for full rupiah,
        # while shorthand such as 1,25 juta uses a decimal fraction.
        if "." in number and "," in number:
            decimal_mark = "," if number.rfind(",") > number.rfind(".") else "."
            number = number.replace("." if decimal_mark == "," else ",", "").replace(decimal_mark, ".")
        elif unit and number.count(".") + number.count(",") == 1:
            number = number.replace(",", ".")
        elif re.fullmatch(r"\d{1,3}(?:[.,]\d{3})+", number):
            number = re.sub(r"[.,]", "", number)
        else:
            number = number.replace(",", ".")
        value = _decimal(number)
        if value is not None:
            value *= _UNITS[unit.casefold()] if unit else 1
            if match["before"] or match["after"] or match["sign"] or match["bare_sign"]:
                value = -value
        yield match[0].strip(), value


def _financial_fields(value: Any, key: str = ""):
    if isinstance(value, dict):
        for name, item in value.items():
            yield from _financial_fields(item, name)
    elif isinstance(value, list):
        for item in value:
            yield from _financial_fields(item, key)
    elif key == "nilai" and isinstance(value, str) and re.fullmatch(r"[-−]?Rp\s*[-−]?\d+(?:[.,]\d+)*", value, re.I):
        # Document service uses a formatted currency string for its total.
        yield from (amount for _text, amount in _claims(value) if amount is not None)
    elif key in _MONEY_KEYS and type(value) in (int, float):
        # 'jumlah' can be a count. Only accept it from row context below.
        if key != "jumlah":
            amount = _decimal(value)
            if amount is not None:
                yield amount


def _row_amounts(value: Any):
    if isinstance(value, dict):
        if ("arah" in value or "kategori" in value) and type(value.get("jumlah")) in (int, float):
            amount = _decimal(value["jumlah"])
            if amount is not None:
                yield amount
        for child in value.values():
            yield from _row_amounts(child)
    elif isinstance(value, list):
        for child in value:
            yield from _row_amounts(child)


def _metric_pairs(data: Any):
    if isinstance(data, dict):
        for key, value in data.items():
            metric = _METRIC_ALIASES.get(key.casefold())
            if metric and type(value) in (int, float):
                amount = _decimal(value)
                if amount is not None:
                    yield metric, amount
            yield from _metric_pairs(value)
    elif isinstance(data, list):
        for value in data:
            yield from _metric_pairs(value)


def current_metrics(messages: list[dict[str, Any]]) -> dict[str, set[Decimal]]:
    calls = {
        call["id"]: call["function"]["name"]
        for message in messages if message.get("role") == "assistant"
        for call in message.get("tool_calls") or []
    }
    metrics: dict[str, set[Decimal]] = {}
    for message in messages:
        if message.get("role") != "tool":
            continue
        name = calls.get(message.get("tool_call_id"))
        try:
            data = json.loads(message.get("content") or "")
        except (ValueError, TypeError):
            continue
        if not isinstance(data, dict) or data.get("error") or data.get("gagal"):
            continue
        if name in _DATA_TOOLS:
            for metric, value in _metric_pairs(data):
                metrics.setdefault(metric, set()).add(value)
        elif name == "buat_file":
            for table in data.get("total_tabel") or []:
                for pair in table:
                    if isinstance(pair, list) and len(pair) == 2:
                        metric = _METRIC_ALIASES.get(str(pair[0]).casefold())
                        amount = _decimal(pair[1])
                        if metric and amount is not None:
                            metrics.setdefault(metric, set()).add(amount)
    return metrics


def mislabeled_amounts(text: str, metrics: dict[str, set[Decimal]]) -> list[str]:
    """Validate recognizable explicit cash metric labels against their fields."""
    # Only check labels when there is a real report result. A confirmed write
    # receipt or a purely hypothetical calculation is a different use case.
    if not metrics:
        return []
    failures: list[str] = []
    for match, (claim, amount) in zip(_MONEY.finditer(text), _claims(text)):
        prefix = text[max(0, match.start() - 80):match.start()]
        label_match = _METRIC_LABEL.search(prefix)
        if not label_match:
            continue
        # A clearly labeled hypothetical is not a historical claim.
        if _HYPOTHETICAL.search(prefix[max(0, label_match.start() - 20):]):
            continue
        metric = _METRIC_ALIASES[label_match["label"].casefold()]
        if amount not in metrics.get(metric, set()):
            failures.append(f"{label_match['label']} {claim}")
    return list(dict.fromkeys(failures))


def _grounded_calculation(arguments: Any, known: set[Decimal]) -> bool:
    """A calculator proves arithmetic, not the origin of arbitrary inputs."""
    try:
        expression = json.loads(arguments or "{}")["ekspresi"]
        tree = ast.parse(expression, mode="eval")
    except (ValueError, TypeError, KeyError, SyntaxError):
        return False
    literals = [_decimal(node.value) for node in ast.walk(tree)
                if isinstance(node, ast.Constant) and type(node.value) in (int, float)]
    # Allow small scalar factors (percentages, months, division) but at least
    # one nonzero source amount must be present. Unsupported large literals
    # cannot bootstrap new historical amounts via the calculator.
    return bool(literals) and any(value and (value in known or -value in known) for value in literals) and all(
        value is not None and (value in known or -value in known or abs(value) <= 100)
        for value in literals
    )


def current_amounts(messages: list[dict[str, Any]]) -> set[Decimal]:
    calls = {
        call["id"]: call["function"]
        for message in messages if message.get("role") == "assistant"
        for call in message.get("tool_calls") or []
    }
    known: set[Decimal] = set()
    for message in messages:
        if message.get("role") != "tool":
            continue
        function = calls.get(message.get("tool_call_id")) or {}
        name = function.get("name")
        try:
            data = json.loads(message.get("content") or "")
        except (ValueError, TypeError):
            continue  # failed/malformed/truncated tool output is not evidence
        if not isinstance(data, dict) or data.get("error") or data.get("gagal"):
            continue
        if name in _DATA_TOOLS:
            known.update(_financial_fields(data))
            known.update(_row_amounts(data))
        elif name == "hitung":
            value = _decimal(data.get("hasil"))
            if value is not None and _grounded_calculation(function.get("arguments"), known):
                known.add(value)
        elif name == "buat_file":
            # Only the server-computed table totals, never the model's title or text.
            for table in data.get("total_tabel") or []:
                for label_value in table:
                    if isinstance(label_value, list) and len(label_value) == 2:
                        value = _decimal(label_value[1])
                        if value is not None:
                            known.add(value)
        elif name == "ajukan_rencana":
            # A confirmed write may legitimately echo its amount; not a pending plan.
            for step in data.get("langkah") or []:
                if step.get("status") != "berhasil":
                    continue
                for label, field in (step.get("rincian") or {}).items():
                    if label in {"Jumlah", "Biaya admin", "Pemasukan", "Pengeluaran", "Dibayar",
                                 "Sisa", "Pokok", "Nilai", "Sisa belum ditagih", "Pembayaran dibatalkan",
                                 "Ikut dibatalkan"}:
                        known.update(value for _text, value in _claims(str(field)) if value is not None)
                known.update(_financial_fields({"nilai": step.get("sisa")}))
    return known


def unverified_amounts(text: str, known: set[Decimal]) -> list[str]:
    return list(dict.fromkeys(claim for claim, amount in _claims(text) if amount is None or amount not in known))


def file_claims(content: Mapping[str, Any]) -> str:
    # Tables are generated by deterministic datasets. Their headings and the
    # model-authored text sections, however, can contain invented claims.
    parts = [str(content.get("title") or ""), str(content.get("subtitle") or "")]
    for section in content.get("sections") or []:
        parts.append(str(section.get("title") or ""))
        if section.get("kind") == "text":
            parts.append(str(section.get("text") or ""))
    return "\n".join(parts)


def verification_blocked(run: Mapping[str, Any]) -> bool:
    return bool((run.get("state") or {}).get("unverified"))


def can_deliver(run: Mapping[str, Any]) -> bool:
    return run.get("status") == "done" and not verification_blocked(run)
