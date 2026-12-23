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
from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY, TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4, A5
from reportlab.lib.styles import ParagraphStyle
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
    NextPageTemplate,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)

from services.commercial_document_policy import commercial_policy

RENDERER_VERSION = "branded-commercial-v10"
MAX_PROJECT_IMAGE_URL_CHARS = 196_608
MAX_PROJECT_IMAGE_BYTES = 144 * 1024
MAX_PROJECT_IMAGE_PIXELS = 16_000_000
PROJECT_IMAGE_PREFIXES = {
    "data:image/png;base64,": "PNG",
    "data:image/jpeg;base64,": "JPEG",
}

_ASSET_DIR = Path(__file__).resolve().parents[1] / "assets/project-documents"
_DEFAULT_LOGO = _ASSET_DIR / "hollawall-logo.png"
_HOLLAWALL_SIGNOFF = _ASSET_DIR / "hollawall-signoff.png"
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
_HOLLAWALL_SIGNOFF_DATA = _trimmed_png(_HOLLAWALL_SIGNOFF)
_HOLLAWALL_WAVE = _ASSET_DIR / "hollawall-footer-art.png"
_HOLLAWALL_WAVE_DATA = _HOLLAWALL_WAVE.read_bytes() if _HOLLAWALL_WAVE.is_file() else b""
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
_DISCOUNT = colors.HexColor("#E81E25")

_STATUS_WATERMARKS = {
    "draft": "DRAF",
    "void": "BATAL",
    "superseded": "DIGANTI",
}


@dataclass(frozen=True)
class BrandSpec:
    """Measurements taken from the brand's own Canva sheet, in points."""

    key: str
    identity: str
    page_size: tuple[float, float]
    left: float
    right: float
    top: float
    later_top: float
    bottom: float
    ink: Any
    paper: Any
    band: Any
    band_ink: Any
    line: Any
    fonts: Mapping[str, str]
    meta_size: float
    meta_pitch: float
    cell_size: float
    title_size: float
    head_height: float
    inset: float
    image: tuple[float, float]
    image_left: float
    footer_y: float
    footer_size: float


_HANKEN = {
    "regular": "HankenGroteskSpaced-Regular", "bold": "HankenGroteskSpaced-Bold",
    "italic": "HankenGroteskSpaced-Italic", "title": "HankenGroteskSpaced-Bold",
}
_TEXTURIN_INK = colors.HexColor("#3D3B3A")
_TEXTURIN_BAND = colors.HexColor("#E3DCD4")
_HOJJA_INK = colors.HexColor("#897B65")
_HOJJA_PAPER = colors.HexColor("#E5E1D8")


def _texturin_spec(key: str, identity: str) -> BrandSpec:
    return BrandSpec(
        key, identity, A4, left=36.4, right=36, top=120.5, later_top=119, bottom=30,
        ink=_TEXTURIN_INK, paper=colors.white, band=_TEXTURIN_BAND, band_ink=_TEXTURIN_INK, line=_TEXTURIN_BAND,
        fonts=_HANKEN, meta_size=10.57, meta_pitch=18.8, cell_size=10.57, title_size=23.25, head_height=29.3,
        inset=5.4, image=(172, 116), image_left=45.6, footer_y=12, footer_size=7.5,
    )


_BRANDS = {
    "hollawall": BrandSpec(
        "hollawall", "Hollawall Mural Studio", A5, left=29.2, right=29.2, top=100, later_top=106, bottom=64,
        ink=colors.HexColor("#1A1A1A"), paper=colors.white, band=colors.HexColor("#F5F5F5"),
        band_ink=colors.HexColor("#1A1A1A"), line=colors.black,
        fonts={"regular": "Roboto-Regular", "bold": "Roboto-Bold", "italic": "Roboto-Italic", "title": "Jost-Bold"},
        meta_size=7.69, meta_pitch=11.6, cell_size=7, title_size=16.6, head_height=26,
        inset=2.5, image=(246, 56), image_left=26.1, footer_y=14, footer_size=6,
    ),
    "hojja": BrandSpec(
        "hojja", "HOJJA ArtHouse", A4, left=80.8, right=65, top=65, later_top=100, bottom=124,
        ink=_HOJJA_INK, paper=_HOJJA_PAPER, band=colors.HexColor("#768276"), band_ink=_HOJJA_PAPER, line=_HOJJA_INK,
        fonts={
            "regular": "OpenSauceOne-Regular", "bold": "OpenSauceOne-Bold", "italic": "OpenSauceOne-Italic",
            "title": "OpenSauceOneTight-SemiBold", "tight": "OpenSauceOneTight-Regular",
        },
        meta_size=12, meta_pitch=23.6, cell_size=11, title_size=28, head_height=42.2,
        inset=5.7, image=(168, 122), image_left=7.5, footer_y=24, footer_size=7.5,
    ),
    "texturin": _texturin_spec("texturin", "texturin decorative finishes"),
    "texturin-surabaya": _texturin_spec("texturin-surabaya", "texturin Surabaya · decorative finishes"),
    "texturin-bali": _texturin_spec("texturin-bali", "texturin Bali · decorative finishes"),
}


def _is_texturin(brand: BrandSpec) -> bool:
    return brand.key.startswith("texturin")


def _font(brand: BrandSpec, role: str) -> str:
    fallback = {"bold": "Helvetica-Bold", "title": "Helvetica-Bold", "italic": "Helvetica-Oblique"}.get(role, "Helvetica")
    return _font_named(brand.fonts.get(role) or brand.fonts["regular"], fallback)


def _font_named(name: str, fallback: str = "Helvetica") -> str:
    if name in pdfmetrics.getRegisteredFontNames():
        return name
    path = _ASSET_DIR / f"{name}.ttf"
    if not path.is_file():
        return fallback
    pdfmetrics.registerFont(TTFont(name, str(path)))
    return name


def _mapping(value: Any) -> dict[str, Any]:
    return dict(value) if isinstance(value, Mapping) else {}


def _text(value: Any, fallback: str = "—") -> str:
    cleaned = str(value or "").strip()
    return cleaned or fallback


_MONTHS = (
    "", "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
)


def _date_label(value: Any, brand: BrandSpec) -> str:
    """Each brand writes its dates its own way."""
    cleaned = str(value or "").strip()
    if not cleaned:
        return "—"
    try:
        parsed = date.fromisoformat(cleaned)
    except ValueError:
        return cleaned
    if brand.key == "hollawall":
        return f"{_MONTHS[parsed.month]} {parsed.day} {parsed.year}"
    return parsed.strftime("%d/%m/%Y" if brand.key == "hojja" else "%d.%m.%Y")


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


