"""Deterministic branded PDFs for immutable project commercial documents.

The renderer deliberately accepts project artwork only as bounded PNG/JPEG data URLs.
Brand artwork is packaged with the application; remote and snapshot-supplied file URLs
are never opened.
"""

from __future__ import annotations

import base64
import binascii
import io
import re
import warnings
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from html import escape
from pathlib import Path
from typing import Any

from PIL import Image as PillowImage
from PIL import ImageChops, UnidentifiedImageError
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4, A5
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas as pdfcanvas
from reportlab.platypus import (
    BaseDocTemplate,
    Flowable,
    Frame,
    Image,
    KeepTogether,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)

from services.commercial_document_policy import commercial_policy

RENDERER_VERSION = "branded-commercial-v9"
MAX_PROJECT_IMAGE_URL_CHARS = 196_608
MAX_PROJECT_IMAGE_BYTES = 144 * 1024
MAX_PROJECT_IMAGE_PIXELS = 16_000_000
PROJECT_IMAGE_PREFIXES = {
    "data:image/png;base64,": "PNG",
    "data:image/jpeg;base64,": "JPEG",
}

_ASSET_DIR = Path(__file__).resolve().parents[1] / "assets/project-documents"
_DEFAULT_LOGO = _ASSET_DIR / "hollawall-logo.png"
_HOLLAWALL_FOOTER_LOGO = _ASSET_DIR / "hollawall-footer-logo.png"
_HOLLAWALL_FOOTER_LOGO_DATA = _HOLLAWALL_FOOTER_LOGO.read_bytes() if _HOLLAWALL_FOOTER_LOGO.is_file() else b""
_TEXTURIN_SIGNOFF = _ASSET_DIR / "texturin-evanvun-signoff.png"


def _trimmed_png(path: Path) -> bytes:
    """Drop the empty border around packaged artwork so it can be placed exactly."""
    if not path.is_file():
        return b""
    with PillowImage.open(path) as image:
        flat = PillowImage.new("RGB", image.size, "white")
        flat.paste(image.convert("RGBA"), mask=image.convert("RGBA").getchannel("A"))
    box = ImageChops.difference(flat, PillowImage.new("RGB", flat.size, "white")).convert("L").point(lambda v: 255 * (v > 24)).getbbox()
    target = io.BytesIO()
    flat.crop(box).save(target, "PNG")
    return target.getvalue()


_TEXTURIN_SIGNOFF_DATA = _trimmed_png(_TEXTURIN_SIGNOFF)
_MASTER_ART = {
    key: path.read_bytes()
    for key, path in {
        "hollawall": _ASSET_DIR / "hollawall-master.png",
        "hojja": _ASSET_DIR / "hojja-master.png",
        "texturin": _ASSET_DIR / "texturin-surabaya-master.png",
        "texturin-surabaya": _ASSET_DIR / "texturin-surabaya-master.png",
        "texturin-bali": _ASSET_DIR / "texturin-bali-master.png",
    }.items()
    if path.is_file()
}

_HOLLA_CYAN = colors.HexColor("#18B8C6")
_HOJJA_PANEL = colors.HexColor("#EBE8E0")
_HOJJA_INK = colors.HexColor("#6B5F4C")
_DISCOUNT = colors.HexColor("#C8252B")

_STATUS_WATERMARKS = {
    "draft": "DRAF",
    "void": "BATAL",
    "superseded": "DIGANTI",
}


@dataclass(frozen=True)
class BrandSpec:
    key: str
    identity: str
    page_size: tuple[float, float]
    left_margin: float
    right_margin: float
    top_margin: float
    bottom_margin: float
    primary: Any
    ink: Any
    muted: Any
    paper: Any
    band: Any
    band_ink: Any
    rule: Any
    body_size: float
    title_size: float
    gap: float
    footer_y: float
    footer_size: float
    square: float = 0


def _texturin_spec(key: str, identity: str) -> BrandSpec:
    return BrandSpec(
        key, identity, A4, 16 * mm, 16 * mm, 43 * mm, 18 * mm,
        primary=colors.HexColor("#E3DCD4"), ink=colors.HexColor("#3D3B3A"), muted=colors.HexColor("#77716B"),
        paper=colors.white, band=colors.HexColor("#E3DCD4"), band_ink=colors.HexColor("#3D3B3A"),
        rule=colors.HexColor("#D5CDC4"), body_size=9.8, title_size=24, gap=3 * mm, footer_y=10 * mm, footer_size=8,
    )


_BRANDS = {
    "hollawall": BrandSpec(
        "hollawall", "Hollawall Mural Studio", A5, 10 * mm, 10 * mm, 37 * mm, 21 * mm,
        primary=_HOLLA_CYAN, ink=colors.HexColor("#1A1A1A"), muted=colors.HexColor("#6B6B6B"),
        paper=colors.white, band=colors.HexColor("#F3F3F3"), band_ink=colors.HexColor("#1A1A1A"),
        rule=colors.HexColor("#DEDEDE"), body_size=7.6, title_size=17, gap=2.1 * mm, footer_y=8 * mm, footer_size=6.4,
        square=7 * mm,
    ),
    "hojja": BrandSpec(
        "hojja", "HOJJA ArtHouse", A4, 30 * mm, 22 * mm, 42 * mm, 51 * mm,
        primary=colors.HexColor("#768276"), ink=_HOJJA_INK, muted=colors.HexColor("#8C806B"),
        paper=colors.HexColor("#E5E1D8"), band=colors.HexColor("#768276"), band_ink=colors.white,
        rule=colors.HexColor("#D2CBBD"), body_size=9.6, title_size=25, gap=3 * mm, footer_y=12 * mm, footer_size=8,
    ),
    "texturin": _texturin_spec("texturin", "texturin decorative finishes"),
    "texturin-surabaya": _texturin_spec("texturin-surabaya", "texturin Surabaya · decorative finishes"),
    "texturin-bali": _texturin_spec("texturin-bali", "texturin Bali · decorative finishes"),
}


