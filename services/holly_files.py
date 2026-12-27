"""Server-side copies of the Agent's files, for chats that cannot run the browser renderer."""

from __future__ import annotations

import io
import re
from collections.abc import Mapping
from datetime import date, datetime
from html import escape
from pathlib import Path
from typing import Any

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Image, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from dashboard_api.write_contracts import DASHBOARD_TIMEZONE

_ASSETS = Path(__file__).resolve().parents[1] / "assets/project-documents"
_REGULAR, _BOLD = "HollyText", "HollyBold"
_NAVY = colors.HexColor("#163746")
_MUTED = colors.HexColor("#526b76")
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des")
_REF = re.compile(r"\s*\([TPHD]-[0-9a-f]{8}\)")


def _fonts() -> None:
    if _BOLD in pdfmetrics.getRegisteredFontNames():
        return
    pdfmetrics.registerFont(TTFont(_REGULAR, str(_ASSETS / "Montserrat-Regular.ttf")))
    pdfmetrics.registerFont(TTFont(_BOLD, str(_ASSETS / "Montserrat-Bold.ttf")))
    pdfmetrics.registerFontFamily(_REGULAR, normal=_REGULAR, bold=_BOLD, italic=_REGULAR, boldItalic=_BOLD)


def _short_date(value: str) -> str:
    try:
        day = date.fromisoformat(value)
    except ValueError:
        return value
    return f"{day.day} {_MONTHS[day.month - 1]} {day.year}"


def _readable(value: str) -> str:
    return re.sub(r"\b\d{4}-\d{2}-\d{2}\b", lambda match: _short_date(match[0]), _REF.sub("", value or ""))


def _number(value: float) -> str:
    text = f"{abs(value):,.2f}".rstrip("0").rstrip(".") if value % 1 else f"{abs(value):,.0f}"
    return text.translate(str.maketrans(",.", ".,"))


def cell_label(value: Any, kind: str) -> str:
    if value is None or value == "":
        return ""
    if isinstance(value, (int, float)):
        if kind == "money":
            return f"{'-' if value < 0 else ''}Rp{_number(value)}"
        return f"{'-' if value < 0 else ''}{_number(value)}"
    return _short_date(str(value)) if kind == "date" else str(value)


def _style(name: str, size: float, *, font: str = _REGULAR, color=_NAVY, align: int = 0) -> ParagraphStyle:
    return ParagraphStyle(name, fontName=font, fontSize=size, leading=size * 1.38, textColor=color, alignment=align)


def _paragraph(text: str, style: ParagraphStyle) -> Paragraph:
    return Paragraph(escape(text).replace("\n", "<br/>"), style)


def _table(section: Mapping[str, Any], width: float) -> list[Any]:
    columns = section["columns"]
    fixed = {"money": 31 * mm, "number": 21 * mm, "date": 23 * mm}
    widths = [fixed.get(column["type"]) for column in columns]
    flexible = widths.count(None)
    taken = sum(value for value in widths if value)
    if flexible and width - taken >= flexible * 22 * mm:
        widths = [value or (width - taken) / flexible for value in widths]
    else:
        base = [value or 34 * mm for value in widths]
        widths = [value * width / sum(base) for value in base]
    right = {"money", "number"}
    head = [_paragraph(column["label"], _style("head", 8, font=_BOLD, color=colors.white,
                                               align=2 if column["type"] in right else 0)) for column in columns]
    cells = [_style("cell", 7.6), _style("cell-right", 7.6, align=2)]
    body = [
        [_paragraph("–" if column["type"] == "money" and value == 0 else cell_label(value, column["type"]),
                    cells[column["type"] in right]) for value, column in zip(row, columns)]
        for row in section["rows"]
    ] or [[_paragraph("Tidak ada data yang cocok.", cells[0])] + [""] * (len(columns) - 1)]
    table = Table([head, *body], colWidths=widths, repeatRows=1)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), _NAVY),
        ("LINEBELOW", (0, 1), (-1, -1), 0.3, colors.HexColor("#d9e3e7")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 4),
        ("RIGHTPADDING", (0, 0), (-1, -1), 4),
        *([("SPAN", (0, 1), (-1, 1))] if not section["rows"] else []),
    ]))
    blocks: list[Any] = []
    if section.get("totals"):
        box = Table(
            [[_paragraph(label, _style("total-label", 8, color=_MUTED)) for label, _value in section["totals"]],
             [_paragraph(cell_label(value, "money"), _style("total", 11, font=_BOLD))
              for _label, value in section["totals"]]],
            colWidths=[width / len(section["totals"])] * len(section["totals"]),
        )
        box.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#eef4f5"))]))
        blocks += [box, Spacer(1, 4 * mm)]
    return [*blocks, table]