def _style(name: str, font: str, size: float, color: Any, *, leading: float = 1.25, align: int = TA_LEFT) -> ParagraphStyle:
    return ParagraphStyle(
        name, fontName=font, fontSize=size, leading=size * leading, textColor=color, alignment=align,
    )


def _styles(brand: BrandSpec) -> dict[str, ParagraphStyle]:
    regular, bold, italic = (_font(brand, role) for role in ("regular", "bold", "italic"))
    tight = _font(brand, "tight")
    size, meta, ink = brand.cell_size, brand.meta_size, brand.ink
    texturin, hojja, hollawall = _is_texturin(brand), brand.key == "hojja", brand.key == "hollawall"
    head = 10 if hojja else 7.99 if hollawall else size
    total = 6.56 if hollawall else size
    bar = 10 if hojja else total
    label = "title" if hojja else "regular" if hollawall else "bold"
    terms = tight if hojja else italic if texturin else regular
    terms_size = 10 if hojja else 10.26 if texturin else 7
    terms_leading = 1.35 if hojja else 1.388 if texturin else 1.17
    return {
        "title": _style("title", _font(brand, "title"), brand.title_size, ink, leading=1.2),
        "label": _style("label", _font(brand, label), meta, ink),
        "value": _style("value", regular, meta, ink),
        "fact": _style("fact", bold if texturin else regular, meta, ink, align=TA_RIGHT),
        "fact_value": _style("fact_value", regular, meta, ink, align=TA_LEFT if texturin else TA_RIGHT),
        "head": _style("head", bold, head, brand.band_ink),
        "head_center": _style("head_center", bold, head, brand.band_ink, align=TA_CENTER),
        "body": _style("body", regular, size, ink),
        "number": _style("number", bold if hollawall else regular, size, ink),
        "center": _style("center", regular, size, ink, align=TA_CENTER),
        "right": _style("right", regular, size, ink, leading=1.39 if hojja else 1.25, align=TA_RIGHT),
        "discount": _style("discount", regular, size * .9, _DISCOUNT),
        "italic": _style("italic", italic, size, ink),
        "sum": _style("sum", regular, total, ink, align=TA_RIGHT),
        "sum_discount": _style("sum_discount", regular, total, _DISCOUNT, align=TA_RIGHT),
        "bar": _style("bar", bold, bar, brand.band_ink, align=TA_RIGHT),
        "section": _style("section", _font(brand, "title") if hojja else bold, 10 if hojja else 7.99, ink),
        "terms": _style("terms", terms, terms_size, ink, leading=terms_leading, align=TA_JUSTIFY if texturin else TA_LEFT),
        "bank": _style("bank", regular if texturin else bold, 10.7 if texturin else terms_size, ink, leading=1.34 if texturin else terms_leading),
        "sign": _style("sign", regular, 7.99 if hollawall else size, ink, align=TA_CENTER),
        "sign_right": _style("sign_right", regular, 7.99 if hollawall else size, ink, align=TA_RIGHT),
        "sign_bold": _style("sign_bold", bold, 7.99 if hollawall else size, ink, align=TA_CENTER),
        "amount": _style("amount", bold, size * 1.9, brand.band_ink, leading=1.2),
        "spoken": _style("spoken", regular, size, brand.band_ink),
    }


def _content_width(brand: BrandSpec) -> float:
    return brand.page_size[0] - brand.left - brand.right


def _collapsed(start: tuple[int, int], stop: tuple[int, int]) -> list[tuple]:
    """An empty cell otherwise claims a line of default text and pushes its row apart."""
    return [("FONTSIZE", start, stop, .1), ("LEADING", start, stop, .1)]


def _plain_table(rows: list[list[Any]], widths: list[float], *commands: tuple, heights: list[float | None] | None = None) -> Table:
    table = Table(rows, colWidths=widths, rowHeights=heights, hAlign="LEFT")
    table.setStyle(TableStyle([
        *_collapsed((0, 0), (-1, -1)),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        *commands,
    ]))
    return table


def _text_width(style: ParagraphStyle, value: str) -> float:
    return pdfmetrics.stringWidth(value, style.fontName, style.fontSize)


def _payer(snapshot: Mapping[str, Any]) -> str:
    project = _mapping(snapshot.get("project"))
    company = str(project.get("client_company") or "").strip()
    person = str(project.get("client_name") or "").strip()
    if company and person and _normalize_identity(company) != _normalize_identity(person):
        return f"{company} ({person})"
    return company or person


def _facts(snapshot: Mapping[str, Any], brand: BrandSpec) -> list[tuple[str, str]]:
    document = _mapping(snapshot.get("document"))
    kind = _document_type(snapshot)
    number = _text(document.get("official_number"), "Draf")
    issued = _date_label(document.get("issue_date"), brand)
    due = _date_label(document["due_date"], brand) if kind == "invoice" and document.get("due_date") else ""
    if brand.key == "hollawall":
        facts = [("Tanggal  :", issued), ("Letter No. :", number), ("Jatuh tempo  :", due)]
    elif brand.key == "hojja":
        facts = [("Date:", issued), ("Letter ID:", number), ("Due date:", due)]
    else:
        name = {"quotation": "QUOTATION NO:", "sales_order": "ORDER NO:", "receipt": "RECEIPT NO:"}.get(kind, "INVOICE NO:")
        facts = [(name, number), ("DATE:", issued), ("DUE DATE:", due)]
    return [fact for fact in facts if fact[1]]