def _is_texturin(brand: BrandSpec) -> bool:
    return brand.key.startswith("texturin")


def _register_fonts(brand: BrandSpec) -> tuple[str, str]:
    families = {
        "hojja": ("OpenSauceOne", "OpenSauceOne-Bold", "OpenSauceOne-Regular.ttf", "OpenSauceOne-Bold.ttf"),
        "texturin": ("HankenGrotesk", "HankenGrotesk-Bold", "HankenGrotesk-Regular.ttf", "HankenGrotesk-Bold.ttf"),
        "texturin-surabaya": ("HankenGrotesk", "HankenGrotesk-Bold", "HankenGrotesk-Regular.ttf", "HankenGrotesk-Bold.ttf"),
        "texturin-bali": ("HankenGrotesk", "HankenGrotesk-Bold", "HankenGrotesk-Regular.ttf", "HankenGrotesk-Bold.ttf"),
        "hollawall": ("Roboto", "Roboto-Bold", "Roboto-Regular.ttf", "Roboto-Bold.ttf"),
    }
    regular_name, bold_name, regular_file, bold_file = families[brand.key]
    regular = _ASSET_DIR / regular_file
    bold = _ASSET_DIR / bold_file
    registered = set(pdfmetrics.getRegisteredFontNames())
    if regular_name in registered and bold_name in registered:
        return regular_name, bold_name
    if regular.is_file() and bold.is_file():
        if regular_name not in registered:
            pdfmetrics.registerFont(TTFont(regular_name, str(regular)))
        if bold_name not in registered:
            pdfmetrics.registerFont(TTFont(bold_name, str(bold)))
        return regular_name, bold_name
    return "Helvetica", "Helvetica-Bold"


def _texturin_italic_font(brand: BrandSpec) -> str:
    regular, _ = _register_fonts(brand)
    path = _ASSET_DIR / "HankenGrotesk-Italic.ttf"
    if not _is_texturin(brand) or not path.is_file():
        return regular
    if "HankenGrotesk-Italic" not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont("HankenGrotesk-Italic", str(path)))
    return "HankenGrotesk-Italic"


def _mapping(value: Any) -> dict[str, Any]:
    return dict(value) if isinstance(value, Mapping) else {}


def _text(value: Any, fallback: str = "—") -> str:
    cleaned = str(value or "").strip()
    return cleaned or fallback


_INDONESIAN_MONTHS = (
    "", "Januari", "Februari", "Maret", "April", "Mei", "Juni",
    "Juli", "Agustus", "September", "Oktober", "November", "Desember",
)


def _date_label(value: Any) -> str:
    cleaned = str(value or "").strip()
    if not cleaned:
        return "—"
    try:
        parsed = date.fromisoformat(cleaned)
    except ValueError:
        return cleaned
    return f"{parsed.day} {_INDONESIAN_MONTHS[parsed.month]} {parsed.year}"


def _paragraph_text(value: Any, fallback: str = "—") -> str:
    return escape(_text(value, fallback), quote=True)


def _normalize_identity(value: Any) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(value or "").lower()).strip()


def _brand_for(snapshot: Mapping[str, Any]) -> BrandSpec:
    project = _mapping(snapshot.get("project"))
    issuer = _mapping(snapshot.get("issuer"))
    document = _mapping(snapshot.get("document"))
    explicit = _normalize_identity(document.get("template_key"))
    explicit_brands = {
        "hollawall": "hollawall",
        "hojja": "hojja",
        "texturin": "texturin",
        "texturin surabaya": "texturin-surabaya",
        "texturin bali": "texturin-bali",
    }
    if explicit in explicit_brands:
        return _BRANDS[explicit_brands[explicit]]
    company = _normalize_identity(project.get("company"))
    wallet = _normalize_identity(project.get("wallet"))
    if "texturin bali" in explicit or "texturin bali" in company or "tx bali" in wallet:
        return _BRANDS["texturin-bali"]
    if (
        "texturin surabaya" in explicit or "texturin surabaya" in company
        or "textur sby" in company or "tx sby" in wallet
    ):
        return _BRANDS["texturin-surabaya"]
    candidates = " ".join(
        _normalize_identity(value)
        for value in (
            project.get("company"),
            project.get("issuer_key"),
            issuer.get("display_name"),
            issuer.get("issuer_key"),
            issuer.get("number_code"),
        )
    )
    if re.search(r"\b(?:texturin|tx)\b", candidates):
        return _BRANDS["texturin"]
    if re.search(r"\b(?:hojja|holja|hj)\b", candidates):
        return _BRANDS["hojja"]
    return _BRANDS["hollawall"]


def _document_type(snapshot: Mapping[str, Any]) -> str:
    return str(_mapping(snapshot.get("document")).get("document_type") or "").strip().lower()


def _document_title(snapshot: Mapping[str, Any]) -> str:
    return {
        "quotation": "Quotation",
        "sales_order": "Sales Order",
        "invoice": "Invoice",
        "receipt": "Kuitansi",
    }.get(_document_type(snapshot), "Dokumen")


def _is_offer(snapshot: Mapping[str, Any]) -> bool:
    return _document_type(snapshot) in {"quotation", "sales_order"}