def render_pdf(content: Mapping[str, Any]) -> bytes:
    _fonts()
    wide = any(len(section["columns"]) > 5 for section in content["sections"] if section["kind"] == "table")
    page = landscape(A4) if wide else A4
    margin = 16 * mm
    width = page[0] - 2 * margin - 12  # the frame pads 6 pt each side
    target = io.BytesIO()
    document = SimpleDocTemplate(
        target, pagesize=page, leftMargin=margin, rightMargin=margin, topMargin=14 * mm, bottomMargin=16 * mm,
        title=content["title"], author="Hollawall Group",
    )
    through = str(content.get("data_through") or "")
    heading = [_paragraph(content["title"], _style("title", 16, font=_BOLD))]
    if content.get("subtitle"):
        heading.append(_paragraph(_readable(content["subtitle"]), _style("sub", 9, color=_MUTED)))
    heading.append(_paragraph(
        "Hollawall Group" + (f" · Data sampai {_short_date(through[:10])}" if through else ""),
        _style("meta", 9, color=_MUTED)))
    logo = _ASSETS / "hollawall-logo.png"
    mark = Image(str(logo), width=17 * mm, height=17 * mm, kind="proportional") if logo.is_file() else ""
    top = Table([[heading, mark]], colWidths=[width - 20 * mm, 20 * mm])
    top.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 0), (-1, -1), 1, _NAVY),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    story: list[Any] = [top, Spacer(1, 6 * mm)]
    for section in content["sections"]:
        if section.get("title"):
            story += [_paragraph(section["title"], _style("section", 11.5, font=_BOLD)), Spacer(1, 2 * mm)]
        if section["kind"] == "text":
            story.append(_paragraph(section["text"].replace("**", ""), _style("text", 9.5)))
        else:
            story += _table(section, width)
        story.append(Spacer(1, 6 * mm))

    made = datetime.now(DASHBOARD_TIMEZONE)
    stamp = f"Dibuat {made.day} {_MONTHS[made.month - 1]} {made.year} {made:%H:%M} WIB"

    def footer(canvas, doc) -> None:
        canvas.setFont(_REGULAR, 7.5)
        canvas.setFillColor(_MUTED)
        canvas.drawString(margin, 8 * mm, stamp)
        canvas.drawRightString(page[0] - margin, 8 * mm, str(doc.page))

    document.build(story, onFirstPage=footer, onLaterPages=footer)
    return target.getvalue()


def render_csv(content: Mapping[str, Any]) -> bytes:
    """Same layout as the dashboard download, including the formula guard."""

    def cell(value: Any) -> str:
        if isinstance(value, (int, float)):
            return str(value)
        text = "" if value is None else str(value)
        if text.startswith(("=", "+", "-", "@", "\t", "\r")):
            text = f"'{text}"
        escaped = text.replace('"', '""')
        return f'"{escaped}"'

    tables = [section for section in content["sections"] if section["kind"] == "table"]
    blocks = []
    for table in tables:
        lines = [cell(table["title"])] if len(tables) > 1 and table.get("title") else []
        lines.append(",".join(cell(column["label"]) for column in table["columns"]))
        lines += [",".join(cell(value) for value in row) for row in table["rows"]]
        blocks.append("\r\n".join(lines))
    return ("\ufeff" + "\r\n\r\n".join(blocks)).encode("utf-8")