def _heading(snapshot: Mapping[str, Any], brand: BrandSpec, styles: Mapping[str, ParagraphStyle]) -> list[Flowable]:
    """The title, who it is for on the left, and number and date on the right."""
    width = _content_width(brand)
    facts = _facts(snapshot, brand)
    gap = 13
    label_width = max(_text_width(styles["fact"], label) for label, _ in facts) + gap + 1
    joined = not _is_texturin(brand)  # Texturin sets label and value in two columns.
    if joined:
        label_width = 0
    name = _font(brand, "bold" if brand.key == "hojja" else "regular")
    space = " " if brand.key == "hojja" else "&nbsp; "
    value_style = styles["fact_value"]
    limit = width * .56 - label_width
    longest = max(
        _text_width(value_style, value) + (pdfmetrics.stringWidth(f"{label}  ", name, value_style.fontSize) if joined else 0)
        for label, value in facts
    )
    if longest > limit:
        # A long number is set smaller before it is allowed to wrap.
        scale = max(limit / longest, .72)
        value_style = ParagraphStyle("fact_value_small", parent=value_style, fontSize=value_style.fontSize * scale)
        longest = limit
    value_width = max(longest + 2, 0 if joined else 73)
    pitch = [("BOTTOMPADDING", (0, 0), (-1, -1), brand.meta_pitch - brand.meta_size * 1.25)]
    cells = [
        [Paragraph(f'<font name="{name}">{label}</font>{space}{escape(value)}', value_style)] if joined
        else [Paragraph(label, styles["fact"]), Paragraph(_paragraph_text(value), value_style)]
        for label, value in facts
    ]
    right = _plain_table(cells, [value_width] if joined else [label_width, value_width], *pitch, *([] if joined else [("RIGHTPADDING", (0, 0), (0, -1), gap)]))
    right_width = label_width + value_width
    edge = 13 if brand.key == "hollawall" else 0
    left_width = width - right_width - brand.inset - edge
    left: Any = ""
    if _document_type(snapshot) != "receipt":
        project = _mapping(snapshot.get("project"))
        names = ("TO", "PROJECT") if _is_texturin(brand) else ("To", "Project")
        name_width = 56.6 if _is_texturin(brand) else 26.1 if brand.key == "hollawall" else 67
        colon = "" if brand.key == "hojja" else ": "
        left = _plain_table(
            [
                [Paragraph(names[0], styles["label"]), Paragraph(colon + _paragraph_text(_payer(snapshot)), styles["value"])],
                [Paragraph(names[1], styles["label"]), Paragraph(colon + _paragraph_text(project.get("name")), styles["value"])],
            ],
            [name_width, left_width - name_width - 10], *pitch,
        )
    title = Paragraph(_document_title(snapshot), styles["title"])
    inset = _plain_table([[title]], [width], ("LEFTPADDING", (0, 0), (-1, -1), brand.inset - (1.4 if _is_texturin(brand) else 0)))
    meta = _plain_table([[left, right, ""]], [left_width + brand.inset, right_width, edge], ("LEFTPADDING", (0, 0), (0, 0), brand.inset))
    before, after = {"hollawall": (10.4, 1.6), "hojja": (20.8, 14)}.get(brand.key, (9.6, 2.2))
    if _is_texturin(brand) and not _is_offer(snapshot):
        after = 18
        inset = _plain_table([[inset]], [width], ("TOPPADDING", (0, 0), (-1, -1), 11.7))
    return [inset, Spacer(1, before), meta, Spacer(1, after)]


def _dimensions(line: Mapping[str, Any]) -> str:
    meta = _mapping(line.get("commercial_meta"))
    if not (meta.get("width") and meta.get("height")):
        return ""
    return f" ({_decimal_label(meta['width'])} x {_decimal_label(meta['height'])} {_text(meta.get('dimension_unit'), 'm')})"


def _item_details(line: Mapping[str, Any], styles: Mapping[str, ParagraphStyle]) -> list[Flowable]:
    description = _paragraph_text(line.get("description")) + escape(_dimensions(line))
    result: list[Flowable] = [Paragraph(description, styles["body"])]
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


def _image_flowable(snapshot: Mapping[str, Any], brand: BrandSpec, height: float) -> Flowable | None:
    document = _mapping(snapshot.get("document"))
    project = _mapping(snapshot.get("project"))
    stream = _project_image_stream(
        document.get("project_image_url") or project.get("project_image_url") or project.get("image_url")
    )
    if stream is None or _document_type(snapshot) == "receipt":
        return None
    image = Image(stream, width=brand.image[0], height=min(height, brand.image[1]), kind="proportional")
    image.hAlign = "LEFT"
    return image


_INSTALMENT = re.compile(r"(DP|Uang muka|Termin \d+|Pelunasan|Sisa tagihan)\b", re.IGNORECASE)


@dataclass(frozen=True)
class _Bill:
    """What the sheet lists and what it asks for."""

    lines: list[dict[str, Any]]
    totals: dict[str, Any]
    tax_percent: Any
    percent: int
    instalment: str
    amount: int


def _bill(snapshot: Mapping[str, Any], brand: BrandSpec) -> _Bill:
    document = _mapping(snapshot.get("document"))
    lines = [_mapping(value) for value in snapshot.get("lines") or []]
    totals = _mapping(snapshot.get("totals"))
    amount = int(totals.get("total") or 0)
    plain = _Bill(lines, totals, document.get("tax_percent"), _deposit_percent(document, brand), "", amount)
    agreement = _mapping(snapshot.get("agreement"))
    if (
        _document_type(snapshot) != "invoice" or not agreement.get("lines") or len(lines) != 1
        or _decimal_label(lines[0].get("quantity")) != "1" or int(lines[0].get("line_discount") or 0)
        or int(totals.get("document_discount") or 0) or int(totals.get("tax") or 0)
    ):
        return plain
    match = _INSTALMENT.match(str(lines[0].get("description") or "").strip())
    if not match:
        return plain  # A bill worded by hand is printed as it was written.
    label = match.group(1)
    agreed = _mapping(agreement.get("totals"))
    percent = _deposit_percent(agreement, brand)
    if label.lower() in {"dp", "uang muka"}:
        label = commercial_policy(brand.key)["labels"]["deposit"]
        if (int(agreed.get("total") or 0) * percent + 50) // 100 == amount:
            label = f"{label} {percent}%"
        else:
            percent = 0
    else:
        percent = 0
    return _Bill([_mapping(value) for value in agreement["lines"]], agreed, agreement.get("tax_percent"), percent, label, amount)


def _deposit_percent(document: Mapping[str, Any], brand: BrandSpec) -> int:
    value = document.get("deposit_percent")
    if value is None:
        value = commercial_policy(brand.key).get("default_deposit_percent")
    return int(float(value or 0))