def _project_image_stream(value: Any) -> io.BytesIO | None:
    source = value if isinstance(value, str) else ""
    if not source or len(source) > MAX_PROJECT_IMAGE_URL_CHARS:
        return None
    expected_format = None
    encoded = ""
    for prefix, image_format in PROJECT_IMAGE_PREFIXES.items():
        if source.startswith(prefix):
            expected_format = image_format
            encoded = source[len(prefix):]
            break
    if expected_format is None:
        return None
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        return None
    if not raw or len(raw) > MAX_PROJECT_IMAGE_BYTES:
        return None
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", PillowImage.DecompressionBombWarning)
            with PillowImage.open(io.BytesIO(raw)) as image:
                if image.format != expected_format:
                    return None
                width, height = image.size
                if width <= 0 or height <= 0 or width * height > MAX_PROJECT_IMAGE_PIXELS:
                    return None
                image.verify()
    except (
        OSError,
        UnidentifiedImageError,
        PillowImage.DecompressionBombError,
        PillowImage.DecompressionBombWarning,
    ):
        return None
    return io.BytesIO(raw)


def _idr(value: Any) -> str:
    try:
        amount = int(value or 0)
    except (TypeError, ValueError) as exc:
        raise ValueError("document amount must be integer rupiah") from exc
    sign = "-" if amount < 0 else ""
    # A non-breaking space keeps the currency and its amount on one line.
    return f"{sign}Rp\u00a0" + f"{abs(amount):,}".replace(",", ".")


def _decimal_label(value: Any) -> str:
    cleaned = str(value if value is not None else "").strip()
    if re.fullmatch(r"\d+\.\d+", cleaned):
        cleaned = cleaned.rstrip("0").rstrip(".")
    return cleaned.replace(".", ",") or "—"


_WORDS = ("", "satu", "dua", "tiga", "empat", "lima", "enam", "tujuh", "delapan", "sembilan", "sepuluh", "sebelas")


def _amount_words(value: int) -> str:
    """Spell a rupiah amount the way an Indonesian receipt does."""
    if value < 12:
        return _WORDS[value]
    for limit, divisor, unit in (
        (20, 0, ""), (100, 10, "puluh"), (1000, 100, "ratus"), (10**6, 1000, "ribu"),
        (10**9, 10**6, "juta"), (10**12, 10**9, "miliar"), (10**15, 10**12, "triliun"),
    ):
        if value >= limit:
            continue
        if not divisor:
            return f"{_WORDS[value - 10]} belas"
        head, tail = divmod(value, divisor)
        spoken = f"se{unit}" if head == 1 and divisor in {100, 1000} else f"{_amount_words(head)} {unit}"
        return f"{spoken} {_amount_words(tail)}".strip()
    return f"{value:,}".replace(",", ".")


def _style(name: str, font: str, size: float, color: Any, *, leading: float = 1.36, align: int = TA_LEFT) -> ParagraphStyle:
    return ParagraphStyle(
        name, fontName=font, fontSize=size, leading=size * leading, textColor=color, alignment=align,
    )


def _styles(brand: BrandSpec) -> dict[str, ParagraphStyle]:
    regular, bold = _register_fonts(brand)
    size = brand.body_size
    return {
        "title": _style("title", bold, brand.title_size, brand.ink, leading=1.15),
        "body": _style("body", regular, size, brand.ink),
        "bold": _style("bold", bold, size, brand.ink),
        "muted": _style("muted", regular, size * .92, brand.muted),
        "right": _style("right", regular, size, brand.ink, align=TA_RIGHT),
        "right_bold": _style("right_bold", bold, size, brand.ink, align=TA_RIGHT),
        "right_muted": _style("right_muted", regular, size * .92, brand.muted, align=TA_RIGHT),
        "discount": _style("discount", regular, size, _DISCOUNT),
        "right_discount": _style("right_discount", regular, size, _DISCOUNT, align=TA_RIGHT),
        "head": _style("head", bold, size * .92, brand.band_ink),
        "head_right": _style("head_right", bold, size * .92, brand.band_ink, align=TA_RIGHT),
        "total": _style("total", bold, size * 1.18, brand.band_ink),
        "total_right": _style("total_right", bold, size * 1.18, brand.band_ink, align=TA_RIGHT),
        "terms": _style("terms", _texturin_italic_font(brand), size * .94, brand.ink),
        "sign": _style("sign", regular, size, brand.ink, align=TA_CENTER),
        "sign_bold": _style("sign_bold", bold, size, brand.ink, align=TA_CENTER),
        "amount": _style("amount", bold, size * 1.9, brand.band_ink, leading=1.2),
    }


def _content_width(brand: BrandSpec) -> float:
    return brand.page_size[0] - brand.left_margin - brand.right_margin


def _plain_table(rows: list[list[Any]], widths: list[float], *commands: tuple, gap: float = 0, align: str = "LEFT") -> Table:
    table = Table(rows, colWidths=widths, hAlign=align)
    table.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), gap),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        *commands,
    ]))
    return table


def _text_width(style: ParagraphStyle, value: str) -> float:
    return pdfmetrics.stringWidth(value, style.fontName, style.fontSize)


def _heading(snapshot: Mapping[str, Any], brand: BrandSpec, styles: Mapping[str, ParagraphStyle]) -> list[Flowable]:
    """Title and document facts on the first row, then who it is for."""
    document = _mapping(snapshot.get("document"))
    project = _mapping(snapshot.get("project"))
    width = _content_width(brand)
    facts = [
        ("No.", _text(document.get("official_number"), "Draf")),
        ("Tanggal", _date_label(document.get("issue_date"))),
    ]
    if document.get("due_date") and _document_type(snapshot) == "invoice":
        facts.append(("Jatuh tempo", _date_label(document["due_date"])))
    if document.get("valid_until") and _is_offer(snapshot):
        facts.append(("Berlaku sampai", _date_label(document["valid_until"])))
    label_width = max(_text_width(styles["muted"], label) for label, _ in facts) + brand.gap
    value_width = min(
        max(_text_width(styles["bold"], value) for _, value in facts) + 1,
        width - _text_width(styles["title"], _document_title(snapshot)) - brand.gap * 2 - label_width,
    )
    facts_table = _plain_table(
        [[Paragraph(escape(label), styles["muted"]), Paragraph(_paragraph_text(value), styles["bold"])] for label, value in facts],
        [label_width, value_width], gap=1.5,
    )
    facts_width = label_width + value_width
    head = _plain_table(
        [[Paragraph(_document_title(snapshot), styles["title"]), facts_table]],
        [width - facts_width, facts_width],
    )
    if _document_type(snapshot) == "receipt":
        return [head, Spacer(1, brand.gap * 2)]
    company = str(project.get("client_company") or "").strip()
    person = str(project.get("client_name") or "").strip()
    client = [Paragraph("Kepada", styles["muted"]), Paragraph(_paragraph_text(company or person), styles["bold"])]
    if company and person and _normalize_identity(company) != _normalize_identity(person):
        client.append(Paragraph(_paragraph_text(person), styles["body"]))
    for field in ("client_address", "client_contact"):
        if str(project.get(field) or "").strip():
            client.append(Paragraph(_paragraph_text(project[field]), styles["body"]))
    subject = [Paragraph("Project", styles["muted"]), Paragraph(_paragraph_text(project.get("name")), styles["bold"])]
    parties = _plain_table(
        [[client, subject]], [width * .5, width * .5],
        ("RIGHTPADDING", (0, 0), (0, 0), brand.gap * 2),
    )
    return [head, Spacer(1, brand.gap * 1.6), parties, Spacer(1, brand.gap * 2)]


def _item_details(line: Mapping[str, Any], styles: Mapping[str, ParagraphStyle]) -> list[Flowable]:
    meta = _mapping(line.get("commercial_meta"))
    result: list[Flowable] = [Paragraph(_paragraph_text(line.get("description")), styles["body"])]
    if meta.get("width") and meta.get("height"):
        size = f"{_decimal_label(meta['width'])} × {_decimal_label(meta['height'])} {_text(meta.get('dimension_unit'), 'm')}"
        result.append(Paragraph(escape(size), styles["muted"]))
    if int(line.get("line_discount") or 0):
        percent = _decimal_label(line.get("line_discount_percent"))
        result.append(Paragraph(f"Diskon {escape(percent)}%", styles["discount"]))
    return result


def _unit(line: Mapping[str, Any]) -> str:
    unit = str(line.get("unit") or "").strip()
    return "m²" if unit.lower() == "m2" else unit


def _quantity_label(line: Mapping[str, Any], brand: BrandSpec) -> str:
    meta = _mapping(line.get("commercial_meta"))
    quantity = _decimal_label(meta.get("display_quantity") or line.get("quantity"))
    unit = "" if brand.key == "hojja" else _unit(line)
    return f"{quantity}\u00a0{unit}".strip()


def _image_flowable(snapshot: Mapping[str, Any], width: float, height: float) -> Flowable | None:
    document = _mapping(snapshot.get("document"))
    project = _mapping(snapshot.get("project"))
    stream = _project_image_stream(
        document.get("project_image_url") or project.get("project_image_url") or project.get("image_url")
    )
    if stream is None or _document_type(snapshot) == "receipt":
        return None
    image = Image(stream, width=width, height=height, kind="proportional")
    image.hAlign = "CENTER"
    return image


def _total_rows(snapshot: Mapping[str, Any], brand: BrandSpec) -> list[tuple[str, str, str]]:
    totals = _mapping(snapshot.get("totals"))
    discount, tax = int(totals.get("document_discount") or 0), int(totals.get("tax") or 0)
    rows: list[tuple[str, str, str]] = []
    if discount or tax:
        rows.append(("plain", "Subtotal", _idr(totals.get("subtotal"))))
    if discount:
        rows.append(("discount", "Diskon", _idr(-discount)))
    if tax:
        percent = _mapping(snapshot.get("document")).get("tax_percent")
        rows.append(("plain", f"Pajak {_decimal_label(percent)}%" if percent else "Pajak", _idr(tax)))
    rows.append(("total", "Total", _idr(totals.get("total"))))
    percent = _deposit_percent(snapshot, brand)
    if _is_offer(snapshot) and percent:
        amount = (int(totals.get("total") or 0) * percent + 50) // 100
        rows.append(("deposit", f"{commercial_policy(brand.key)['labels']['deposit']} {percent}%", _idr(amount)))
    return rows


def _deposit_percent(snapshot: Mapping[str, Any], brand: BrandSpec) -> int:
    value = _mapping(snapshot.get("document")).get("deposit_percent")
    if value is None:
        value = commercial_policy(brand.key).get("default_deposit_percent")
    return int(value or 0)


def _terms(snapshot: Mapping[str, Any], brand: BrandSpec) -> list[str]:
    document = _mapping(snapshot.get("document"))
    percent = _deposit_percent(snapshot, brand)
    defaults = commercial_policy(brand.key).get("default_terms", []) if _is_offer(snapshot) else []
    terms = [
        re.sub(r"signature fee sebesar \d+(?:[.,]\d+)?%", f"signature fee sebesar {percent}%", term, flags=re.IGNORECASE)
        for term in defaults
    ]
    terms.extend(
        str(document.get(field) or "").strip() for field in ("payment_terms", "notes")
        if str(document.get(field) or "").strip()
    )
    if _is_offer(snapshot) and brand.key == "hollawall":
        terms.append("Revisi di luar lingkup yang disepakati dapat dikenakan biaya tambahan.")
    return terms