def _summary(snapshot: Mapping[str, Any], brand: BrandSpec, bill: _Bill) -> tuple[list[tuple[str, str, str]], tuple[str, str]]:
    """The quiet rows above the bar, and the bar itself."""
    totals = bill.totals
    total = _idr(totals.get("total"))
    discount, tax = int(totals.get("document_discount") or 0), int(totals.get("tax") or 0)
    rows: list[tuple[str, str, str]] = []
    if discount or tax:
        rows.append(("sum", "Subtotal", _idr(totals.get("subtotal"))))
    if discount:
        rows.append(("sum_discount", "Diskon", _idr(-discount)))
    if tax:
        rows.append(("sum", f"Pajak {_decimal_label(bill.tax_percent)}%" if bill.tax_percent else "Pajak", _idr(tax)))
    label = "TOTAL" if brand.key == "hollawall" else "Total"
    if bill.instalment:
        if brand.key != "hojja" or rows or len(bill.lines) > 1:
            rows.append(("sum", label, total))
        if brand.key == "hojja":
            rows.append(("italic", bill.instalment, _idr(bill.amount)))
            short = "DP" if bill.instalment.startswith("Down Payment") else bill.instalment
            return rows, (f"Total {short}", _idr(bill.amount))
        return rows, (bill.instalment, _idr(bill.amount))
    if _is_offer(snapshot) and bill.percent and not _is_texturin(brand):
        name = f"{commercial_policy(brand.key)['labels']['deposit']} {bill.percent}%"
        deposit = _idr((int(totals.get("total") or 0) * bill.percent + 50) // 100)
        if brand.key == "hojja":
            return [*rows, ("italic", name, deposit)], (label, total)
        return [*rows, ("sum", label, total)], (name, deposit)
    return rows, (label, total)


def _validity_days(snapshot: Mapping[str, Any], brand: BrandSpec) -> int:
    document = _mapping(snapshot.get("document"))
    try:
        days = (date.fromisoformat(str(document["valid_until"])) - date.fromisoformat(str(document["issue_date"]))).days
    except (KeyError, ValueError):
        days = int(_mapping(snapshot.get("agreement")).get("valid_days") or 0)
    return days if days > 0 else int(commercial_policy(brand.key)["default_validity_days"])


def _terms(snapshot: Mapping[str, Any], brand: BrandSpec, bill: _Bill) -> list[str]:
    """The brand's own standing terms, filled in for this document."""
    policy = commercial_policy(brand.key)["terms"]
    offered = _is_offer(snapshot) or (brand.key == "hollawall" and bill.instalment and bill.percent)
    days = _validity_days(snapshot, brand)
    validity = f"{days // 7} minggu" if days % 7 == 0 else f"{days} hari"
    return [
        value.format(percent=bill.percent, days=days, validity=validity)
        for value in [*(policy["offer"] if offered else []), *policy["always"]]
    ]


def _extra_terms(snapshot: Mapping[str, Any]) -> list[str]:
    document = _mapping(snapshot.get("document"))
    return [str(document[field]).strip() for field in ("payment_terms", "notes") if str(document.get(field) or "").strip()]


def _bank_lines(snapshot: Mapping[str, Any], brand: BrandSpec) -> list[str]:
    bank = _mapping(_mapping(snapshot.get("issuer")).get("bank_details"))
    if not bank or _document_type(snapshot) == "receipt":
        return []
    name, number, holder = (_paragraph_text(bank.get(field)) for field in ("bank", "account_number", "account_name"))
    if _is_texturin(brand):
        prefix = "" if name.lower().startswith("bank") else "Bank "
        return [
            f'<font name="{_font(brand, "bold")}">BANK DETAILS</font> {prefix}{name}',
            f"Account Name: {holder}", f"Account No.: {number}",
        ]
    return [f"{name} Account No. {number} {'an' if brand.key == 'hojja' else 'an.'} {holder}"]


class _Tile(Flowable):
    """Hollawall's cyan square beside a section name."""

    def __init__(self, size: float) -> None:
        super().__init__()
        self.width = self.height = size

    def draw(self) -> None:
        self.canv.setFillColor(_HOLLA_CYAN)
        self.canv.roundRect(0, 0, self.width, self.height, 2.4, fill=1, stroke=0)


class _Bullet(Flowable):
    def __init__(self, color: Any) -> None:
        super().__init__()
        self.width, self.height, self.color = 3, 10, color

    def draw(self) -> None:
        self.canv.setFillColor(self.color)
        self.canv.circle(1.5, 3.4, 1.5, fill=1, stroke=0)


class _SignOff(Flowable):
    """Stands at the foot of the page it lands on, as on the printed sheet.

    ``sink`` is how far it reaches below the text area into the page margin.
    """

    def __init__(self, content: Flowable, foot: float, sink: float) -> None:
        super().__init__()
        self.content, self.foot, self.sink = content, foot, sink

    def wrap(self, width: float, height: float) -> tuple[float, float]:
        _, needed = self.content.wrap(width, height)
        return width, max(needed - self.sink, 0)

    def draw(self) -> None:
        _, current = self.canv.absolutePosition(0, 0)
        self.content.drawOn(self.canv, 0, self.foot - self.sink - current)


def _sign_off(
    snapshot: Mapping[str, Any],
    brand: BrandSpec,
    styles: Mapping[str, ParagraphStyle],
    logo_path: str | Path | None,
) -> Flowable | None:
    document = _mapping(snapshot.get("document"))
    prepared = str(document.get("prepared_by") or "").strip()
    client = str(document.get("client_signatory") or "").strip()
    width = _content_width(brand)
    small = brand.page_size == A5
    ours: list[Flowable] = []
    column = 104 if small else 130
    if _is_texturin(brand):
        column = 94
        if logo_path is not None and _TEXTURIN_SIGNOFF_DATA:
            ours = [Image(io.BytesIO(_TEXTURIN_SIGNOFF_DATA), width=86.8, height=62.3, kind="proportional")]
        else:
            ours = [Paragraph("THANK YOU", styles["sign_bold"])]
    elif brand.key == "hollawall":
        ours = [Paragraph("Best regards and thankyou,", styles["sign_right"]), Spacer(1, 3)]
        if logo_path is not None and _HOLLAWALL_SIGNOFF_DATA:
            ours.append(Image(io.BytesIO(_HOLLAWALL_SIGNOFF_DATA), width=79.6, height=31.9, kind="proportional"))
        else:
            ours.append(Paragraph(brand.identity, styles["sign_right"]))
    elif prepared or client or _document_type(snapshot) == "receipt":
        ours = [Paragraph("Hormat kami", styles["sign"]), Spacer(1, 40)]
        if not prepared:
            ours.append(Paragraph(brand.identity, styles["sign_bold"]))
    for item in ours:
        item.hAlign = "RIGHT" if small else "CENTER"
    if prepared:
        ours.append(Paragraph(_paragraph_text(prepared), styles["sign_bold"]))
    theirs: list[Flowable] = []
    if client:
        theirs = [Paragraph("Disetujui", styles["sign"]), Spacer(1, 26 if small else 40), Paragraph(_paragraph_text(client), styles["sign_bold"])]
    bank = _bank_lines(snapshot, brand) if _is_texturin(brand) and _is_offer(snapshot) else []
    if not (ours or theirs or bank):
        return None
    side = 110 if theirs else 0
    edge = 7 if small else 0
    content = _plain_table(
        [[[Paragraph(value, styles["bank"]) for value in bank] or "", theirs or "", ours or "", ""]],
        [width - column - side - edge, side, column, edge], ("VALIGN", (0, 0), (-1, -1), "BOTTOM"), ("ALIGN", (2, 0), (2, 0), "RIGHT" if small else "CENTER"),
    )
    return _SignOff(content, brand.bottom, 28 if brand.key == "hollawall" else 0)


def _height(flowables: list[Flowable], width: float) -> float:
    return sum(item.wrap(width, 10**6)[1] for item in flowables)


@dataclass(frozen=True)
class _Column:
    key: str
    label: str
    width: float
    align: str = "left"
    left: float = 2
    right: float = 2


def _item_columns(snapshot: Mapping[str, Any], brand: BrandSpec, lines: list[dict[str, Any]]) -> list[_Column]:
    labels = commercial_policy(brand.key)["labels"]
    area = bool(lines) and {_unit(line) for line in lines} == {"m²"}
    # One sum of money: quantity and price would only repeat it.
    simple = _document_type(snapshot) == "invoice" and all(
        _decimal_label(line.get("quantity")) == "1" and not int(line.get("line_discount") or 0)
        and not _mapping(line.get("commercial_meta")).get("pricing_mode") for line in lines
    )
    quantity = labels["quantity"] if _is_offer(snapshot) else labels.get("invoice_quantity", labels["quantity"])
    if brand.key == "hojja":
        columns = [
            _Column("description", labels["description"], 222, left=8, right=6),
            _Column("quantity", quantity, 140, "center", 34, 0),
            _Column("total", labels["line_total"], 87.4, "right", 4, 9),
        ]
    elif brand.key == "hollawall":
        columns = [
            _Column("number", "", 25.3, left=7.7, right=0),
            _Column("description", labels["description"], 134, left=5, right=4),
            _Column("quantity", quantity if area else "QTY", 66, "center"),
            _Column("price", labels["unit_price"] if area else "HARGA", 63, "center"),
            _Column("total", labels["line_total"], 72.6, "right", 2, 16),
        ]
    else:
        columns = [
            _Column("number", "NO.", 40.6, left=10, right=0),
            _Column("description", labels["description"], 190, left=5, right=6),
            _Column("price", labels["unit_price"], 92, "center"),
            _Column("quantity", quantity if area else "QTY", 96, "center"),
            _Column("total", labels["line_total"], 104, "right", 4, 8),
        ]
    return [column for column in columns if not simple or column.key not in {"price", "quantity"}]


def _cell_text(line: Mapping[str, Any], key: str, brand: BrandSpec) -> str:
    return {"quantity": _quantity_label(line, brand), "price": _idr(line.get("unit_price")), "total": _idr(line.get("line_total"))}[key]


def _former_price(line: Mapping[str, Any], key: str, brand: BrandSpec) -> str:
    """The crossed-out price, shown where the brand shows its price."""
    original = int(_mapping(line.get("commercial_meta")).get("original_price") or 0)
    if not original or original == int(line.get("unit_price") or 0) or key != ("total" if brand.key == "hojja" else "price"):
        return ""
    return _idr(original * int(line.get("unit_price") and int(line.get("line_gross") or line.get("line_total") or 0) // int(line["unit_price"]) or 1) if key == "total" else original)


def _column_widths(columns: list[_Column], lines: list[dict[str, Any]], brand: BrandSpec, styles: Mapping[str, ParagraphStyle], last: float) -> list[float]:
    widths = []
    for column in columns:
        needed = column.width
        if column.key in {"quantity", "price", "total"}:
            texts = [_cell_text(line, column.key, brand) for line in lines] + [_former_price(line, column.key, brand) for line in lines]
            needed = max([needed, *(_text_width(styles["body"], text) + column.left + column.right + 1 for text in texts)])
        if column.key == "quantity":
            needed = min(needed, _content_width(brand) * .3)
        widths.append(max(needed, last) if column.key == "total" else needed)
    index = next(index for index, column in enumerate(columns) if column.key == "description")
    widths[index] += _content_width(brand) - sum(widths)
    minimum = _content_width(brand) * .26
    for other, column in enumerate(columns):
        # Give up the air around short values before squeezing the description.
        if widths[index] < minimum and column.key == "quantity":
            tight = max(_text_width(styles["body"], _cell_text(line, column.key, brand)) for line in lines) + 6
            spare = max(min(widths[other] - max(tight, _text_width(styles["head"], column.label) + 5), minimum - widths[index]), 0)
            widths[other] -= spare
            widths[index] += spare
    return widths


def _totals_block(brand: BrandSpec, styles: Mapping[str, ParagraphStyle], widths: list[float], rows: list[tuple[str, str, str]], bar: tuple[str, str]) -> list[Flowable]:
    width = _content_width(brand)
    if brand.key == "hojja":
        value = widths[-1]
        label = max(139.4, _text_width(styles["bar"], f"{bar[0]}   :") + 24)
        return [_plain_table(
            [["", "", ""], ["", Paragraph(f"{escape(bar[0])}&nbsp;&nbsp; :", styles["bar"]), Paragraph(escape(bar[1]), styles["bar"])], ["", "", ""]],
            [width - value - label, label, value],
            ("LINEABOVE", (0, 0), (-1, 0), .75, brand.line), ("LINEBELOW", (0, 2), (-1, 2), .75, brand.line),
            ("BACKGROUND", (1, 1), (2, 1), brand.band), ("LINEBEFORE", (2, 0), (2, -1), .75, brand.line),
            ("RIGHTPADDING", (1, 1), (1, 1), 13), ("RIGHTPADDING", (2, 1), (2, 1), 11.5), ("VALIGN", (0, 1), (-1, 1), "MIDDLE"),
            heights=[8.2, 21.2, 6.8],
        )]
    values = [*(row[2] for row in rows), bar[1]]
    pad, edge, gap = (7.3, 5.8, 7) if brand.key == "hollawall" else (7, 0, 20)
    value_width = max(max(_text_width(styles["bar"], value) for value in values) + pad + gap, 61 if brand.key == "hollawall" else 114)
    label_width = max(max(_text_width(styles["bar"], label) for _, label, _ in [*rows, ("", *bar)]) + 6, 64.9 if brand.key == "hollawall" else 90)
    cells = [["", Paragraph(escape(label), styles[kind]), Paragraph(escape(value), styles[kind]), ""] for kind, label, value in rows]
    cells.append(["", Paragraph(escape(bar[0]), styles["bar"]), Paragraph(escape(bar[1]), styles["bar"]), ""])
    columns = [width - label_width - value_width - edge, label_width, value_width, edge]
    last = len(rows)
    if brand.key == "hollawall":
        table = _plain_table(
            [["", "", "", ""], *cells, ["", "", "", ""]], columns,
            ("LINEABOVE", (0, 0), (-1, 0), .75, brand.line), ("LINEBELOW", (0, -1), (-1, -1), .75, brand.line),
            ("BACKGROUND", (1, last + 1), (2, last + 1), brand.band), ("RIGHTPADDING", (2, 0), (2, -1), pad),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), heights=[2.4, *[10.25] * last, 16.5, 2.6],
        )
        return [table]
    # Texturin frames its total between two thick rules.
    strip = lambda height: _plain_table([[""]], [width], ("BACKGROUND", (0, 0), (-1, -1), brand.line), heights=[height])
    table = _plain_table(
        cells, columns, ("BACKGROUND", (0, last), (-1, last), brand.band), ("RIGHTPADDING", (2, 0), (2, -1), pad),
        ("LINEABOVE", (0, last), (-1, last), .5, colors.HexColor("#B9B4AF")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), heights=[*[16] * last, 32],
    )
    return [strip(3), Spacer(1, 4 if rows else 5), table, Spacer(1, 3.5 if rows else 5), strip(3)]


def _standing_block(
    snapshot: Mapping[str, Any], brand: BrandSpec, styles: Mapping[str, ParagraphStyle], bill: _Bill,
) -> list[Flowable]:
    """What the brand always prints under the total: how to pay and its terms."""
    width = _content_width(brand)
    terms, bank = _terms(snapshot, brand, bill), _bank_lines(snapshot, brand)
    if _is_texturin(brand):
        if _is_offer(snapshot):
            return [Spacer(1, 7), *_term_rows(terms, brand, styles)]
        return [Spacer(1, 13), *(_indent(Paragraph(value, styles["bank"]), 9.7, width) for value in bank)]
    if brand.key == "hollawall":
        title = _plain_table(
            [[_Tile(22.6), Paragraph("Payment Information", styles["section"])]], [28.8, width - 28.8],
            ("BACKGROUND", (1, 0), (1, 0), brand.band), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (1, 0), (1, 0), 7),
            heights=[24.4],
        )
        offer, always = terms[:-1], terms[-1:]
        rows: list[Flowable] = [Spacer(1, 7), title, Spacer(1, 9)]
        for value in offer[:1]:
            rows.extend([_indent(Paragraph(escape(value), styles["terms"]), 29.3, width), Spacer(1, 8.2)])
        rows.extend(_indent(Paragraph(escape(value), styles["terms"]), 29.3, width) for value in [*offer[1:], *always])
        rows.extend(_indent(Paragraph(value, styles["bank"]), 29.3, width) for value in bank)
        return rows
    return [
        Spacer(1, 13), _indent(Paragraph("Payment Information :", styles["section"]), 9, width), Spacer(1, 12),
        *_term_rows(terms, brand, styles), *(_indent(Paragraph(value, styles["bank"]), 27.1, width) for value in bank),
    ]


def _indent(content: Flowable, left: float, width: float) -> Flowable:
    return _plain_table([[content]], [width], ("LEFTPADDING", (0, 0), (-1, -1), left), ("RIGHTPADDING", (0, 0), (-1, -1), 8))


def _term_rows(terms: list[str], brand: BrandSpec, styles: Mapping[str, ParagraphStyle]) -> list[Flowable]:
    """Free text in the brand's own way of listing terms; may run over pages."""
    result: list[Flowable] = []
    left = {"hollawall": 29.3, "hojja": 26.1}.get(brand.key, 3.1)
    style = ParagraphStyle(f"term_{brand.key}", parent=styles["terms"], leftIndent=left, rightIndent=8 if left > 10 else 0)
    for value in terms:
        text = escape(value).replace("\n", "<br/>")
        if brand.key == "hojja":
            bulleted = ParagraphStyle("term_bullet", parent=style, bulletIndent=14, bulletFontName=_font(brand, "bold"), bulletFontSize=12)
            result.append(Paragraph(text, bulleted, bulletText="•"))
        else:
            result.append(Paragraph(text, style))
            result.append(Spacer(1, 14.2 if _is_texturin(brand) else 4))
    return result


def _items_table(
    snapshot: Mapping[str, Any],
    brand: BrandSpec,
    styles: Mapping[str, ParagraphStyle],
    bill: _Bill,
    image: Flowable | None,
    gap: float,
    tail: list[Flowable],
) -> tuple[Table, float]:
    """Items, image, totals and the end of the document in one table.

    Keeping them together lets the last item stay with the totals, so no page
    ever carries a lonely sign-off. Also returns the height from the totals on.
    """
    width = _content_width(brand)
    summary, bar = _summary(snapshot, brand, bill)
    hojja = brand.key == "hojja"
    last = max(_text_width(styles["bar"], bar[1]) + 14, *(_text_width(styles["body"], value) + 14 for _, _, value in summary), 0) if hojja and summary else 0
    columns = _item_columns(snapshot, brand, bill.lines)
    widths = _column_widths(columns, bill.lines, brand, styles, last)
    final = len(columns) - 1
    header: list[Any] = [
        _Tile(22.6) if column.key == "number" and not column.label
        else Paragraph(escape(column.label).replace("²", "<super size=5 rise=3>2</super>") if brand.key == "hollawall" else escape(column.label), styles["head" if column.align == "left" else "head_center"])
        for column in columns
    ]
    page = brand.page_size[1] - brand.later_top - brand.bottom - brand.head_height
    rows: list[list[Any]] = [header]
    for index, line in enumerate(bill.lines, start=1):
        row: list[Any] = []
        for column in columns:
            if column.key == "number":
                row.append(Paragraph(f"{index}." if brand.key == "hollawall" else str(index), styles["number"]))
            elif column.key == "description":
                row.append(_item_details(line, styles))
            else:
                style = styles["center" if column.align == "center" else "right"]
                former = _former_price(line, column.key, brand)
                row.append([
                    *([Paragraph(f"<strike>{escape(former)}</strike>", style)] if former else []),
                    Paragraph(escape(_cell_text(line, column.key, brand)), style),
                ])
        rows.append(row)
        place = 0 if hojja else 1
        room = widths[place] - columns[place].left - columns[place].right
        while _height(row[place], room) > page * .45:
            # A very long description carries on in rows of its own, so it can cross pages.
            head, *rest = row[place][0].split(room, page * .4) or row[place][:1]
            if not rest:
                break
            following: list[Any] = [""] * len(columns)
            following[place] = [*rest, *row[place][1:]]
            row[place] = [head]
            rows.append(following)
            row = following
    count = max(len(rows) - 1, 1)
    above, below = {"hollawall": (5.4, .8), "hojja": (7, 1)}.get(brand.key, (8, 1.6))
    commands: list[tuple] = [
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("VALIGN", (0, 0), (-1, 0), "MIDDLE"),
        ("BACKGROUND", (1 if brand.key == "hollawall" else 0, 0), (-1, 0), brand.band),
        ("TOPPADDING", (0, 0), (-1, 0), 0),
        ("BOTTOMPADDING", (0, 0), (-1, 0), 0),
        ("TOPPADDING", (0, 1), (-1, -1), above),
        ("BOTTOMPADDING", (0, 1), (-1, -1), below),
    ]
    first = {"hollawall": 1.5, "hojja": 4.5}.get(brand.key, 0 if _is_offer(snapshot) else 8)
    commands.append(("TOPPADDING", (0, 1), (-1, 1), above + first))
    for index, column in enumerate(columns):
        commands.append(("LEFTPADDING", (index, 0), (index, -1), column.left))
        commands.append(("RIGHTPADDING", (index, 0), (index, -1), column.right))
        if column.align == "right":
            commands.extend([("LEFTPADDING", (index, 0), (index, 0), 0), ("RIGHTPADDING", (index, 0), (index, 0), 0)])
    if brand.key == "hollawall":
        commands.extend([("LEFTPADDING", (0, 0), (0, 0), 0), ("RIGHTPADDING", (0, 0), (0, 0), 0)])
    if hojja:
        commands.append(("LINEBEFORE", (final, 1), (final, count), .75, brand.line))

    def spanning(content: Flowable) -> None:
        rows.append([content, *([""] * final)])
        row = len(rows) - 1
        commands.extend([("SPAN", (0, row), (-1, row)), *_collapsed((0, row), (-1, row))])
        commands.extend((name, (0, row), (-1, row), 0) for name in ("LEFTPADDING", "RIGHTPADDING", "TOPPADDING", "BOTTOMPADDING"))

    side = ("LINEBEFORE", (1, 0), (1, -1), .75, brand.line) if hojja else ("VALIGN", (0, 0), (0, 0), "TOP")
    split = [width - widths[-1], widths[-1]]
    if hojja and summary:
        spanning(_plain_table(
            [[Paragraph(escape(label), styles["italic" if kind == "italic" else "discount" if kind == "sum_discount" else "body"]), Paragraph(escape(value), styles["sum_discount" if kind == "sum_discount" else "right"])] for kind, label, value in summary],
            split, side, ("LEFTPADDING", (0, 0), (0, -1), 9), ("RIGHTPADDING", (1, 0), (1, -1), 9), ("TOPPADDING", (0, 0), (-1, -1), 6.6),
        ))
    if image is not None:
        spanning(_plain_table([[image, ""]], split, side, ("LEFTPADDING", (0, 0), (0, 0), brand.image_left), ("TOPPADDING", (0, 0), (-1, -1), 5)))
    if gap > 0:
        spanning(_plain_table([["", ""]], split, side, heights=[gap]))
    ending = [*([] if gap > 0 else [_plain_table([["", ""]], split, side, heights=[5])]), *_totals_block(brand, styles, widths, summary, bar), *tail]
    for item in ending:
        spanning(item)

    def table(start: int) -> Table:
        result = Table(rows, colWidths=widths, rowHeights=[brand.head_height, *[None] * (len(rows) - 1)], repeatRows=1)
        result.setStyle(TableStyle([*commands, ("NOSPLIT", (0, start), (-1, -1))]))
        return result

    result = table(count)
    result.wrap(width, 10**6)
    heights = result._rowHeights
    if sum(heights[count:]) > page - 2:
        # An item with a very long description cannot stay with the totals.
        result = table(count + 1)
    return result, _height(ending, width)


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
    purpose = f"Project {_text(project.get('name'))}"
    if document.get("applied_invoice_number"):
        purpose = f"Invoice {document['applied_invoice_number']}\n{purpose}"
    received = [
        _date_label(allocation["transaction_date"], brand) for allocation in map(_mapping, snapshot.get("allocations") or [])
        if allocation.get("transaction_date")
    ]
    facts = [("Diterima dari", _text(_payer(snapshot), "Klien")), ("Untuk pembayaran", purpose)]
    if received:
        facts.append(("Tanggal bayar", ", ".join(dict.fromkeys(received))))
    if str(document.get("notes") or "").strip():
        facts.append(("Catatan", str(document["notes"]).strip()))
    unit = brand.cell_size
    label_width = max(_text_width(styles["body"], label) for label, _ in facts) + unit * 3
    table = _plain_table(
        [[Paragraph(label, styles["body"]), Paragraph(_paragraph_text(value).replace("\n", "<br/>"), styles["body"])] for label, value in facts],
        [label_width, width - label_width],
        ("TOPPADDING", (0, 0), (-1, -1), unit * .7), ("BOTTOMPADDING", (0, 0), (-1, -1), unit * .7),
        ("LEFTPADDING", (0, 0), (0, -1), brand.inset), ("LINEBELOW", (0, 0), (-1, -1), .5, _TEXTURIN_BAND if brand.key != "hojja" else brand.line),
    )
    spoken = f"{_amount_words(total)} rupiah"
    amount = _plain_table(
        [[Paragraph(escape(_idr(total)), styles["amount"])], [Paragraph(spoken[:1].upper() + spoken[1:], styles["spoken"])]], [width],
        ("BACKGROUND", (0, 0), (-1, -1), brand.band),
        ("LEFTPADDING", (0, 0), (-1, -1), unit * 1.4), ("RIGHTPADDING", (0, 0), (-1, -1), unit * 1.4),
        ("TOPPADDING", (0, 0), (-1, 0), unit * 1.2), ("BOTTOMPADDING", (0, 0), (-1, 0), unit * .3),
        ("BOTTOMPADDING", (0, 1), (-1, 1), unit * 1.3),
        *([("LINEBEFORE", (0, 0), (0, -1), 5, _HOLLA_CYAN)] if brand.key == "hollawall" else []),
    )
    signature = _sign_off(snapshot, brand, styles, logo_path)
    return [
        *_heading(snapshot, brand, styles), amount, Spacer(1, unit), table,
        *([KeepTogether([Spacer(1, unit * 2), signature])] if signature else []),
    ]


# Where the total sits on the brand's sheet when the items leave room for it.
_TOTALS_TOP = {"hollawall": 307.4, "hojja": 416.7}


def _story(snapshot: Mapping[str, Any], brand: BrandSpec, logo_path: str | Path | None) -> list[Flowable]:
    styles = _styles(brand)
    if _document_type(snapshot) == "receipt":
        return _receipt_story(snapshot, brand, styles, logo_path)
    width = _content_width(brand)
    frame = brand.page_size[1] - brand.top - brand.bottom
    bill = _bill(snapshot, brand)
    heading = _heading(snapshot, brand, styles)
    standing = _standing_block(snapshot, brand, styles, bill)
    signature = _sign_off(snapshot, brand, styles, logo_path)
    extra = _term_rows(_extra_terms(snapshot), brand, styles)
    if extra and not (_is_texturin(brand) and _is_offer(snapshot)) and brand.key != "hojja":
        extra.insert(0, Spacer(1, 8.2))
    closing: list[Flowable] = [Spacer(1, 6), signature] if signature else []
    after: list[Flowable] = []
    tail = [*standing, *extra, *closing]
    if _height(extra, width) > frame * .2:
        # Long terms of their own run over the pages that follow, sign-off last.
        tail, after = standing, [*extra, *([KeepTogether(closing)] if closing else [])]

    def items(image: Flowable | None, gap: float) -> tuple[Table, float]:
        return _items_table(snapshot, brand, styles, bill, image, gap, tail)

    table, ending = items(None, 0)
    bare = _height([*heading, table], width)
    spare = frame - bare - 4
    fits = spare >= 0
    image = _image_flowable(snapshot, brand, spare - 5 if spare >= brand.image[1] * .6 else brand.image[1] * .7)
    taken = image.wrap(width, frame)[1] + 5 if image is not None else 0
    target = _TOTALS_TOP.get(brand.key) or (431 if _is_offer(snapshot) else 382.5)
    gap = min(target - brand.top - (bare - ending + taken), spare - taken) if fits else 0
    return [*heading, items(image, max(gap, 0))[0], *after]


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


def _draw_wave(canvas: Any) -> None:
    """Hollawall's corner wave: the left end of the packaged footer strip."""
    if not _HOLLAWALL_WAVE_DATA:
        return
    canvas.saveState()
    clip = canvas.beginPath()
    clip.rect(0, 0, 126, 70)
    canvas.clipPath(clip, stroke=0, fill=0)
    canvas.drawImage(ImageReader(io.BytesIO(_HOLLAWALL_WAVE_DATA)), 0, 0, width=440, height=94.6, mask="auto")
    canvas.restoreState()


def _draw_issuer(canvas: Any, brand: BrandSpec, issuer: Mapping[str, Any]) -> None:
    """Hollawall's address beside its letterhead, wrapped so it is never cut."""
    font = _font_named("Jost-Regular")
    _, page_height = brand.page_size
    left, width = 284.4, 116
    values = [str(issuer[field]) for field in ("legal_name", "address", "phone", "email") if issuer.get(field)]
    size = 8.6
    while True:
        block = [Paragraph(escape(value), _style("issuer", font, size, _HOLLA_CYAN, leading=1.17)) for value in values]
        heights = [item.wrap(width, page_height)[1] for item in block]
        if sum(heights) <= 72 or size < 4:
            break
        size *= .93
    top = page_height - 25
    for item, height in zip(block, heights):
        top -= height
        item.drawOn(canvas, left, top)


def _draw_brand_page(canvas: Any, snapshot: Mapping[str, Any], brand: BrandSpec, logo_path: str | Path | None) -> None:
    page_width, page_height = brand.page_size
    issuer = _mapping(snapshot.get("issuer"))
    canvas.saveState()
    canvas.setFillColor(brand.paper)
    canvas.rect(0, 0, page_width, page_height, fill=1, stroke=0)
    if brand.key == "hojja":
        if logo_path is not None:
            _draw_art(canvas, brand, (.66, .90, .25, .07), (.1, 0, .4, .13))
            canvas.setFillColor(brand.paper)
            canvas.rect(page_width * .185, page_height * .035, page_width * .4, page_height * .026, fill=1, stroke=0)
            _draw_text(canvas, _font(brand, "regular"), 12, brand.ink, 110.1, 39, issuer.get("phone"), page_width * .4)
        canvas.setLineWidth(1.5)
        canvas.setStrokeColor(brand.ink)
        canvas.line(43.4, 0, 43.4, page_height)
        canvas.setStrokeColor(colors.HexColor("#52453E"))
        canvas.line(0, page_height - 727.5, page_width, page_height - 727.5)
    elif logo_path is not None:
        if brand.key == "hollawall":
            _draw_art(canvas, brand, (0, .835, .64, .165))
            _draw_wave(canvas)
        else:
            _draw_art(canvas, brand, (0, .88, .4, .12))
    if brand.key == "hollawall":
        _draw_issuer(canvas, brand, issuer)
        if _document_type(snapshot) != "receipt":
            note = commercial_policy(brand.key)["terms"]["footnote"]
            _draw_text(canvas, _font(brand, "italic"), 7, colors.HexColor("#444444"), 28.1, page_height - 569.3, note, page_width - 60)
    watermark = _STATUS_WATERMARKS.get(str(_mapping(snapshot.get("document")).get("status") or "draft").lower())
    if watermark:
        canvas.saveState()
        canvas.setFillColor(colors.Color(.45, .48, .52, alpha=.13))
        canvas.setFont(_font(brand, "bold"), 92 if brand.page_size == A4 else 62)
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
        regular = _font(brand, "regular")
        total = len(self._pages)
        right = brand.page_size[0] - brand.right
        for page in self._pages:
            self.__dict__.update(page)
            if total > 1:
                label = f"{reference}  ·  Halaman {self._pageNumber} / {total}"
                _draw_text(self, regular, brand.footer_size, brand.ink, right, brand.footer_y, label, _content_width(brand) * .62, right=True)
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
        leftMargin=brand.left,
        rightMargin=brand.right,
        topMargin=brand.top,
        bottomMargin=brand.bottom,
        title=f"{title} {_text(document.get('official_number'), 'draf')}",
        author=brand.identity,
        creator=RENDERER_VERSION,
        subject=title,
        invariant=1,
        pageCompression=1,
    )
    def page(name: str, top: float) -> PageTemplate:
        frame = Frame(
            brand.left, brand.bottom, _content_width(brand), brand.page_size[1] - top - brand.bottom,
            id=name, leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0,
        )
        return PageTemplate(id=name, frames=[frame], onPage=lambda canvas, _doc: _draw_brand_page(canvas, snapshot, brand, logo_path))

    pdf.addPageTemplates([page("first", brand.top), page("later", brand.later_top)])
    canvas_class = type("_BrandCanvas", (_NumberedCanvas,), {"footer": (brand, reference)})
    pdf.build([NextPageTemplate("later"), *_story(snapshot, brand, logo_path)], canvasmaker=canvas_class)
    return target.getvalue()


def render_project_document_artifact(snapshot: Mapping[str, Any]) -> tuple[bytes, str]:
    """Repository renderer adapter returning exact bytes and renderer version."""

    return render_project_document_pdf(snapshot), RENDERER_VERSION