def _bank_block(snapshot: Mapping[str, Any], styles: Mapping[str, ParagraphStyle]) -> list[Flowable]:
    bank = _mapping(_mapping(snapshot.get("issuer")).get("bank_details"))
    if not bank or _document_type(snapshot) == "receipt":
        return []
    return [
        Paragraph("Pembayaran ke", styles["muted"]),
        Paragraph(f"{_paragraph_text(bank.get('bank'))} {_paragraph_text(bank.get('account_number'))}", styles["bold"]),
        Paragraph(f"a.n. {_paragraph_text(bank.get('account_name'))}", styles["body"]),
    ]


def _brand_mark(brand: BrandSpec, logo_path: str | Path | None) -> Flowable | None:
    if logo_path is None:
        return None
    if _is_texturin(brand) and _TEXTURIN_SIGNOFF_DATA:
        return Image(io.BytesIO(_TEXTURIN_SIGNOFF_DATA), width=44 * mm, height=18 * mm, kind="proportional")
    if brand.key == "hollawall" and _HOLLAWALL_FOOTER_LOGO_DATA:
        return Image(io.BytesIO(_HOLLAWALL_FOOTER_LOGO_DATA), width=11 * mm, height=12 * mm, kind="proportional")
    return None


def _signature(
    snapshot: Mapping[str, Any],
    brand: BrandSpec,
    styles: Mapping[str, ParagraphStyle],
    logo_path: str | Path | None,
) -> Flowable:
    """Company on the right; the client signs beside it only when named."""
    document = _mapping(snapshot.get("document"))
    issuer = _mapping(snapshot.get("issuer"))
    # HOJJA bills through Hollawall's legal entity but signs under its own name.
    display = _paragraph_text(
        None if brand.key == "hojja" else issuer.get("display_name"), brand.identity
    )
    prepared = str(document.get("prepared_by") or "").strip()
    client = str(document.get("client_signatory") or "").strip()
    receipt = _document_type(snapshot) == "receipt"
    column = 36 * mm if brand.page_size == A5 else 52 * mm
    space = Spacer(1, 11 * mm if brand.page_size == A5 else 16 * mm)
    mark = _brand_mark(brand, logo_path)
    ours: list[Flowable] = [Paragraph("Penerima" if receipt else "Hormat kami", styles["sign"])]
    if _is_texturin(brand) and mark is not None and not receipt:
        ours = [mark, Spacer(1, 1.5 * mm)]  # The artwork already carries its own greeting.
    elif mark is not None and not receipt:
        mark.hAlign = "CENTER"
        ours.extend([Spacer(1, 1.5 * mm), mark, Spacer(1, 1.5 * mm)])
    else:
        ours.append(space)
    if prepared:
        ours.append(Paragraph(_paragraph_text(prepared), styles["sign_bold"]))
        ours.append(Paragraph(display, styles["sign"]))
    else:
        ours.append(Paragraph(display, styles["sign_bold"]))
    if receipt or not client:
        return _plain_table([[ours]], [column], ("ALIGN", (0, 0), (-1, -1), "CENTER"), align="RIGHT")
    theirs = [Paragraph("Disetujui", styles["sign"]), Spacer(1, 25 * mm if _is_texturin(brand) else 15 * mm if brand.key == "hollawall" else 16 * mm), Paragraph(_paragraph_text(client), styles["sign_bold"])]
    return _plain_table([[theirs, ours]], [column, column], ("ALIGN", (0, 0), (-1, -1), "CENTER"), align="RIGHT")


def _closing(
    snapshot: Mapping[str, Any],
    brand: BrandSpec,
    styles: Mapping[str, ParagraphStyle],
    logo_path: str | Path | None,
) -> Flowable:
    """Bank details at the left, signature at the right, always side by side."""
    signature = _signature(snapshot, brand, styles, logo_path)
    width = _content_width(brand)
    sign_width = sum(signature._argW)
    return _plain_table(
        [[_bank_block(snapshot, styles) or "", signature]], [width - sign_width, sign_width],
        ("RIGHTPADDING", (0, 0), (0, 0), brand.gap),
    )


def _terms_block(snapshot: Mapping[str, Any], brand: BrandSpec, styles: Mapping[str, ParagraphStyle]) -> list[Flowable]:
    result: list[Flowable] = []
    for value in _terms(snapshot, brand):
        result.append(Paragraph(_paragraph_text(value).replace("\n", "<br/>"), styles["terms"]))
        result.append(Spacer(1, brand.gap * .5))
    return result


def _height(flowables: list[Flowable], width: float) -> float:
    return sum(item.wrap(width, 10**6)[1] for item in flowables)


def _items_table(
    snapshot: Mapping[str, Any],
    brand: BrandSpec,
    styles: Mapping[str, ParagraphStyle],
    tail: list[Flowable],
    image: Flowable | None,
) -> Table:
    """One table for items, image, totals and the sign-off.

    Keeping the end of the document in the same table lets the last item stay
    with the totals, so no page ever carries a lonely sign-off.
    """
    lines = [_mapping(value) for value in snapshot.get("lines") or []]
    width = _content_width(brand)
    pad = brand.gap * .7
    units = {_unit(line) for line in lines}
    # A payment instalment is one sum of money: quantity and price only repeat it.
    simple = _document_type(snapshot) == "invoice" and all(
        _decimal_label(line.get("quantity")) == "1" and not int(line.get("line_discount") or 0) for line in lines
    )
    area = units == {"m²"}
    headers = ["No.", "Deskripsi", "Luas" if area else "Qty", "Harga/m²" if area else "Harga", "Jumlah"]
    cells = [
        [f"{index}", _item_details(line, styles), _quantity_label(line, brand), _idr(line.get("unit_price")), _idr(line.get("line_total"))]
        for index, line in enumerate(lines, start=1)
    ]

    def fitted(column: int) -> float:
        return max([_text_width(styles["head"], headers[column]), *(_text_width(styles["body"], row[column]) for row in cells)]) + pad * 2 + 1

    number_width = max(fitted(0), brand.square + brand.gap if brand.square else 0)
    amount_width = fitted(4)
    middle = [0.0, 0.0] if simple else [min(fitted(2), width * .2), fitted(3)]
    widths = [number_width, width - number_width - amount_width - sum(middle), *middle, amount_width]
    if simple:
        headers = [headers[0], headers[1], headers[4]]
        widths = [widths[0], widths[1], widths[4]]
    last = len(headers) - 1
    rows: list[list[Any]] = [[
        "" if index == 0 and brand.square else Paragraph(value, styles["head" if index < 2 else "head_right"])
        for index, value in enumerate(headers)
    ]]
    for line, row in zip(lines, cells):
        numeric = [Paragraph(escape(row[4]), styles["right"])] if simple else [
            Paragraph(escape(row[2]), styles["right"]),
            _price_cell(line, row[3], styles),
            Paragraph(escape(row[4]), styles["right"]),
        ]
        rows.append([Paragraph(row[0], styles["body"]), row[1], *numeric])
    commands: list[tuple] = [
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("VALIGN", (0, 0), (-1, 0), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), pad),
        ("RIGHTPADDING", (0, 0), (-1, -1), pad),
        ("TOPPADDING", (0, 0), (-1, -1), brand.gap * .75),
        ("BOTTOMPADDING", (0, 0), (-1, -1), brand.gap * .75),
        ("BACKGROUND", (1 if brand.square else 0, 0), (-1, 0), brand.band),
    ]
    if brand.square:
        commands.append(("BACKGROUND", (0, 0), (0, 0), brand.primary))
        commands.append(("LINEAFTER", (0, 0), (0, 0), brand.gap * .6, brand.paper))
    if len(lines) > 1:
        commands.append(("LINEBELOW", (0, 1), (-1, len(lines) - 1), .35, brand.rule))
    commands.append(("LINEBELOW", (0, len(lines)), (-1, len(lines)), .6, brand.rule))

    def spanning(content: Any, *, top: float, bottom: float = 0, align: str = "LEFT") -> None:
        rows.append([content, *([""] * last)])
        row = len(rows) - 1
        commands.extend([
            ("SPAN", (0, row), (-1, row)),
            ("ALIGN", (0, row), (-1, row), align),
            ("LEFTPADDING", (0, row), (-1, row), 0),
            ("RIGHTPADDING", (0, row), (-1, row), 0),
            ("TOPPADDING", (0, row), (-1, row), top),
            ("BOTTOMPADDING", (0, row), (-1, row), bottom),
        ])

    if image is not None:
        spanning([image], top=brand.gap, bottom=brand.gap, align="CENTER")
    spanning([_totals_table(snapshot, brand, styles)], top=brand.gap, align="RIGHT")
    for item in tail:
        spanning([item], top=brand.gap * 2)
    commands.append(("NOSPLIT", (0, max(len(lines), 1)), (-1, -1)))
    table = Table(rows, colWidths=widths, repeatRows=1)
    table.setStyle(TableStyle(commands))
    return table


def _price_cell(line: Mapping[str, Any], price: str, styles: Mapping[str, ParagraphStyle]) -> list[Flowable]:
    result: list[Flowable] = []
    original = _mapping(line.get("commercial_meta")).get("original_price")
    if original and int(original) != int(line.get("unit_price") or 0):
        result.append(Paragraph(f"<strike>{escape(_idr(original))}</strike>", styles["right_muted"]))
    result.append(Paragraph(escape(price), styles["right"]))
    return result


def _totals_table(snapshot: Mapping[str, Any], brand: BrandSpec, styles: Mapping[str, ParagraphStyle]) -> Table:
    pad = brand.gap * .7
    entries = _total_rows(snapshot, brand)
    names = {"plain": ("body", "right"), "discount": ("discount", "right_discount"),
             "total": ("total", "total_right"), "deposit": ("bold", "right_bold")}
    label_width = max(_text_width(styles[names[kind][0]], label) for kind, label, _ in entries) + pad * 3
    value_width = max(_text_width(styles[names[kind][1]], value) for kind, _, value in entries) + pad * 2 + 1
    label_width = max(label_width, _content_width(brand) * .46 - value_width)
    rows = [
        [Paragraph(escape(label), styles[names[kind][0]]), Paragraph(escape(value), styles[names[kind][1]])]
        for kind, label, value in entries
    ]
    total = next(index for index, entry in enumerate(entries) if entry[0] == "total")
    return _plain_table(
        rows, [label_width, value_width],
        ("LEFTPADDING", (0, 0), (-1, -1), pad),
        ("RIGHTPADDING", (0, 0), (-1, -1), pad),
        ("TOPPADDING", (0, 0), (-1, -1), brand.gap * .5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), brand.gap * .5),
        ("BACKGROUND", (0, total), (-1, total), brand.band),
        align="RIGHT",
    )


def _receipt_story(
    snapshot: Mapping[str, Any],
    brand: BrandSpec,
    styles: Mapping[str, ParagraphStyle],
    logo_path: str | Path | None,
) -> list[Flowable]:
    project = _mapping(snapshot.get("project"))
    document = _mapping(snapshot.get("document"))
    total = int(_mapping(snapshot.get("totals")).get("total") or 0)
    width = _content_width(brand)
    company = str(project.get("client_company") or "").strip()
    person = str(project.get("client_name") or "").strip()
    payer = company or person
    if company and person and _normalize_identity(company) != _normalize_identity(person):
        payer = f"{company} ({person})"
    purpose = f"Project {_text(project.get('name'))}"
    if document.get("applied_invoice_number"):
        purpose = f"Invoice {document['applied_invoice_number']}\n{purpose}"
    received = [
        _date_label(allocation["transaction_date"]) for allocation in map(_mapping, snapshot.get("allocations") or [])
        if allocation.get("transaction_date")
    ]
    facts = [("Diterima dari", _text(payer, "Klien")), ("Untuk pembayaran", purpose)]
    if received:
        facts.append(("Tanggal bayar", ", ".join(dict.fromkeys(received))))
    if str(document.get("notes") or "").strip():
        facts.append(("Catatan", str(document["notes"]).strip()))
    label_width = max(_text_width(styles["muted"], label) for label, _ in facts) + brand.gap * 2
    table = _plain_table([
        [Paragraph(label, styles["muted"]), Paragraph(_paragraph_text(value).replace("\n", "<br/>"), styles["bold"])]
        for label, value in facts
    ], [label_width, width - label_width], ("TOPPADDING", (0, 0), (-1, -1), brand.gap), ("LINEBELOW", (0, 0), (-1, -1), .35, brand.rule), gap=brand.gap)
    spoken = f"{_amount_words(total)} rupiah"
    amount = Table([
        [Paragraph(escape(_idr(total)), styles["amount"])],
        [Paragraph(spoken[:1].upper() + spoken[1:], _style("spoken", styles["head"].fontName.replace("-Bold", ""), brand.body_size, brand.band_ink))],
    ], colWidths=[width])
    amount.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), brand.band),
        ("LEFTPADDING", (0, 0), (-1, -1), brand.gap * 1.6),
        ("RIGHTPADDING", (0, 0), (-1, -1), brand.gap * 1.6),
        ("TOPPADDING", (0, 0), (-1, 0), brand.gap * 1.6),
        ("BOTTOMPADDING", (0, 0), (-1, 0), brand.gap * .3),
        ("TOPPADDING", (0, 1), (-1, 1), 0),
        ("BOTTOMPADDING", (0, 1), (-1, 1), brand.gap * 1.6),
        *([("LINEBEFORE", (0, 0), (0, -1), brand.gap * .8, brand.primary)] if brand.square else []),
    ]))
    return [
        *_heading(snapshot, brand, styles), amount, Spacer(1, brand.gap), table,
        Spacer(1, brand.gap * 3), KeepTogether([_signature(snapshot, brand, styles, logo_path)]),
    ]


def _story(snapshot: Mapping[str, Any], brand: BrandSpec, logo_path: str | Path | None) -> list[Flowable]:
    styles = _styles(brand)
    if _document_type(snapshot) == "receipt":
        return _receipt_story(snapshot, brand, styles, logo_path)
    width = _content_width(brand)
    frame = brand.page_size[1] - brand.top_margin - brand.bottom_margin
    heading = _heading(snapshot, brand, styles)
    terms = _terms_block(snapshot, brand, styles)
    closing = _closing(snapshot, brand, styles, logo_path)
    ending: list[Flowable] = [closing]
    after: list[Flowable] = []
    if terms:
        if _height(terms, width) <= frame * .3:
            ending = [_plain_table([[terms]], [width]), closing]
        else:
            # Very long terms flow over pages of their own, sign-off last.
            ending, after = [], [Spacer(1, brand.gap * 2), *terms, KeepTogether([Spacer(1, brand.gap), closing])]
    bare = _height([*heading, _items_table(snapshot, brand, styles, ending, None)], width)
    largest = frame * .32
    spare = frame - bare - brand.gap * 2 - 2
    # Use the room that is left; a long document gets a small, steady image.
    height = min(largest, spare) if spare >= frame * .1 else frame * .18
    image = _image_flowable(snapshot, width, height)
    return [*heading, _items_table(snapshot, brand, styles, ending, image), *after]


def _draw_text(canvas: Any, font: str, size: float, color: Any, x: float, y: float, value: Any, limit: float, *, right: bool = False) -> None:
    """Draw one line, shrinking it when an unusually long value needs it."""
    cleaned = " ".join(str(value or "").split())
    if not cleaned:
        return
    needed = pdfmetrics.stringWidth(cleaned, font, size)
    if needed > limit:
        size = max(size * limit / needed, size * .6)
        while len(cleaned) > 1 and pdfmetrics.stringWidth(f"{cleaned}…", font, size) > limit:
            cleaned = cleaned[:-1].rstrip()
        cleaned = cleaned if pdfmetrics.stringWidth(cleaned, font, size) <= limit and needed * size <= limit * size else f"{cleaned}…"
    canvas.setFont(font, size)
    canvas.setFillColor(color)
    (canvas.drawRightString if right else canvas.drawString)(x, y, cleaned)


def _draw_art(canvas: Any, brand: BrandSpec, *bands: tuple[float, float, float, float]) -> None:
    """Paint only the given parts (left, bottom, width, height) of the brand sheet."""
    master = _MASTER_ART.get(brand.key)
    if not master:
        return
    page_width, page_height = brand.page_size
    canvas.saveState()
    clip = canvas.beginPath()
    for left, bottom, width, height in bands:
        clip.rect(page_width * left, page_height * bottom, page_width * width, page_height * height)
    canvas.clipPath(clip, stroke=0, fill=0)
    canvas.drawImage(ImageReader(io.BytesIO(master)), 0, 0, width=page_width, height=page_height)
    canvas.restoreState()


def _draw_issuer(canvas: Any, brand: BrandSpec, issuer: Mapping[str, Any]) -> None:
    """Company details at the top right, wrapped so an address is never cut."""
    regular, bold = _register_fonts(brand)
    page_width, page_height = brand.page_size
    small = brand.page_size == A5
    color = _HOLLA_CYAN if brand.key == "hollawall" else brand.muted
    width = page_width * (.31 if small else .45)
    values = [str(issuer[field]) for field in ("legal_name", "address", "phone", "email") if issuer.get(field)]
    size = 6.6 if small else 9.0
    while True:
        block = [
            Paragraph(escape(value), _style("issuer", regular if index else bold, size, color if index or small else brand.ink, leading=1.42, align=TA_RIGHT))
            for index, value in enumerate(values)
        ]
        heights = [item.wrap(width, page_height)[1] for item in block]
        if sum(heights) <= brand.top_margin - 9 * mm or size < 4:
            break
        size *= .93
    top = page_height - (7 * mm if small else 12 * mm)
    for item, height in zip(block, heights):
        top -= height
        item.drawOn(canvas, page_width - brand.right_margin - width, top)


def _draw_brand_page(canvas: Any, snapshot: Mapping[str, Any], brand: BrandSpec, logo_path: str | Path | None) -> None:
    page_width, page_height = brand.page_size
    regular, bold = _register_fonts(brand)
    issuer = _mapping(snapshot.get("issuer"))
    canvas.saveState()
    canvas.setFillColor(brand.paper)
    canvas.rect(0, 0, page_width, page_height, fill=1, stroke=0)
    if brand.key == "hojja":
        canvas.setFillColor(_HOJJA_PANEL)
        canvas.rect(
            brand.left_margin - 6 * mm, brand.bottom_margin - 5 * mm,
            _content_width(brand) + 12 * mm, page_height - brand.top_margin - brand.bottom_margin + 11 * mm, fill=1, stroke=0,
        )
        if logo_path is not None:
            _draw_art(canvas, brand, (.66, .90, .25, .07), (.1, 0, .4, .13))
            canvas.setFillColor(brand.paper)
            canvas.rect(page_width * .185, page_height * .035, page_width * .4, page_height * .026, fill=1, stroke=0)
            _draw_text(canvas, regular, 11.5, brand.ink, page_width * .188, page_height * .0445, issuer.get("phone"), page_width * .4)
        canvas.setStrokeColor(_HOJJA_INK)
        canvas.setLineWidth(.55)
        canvas.line(15.5 * mm, 0, 15.5 * mm, page_height)
        canvas.line(0, page_height * .1378, page_width, page_height * .1378)
    elif logo_path is not None:
        if brand.key == "hollawall":
            _draw_art(canvas, brand, (0, .835, .64, .165), (0, 0, .3, .105))
        else:
            _draw_art(canvas, brand, (0, .88, .4, .12))
    if brand.key != "hojja":
        _draw_issuer(canvas, brand, issuer)
    watermark = _STATUS_WATERMARKS.get(str(_mapping(snapshot.get("document")).get("status") or "draft").lower())
    if watermark:
        canvas.saveState()
        canvas.setFillColor(colors.Color(.45, .48, .52, alpha=.13))
        canvas.setFont(bold, 92 if brand.page_size == A4 else 62)
        canvas.translate(page_width / 2, page_height * .42)
        canvas.rotate(35)
        canvas.drawCentredString(0, 0, watermark)
        canvas.restoreState()
    canvas.restoreState()


class _NumberedCanvas(pdfcanvas.Canvas):
    """Write "Halaman x / y" once the number of pages is known."""

    footer: tuple[BrandSpec, str]

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._pages: list[dict[str, Any]] = []

    def showPage(self) -> None:
        self._pages.append(dict(self.__dict__))
        self._startPage()

    def save(self) -> None:
        brand, reference = self.footer
        regular, _ = _register_fonts(brand)
        total = len(self._pages)
        right = brand.page_size[0] - brand.right_margin
        for page in self._pages:
            self.__dict__.update(page)
            label = f"{reference}  ·  Halaman {self._pageNumber} / {total}" if total > 1 else reference
            _draw_text(self, regular, brand.footer_size, brand.muted, right, brand.footer_y, label, _content_width(brand) * .62, right=True)
            super().showPage()
        super().save()


def render_project_document_pdf(
    snapshot: Mapping[str, Any],
    *,
    logo_path: str | Path | None = _DEFAULT_LOGO,
) -> bytes:
    """Render deterministic branded PDF bytes from one canonical snapshot."""

    if not isinstance(snapshot, Mapping):
        raise TypeError("snapshot must be a mapping")
    brand = _brand_for(snapshot)
    document = _mapping(snapshot.get("document"))
    title = _document_title(snapshot)
    reference = _text(document.get("official_number"), f"{title} draf")
    target = io.BytesIO()
    pdf = BaseDocTemplate(
        target,
        pagesize=brand.page_size,
        leftMargin=brand.left_margin,
        rightMargin=brand.right_margin,
        topMargin=brand.top_margin,
        bottomMargin=brand.bottom_margin,
        title=f"{title} {_text(document.get('official_number'), 'draf')}",
        author=brand.identity,
        creator=RENDERER_VERSION,
        subject=title,
        invariant=1,
        pageCompression=1,
    )
    frame = Frame(
        pdf.leftMargin, pdf.bottomMargin, pdf.width, pdf.height,
        id="content", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0,
    )
    pdf.addPageTemplates([PageTemplate(
        id=brand.key, frames=[frame], onPage=lambda canvas, _doc: _draw_brand_page(canvas, snapshot, brand, logo_path),
    )])
    canvas_class = type("_BrandCanvas", (_NumberedCanvas,), {"footer": (brand, reference)})
    pdf.build(_story(snapshot, brand, logo_path), canvasmaker=canvas_class)
    return target.getvalue()


def render_project_document_artifact(snapshot: Mapping[str, Any]) -> tuple[bytes, str]:
    """Repository renderer adapter returning exact bytes and renderer version."""

    return render_project_document_pdf(snapshot), RENDERER_VERSION
