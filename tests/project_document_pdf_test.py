from __future__ import annotations

import base64
import io
from copy import deepcopy
from typing import Any, cast

import pytest
from PIL import Image as PillowImage
from pypdf import PdfReader
from reportlab.pdfbase import pdfmetrics

from services.project_document_pdf import (
    RENDERER_VERSION,
    _amount_words,
    render_project_document_artifact,
    render_project_document_pdf,
)


def snapshot(*, status: str = "issued", line_count: int = 1) -> dict:
    lines = [
        {
            "description": f"Produksi wall branding area lobby nomor {index + 1}",
            "quantity": "2.5",
            "unit": "m2",
            "unit_price": 1_000_000,
            "line_discount_percent": "0",
            "line_gross": 2_500_000,
            "line_discount": 0,
            "line_total": 2_500_000,
        }
        for index in range(line_count)
    ]
    total = 2_500_000 * line_count
    return {
        "schema_version": 1,
        "issued_at": "2026-11-03T10:00:00+00:00",
        "issuer": {
            "issuer_key": "hollawall",
            "legal_name": "CV Holla Berkreasi",
            "display_name": "Hollawall",
            "number_code": "HW",
            "address": "Surabaya, Jawa Timur",
            "phone": "+62 812 0000 0000",
            "email": "finance@example.com",
            "bank_details": {"bank": "BCA", "account_number": "1234567890", "account_name": "CV Holla Berkreasi"},
            "profile_version": 1,
        },
        "project": {
            "id": "project-1",
            "name": "Lobby Cempaka",
            "client_name": "Bapak Arif",
            "client_company": "PT Cempaka Abadi",
            "client_address": "Jakarta",
            "client_contact": "+62 811 1111 1111",
        },
        "document": {
            "id": "document-1",
            "document_type": "invoice",
            "invoice_kind": "DP",
            "status": status,
            "official_number": "INV/HW/2026/000001" if status == "issued" else None,
            "issue_date": "2026-11-03",
            "due_date": "2026-11-10",
            "valid_until": None,
            "notes": "Mohon cantumkan nomor invoice saat melakukan pembayaran.",
            "payment_terms": "Pembayaran melalui rekening resmi perusahaan.",
        },
        "lines": lines,
        "allocations": [],
        "totals": {
            "subtotal": total,
            "document_discount": 0,
            "taxable_base": total,
            "tax": 0,
            "total": total,
        },
    }


def reader(pdf: bytes) -> PdfReader:
    return PdfReader(io.BytesIO(pdf))


def xobject_count(pdf: bytes) -> int:
    resources = reader(pdf).pages[0]["/Resources"]
    return len(resources["/XObject"].get_object()) if "/XObject" in resources else 0


def image_dimensions(pdf: bytes) -> set[tuple[int, int]]:
    dimensions: set[tuple[int, int]] = set()
    for page in reader(pdf).pages:
        resources = cast(dict[str, Any], page["/Resources"])
        if "/XObject" not in resources:
            continue
        xobjects = cast(dict[str, Any], resources["/XObject"].get_object())
        for reference in xobjects.values():
            image = reference.get_object()
            if image.get("/Subtype") == "/Image":
                dimensions.add((int(image["/Width"]), int(image["/Height"])))
    return dimensions


def visible_text_runs(pdf: bytes) -> list[dict]:
    runs: list[dict] = []

    def visit(value, cm, tm, font, size):
        cleaned = " ".join(value.split())
        if cleaned and size > 1:
            base_font = str((font or {}).get("/BaseFont") or "").lstrip("/")
            registered_font = base_font.split("+", 1)[-1]
            x = float(cm[0] * tm[4] + cm[2] * tm[5] + cm[4])
            y = float(cm[1] * tm[4] + cm[3] * tm[5] + cm[5])
            advance = float(cm[0] * tm[0] + cm[2] * tm[1])
            runs.append({
                "text": cleaned,
                "size": float(size),
                "x": x,
                "right": x + advance * pdfmetrics.stringWidth(cleaned, registered_font, float(size)),
                "y": y,
                "font": base_font,
            })

    reader(pdf).pages[0].extract_text(visitor_text=visit)
    return runs


def text(pdf: bytes) -> str:
    return "\n".join(page.extract_text() or "" for page in reader(pdf).pages)


BRANDS = ("hollawall", "hojja", "texturin-surabaya", "texturin-bali")
NBSP = "\u00a0"


def branded(brand: str, document_type: str = "invoice", *, line_count: int = 1, **document: Any) -> dict:
    value = snapshot(line_count=line_count)
    value["project"]["company"] = brand
    value["document"].update({"template_key": brand, "document_type": document_type, **document})
    if document_type != "invoice":
        value["document"].update({"invoice_kind": None, "due_date": None})
    return value


def flat(pdf: bytes) -> str:
    return " ".join(text(pdf).replace(NBSP, " ").split())


@pytest.mark.parametrize("brand", BRANDS)
@pytest.mark.parametrize(("document_type", "title"), [
    ("quotation", "Quotation"), ("sales_order", "Sales Order"), ("invoice", "Invoice"), ("receipt", "Kuitansi"),
])
def test_every_brand_names_each_document_correctly_on_its_own_paper(brand, document_type, title):
    pdf = render_project_document_pdf(branded(brand, document_type))
    page = reader(pdf).pages[0]
    assert float(page.mediabox.width) == pytest.approx(419.53 if brand == "hollawall" else 595.28, abs=.5)
    largest = max(visible_text_runs(pdf), key=lambda run: run["size"])
    assert largest["text"] == title
    assert len(reader(pdf).pages) == 1


@pytest.mark.parametrize("brand", BRANDS)
def test_quotation_shows_validity_and_deposit_rounded_half_up(brand):
    value = branded(brand, "quotation", valid_until="2026-11-17", deposit_percent="50")
    value["totals"].update({"subtotal": 3, "taxable_base": 3, "total": 3})
    content = flat(render_project_document_pdf(value))
    assert {"hollawall": "is 14 days since", "hojja": "valid for 14 days"}.get(brand, "berlaku 2 minggu") in content
    assert ("50% Rp 2" if brand in {"hollawall", "hojja"} else "signature fee sebesar 50%") in content


@pytest.mark.parametrize("brand", BRANDS)
def test_invoice_reconciles_discount_and_tax_without_asking_for_a_deposit(brand):
    value = branded(brand, tax_percent="11")
    value["totals"].update({"document_discount": 500_000, "taxable_base": 2_000_000, "tax": 220_000, "total": 2_220_000})
    content = flat(render_project_document_pdf(value))
    due = {"hollawall": "Jatuh tempo : November 10 2026", "hojja": "Due date: 10/11/2026"}.get(brand, "DUE DATE: 10.11.2026")
    total = {"hollawall": "TOTAL", "hojja": "Total :"}.get(brand, "Total")
    for expected in (due, "Subtotal Rp 2.500.000", "Diskon -Rp 500.000", "Pajak 11% Rp 220.000", f"{total} Rp 2.220.000"):
        assert expected in content
    assert "%" not in content.replace("Pajak 11%", "")


def test_zero_discount_and_tax_are_not_printed():
    content = flat(render_project_document_pdf(snapshot()))
    assert "Diskon" not in content and "Pajak" not in content and "Subtotal" not in content


@pytest.mark.parametrize("brand", BRANDS)
def test_receipt_acknowledges_who_paid_how_much_and_for_which_invoice(brand):
    value = branded(brand, "receipt", applied_invoice_number="INV/HW/2026/000009", client_signatory="Bapak Arif")
    value["allocations"] = [{"amount": 2_500_000, "transaction_date": "2026-11-02"}]
    content = flat(render_project_document_pdf(value))
    for expected in (
        "Rp 2.500.000", "Dua juta lima ratus ribu rupiah", "Diterima dari PT Cempaka Abadi (Bapak Arif)",
        "Invoice INV/HW/2026/000009", "Project Lobby Cempaka", {"hollawall": "November 2 2026", "hojja": "02/11/2026"}.get(brand, "02.11.2026"),
    ):
        assert expected in content
    # A receipt asks for nothing.
    assert "1234567890" not in content and "Produksi wall branding" not in content


@pytest.mark.parametrize(("amount", "words"), [
    (1, "satu"), (11, "sebelas"), (19, "sembilan belas"), (100, "seratus"), (1_000, "seribu"),
    (21_111, "dua puluh satu ribu seratus sebelas"), (1_000_000, "satu juta"),
    (9_512_613_281, "sembilan miliar lima ratus dua belas juta enam ratus tiga belas ribu dua ratus delapan puluh satu"),
])
def test_amounts_are_spelled_in_indonesian(amount, words):
    assert _amount_words(amount) == words


@pytest.mark.parametrize("brand", BRANDS)
def test_long_documents_keep_totals_with_the_last_item_and_large_amounts_on_one_line(brand):
    value = branded(brand, "sales_order", line_count=30)
    for line in value["lines"]:
        line.update({"unit_price": 12_500_000_000, "line_gross": 31_250_000_000, "line_total": 31_250_000_000})
    value["totals"].update({"subtotal": 937_500_000_000, "taxable_base": 937_500_000_000, "total": 937_500_000_000})
    pdf = render_project_document_pdf(value)
    pages = [(page.extract_text() or "").replace(NBSP, " ") for page in reader(pdf).pages]
    assert len(pages) > 1
    assert sum(page.count("Rp 31.250.000.000") for page in pages) == 30
    assert "nomor 30" in " ".join(pages[-1].split())
    assert "total" in pages[-1].lower() and "1234567890" in pages[-1]
    assert all("description" in page.lower() for page in pages)
    assert f"Halaman {len(pages)} / {len(pages)}" in pages[-1]


@pytest.mark.parametrize("brand", BRANDS)
def test_long_terms_flow_over_pages_and_end_with_the_sign_off(brand):
    pdf = render_project_document_pdf(branded(brand, payment_terms="Ketentuan pembayaran khusus. " * 300 + "AKHIR-KETENTUAN"))
    pages = [page.extract_text() or "" for page in reader(pdf).pages]
    assert len(pages) > 1
    assert "AKHIR-KETENTUAN" in " ".join(pages)
    assert "Halaman" in pages[-1] and "Produksi" not in pages[-1]


def test_texturin_terms_follow_the_agreed_signature_fee():
    content = flat(render_project_document_pdf(branded("texturin-surabaya", "quotation", deposit_percent="45")))
    assert "signature fee sebesar 45%" in content
    assert "signature fee sebesar 30%" not in content
    assert "signature fee" not in flat(render_project_document_pdf(branded("texturin-surabaya"))).lower()


def test_item_details_show_size_original_price_and_line_discount():
    value = branded("hojja", "quotation")
    value["lines"][0].update({"line_discount": 125_000, "line_discount_percent": "5.0000", "line_total": 2_375_000})
    value["lines"][0]["commercial_meta"] = {"width": "2.20", "height": "1.4", "dimension_unit": "m", "original_price": 1_250_000, "display_quantity": "1"}
    content = flat(render_project_document_pdf(value))
    for expected in ("(2,2 x 1,4 m)", "Diskon 5%", "Rp 1.250.000"):
        assert expected in content


@pytest.mark.parametrize("brand", BRANDS)
@pytest.mark.parametrize("document_type", ["quotation", "invoice"])
def test_project_image_fits_on_the_page_of_a_short_document(brand, document_type):
    buffer = io.BytesIO()
    PillowImage.new("RGB", (900, 520), (220, 30, 40)).save(buffer, format="JPEG")
    image = "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")
    pdf = render_project_document_pdf(branded(brand, document_type, project_image_url=image))
    assert len(reader(pdf).pages) == 1
    assert (900, 520) in image_dimensions(pdf)


@pytest.mark.parametrize("brand", BRANDS)
def test_long_customer_and_project_names_stay_within_the_page(brand):
    value = snapshot()
    value["project"].update({
        "company": brand,
        "client_company": "Perusahaan Pelanggan Internasional " * 5,
        "name": "Pekerjaan Interior Ruang Pertemuan " * 5,
    })
    value["document"]["template_key"] = brand
    pdf = render_project_document_pdf(value)
    width = float(reader(pdf).pages[0].mediabox.width)
    runs = visible_text_runs(pdf)
    assert all(0 <= run["x"] <= run["right"] <= width for run in runs)


@pytest.mark.parametrize("brand", BRANDS)
def test_custom_notes_are_visible_in_the_pdf(brand):
    value = snapshot()
    value["project"]["company"] = brand
    value["document"].update({"template_key": brand, "notes": "Catatan khusus untuk pelanggan."})
    rendered = " ".join(run["text"] for run in visible_text_runs(render_project_document_pdf(value)))
    assert "Catatan khusus untuk pelanggan." in rendered


def test_renderer_produces_deterministic_a5_branded_pdf():
    value = snapshot()

    first = render_project_document_pdf(value)
    second = render_project_document_pdf(deepcopy(value))

    assert first == second
    assert first.startswith(b"%PDF-")
    document = reader(first)
    assert len(document.pages) == 1
    width = float(document.pages[0].mediabox.width)
    height = float(document.pages[0].mediabox.height)
    assert width == pytest.approx(419.53, abs=0.5)
    assert height == pytest.approx(595.28, abs=0.5)
    content = text(first)
    assert "CV Holla Berkreasi" in content
    assert "Invoice" in content
    assert "INV/HW/2026/000001" in content
    assert "PT Cempaka Abadi" in content
    assert "Lobby Cempaka" in content
    assert "Rp 2.500.000" in content
    assert "Halaman 1 / 1" not in content
    assert "TOTAL_PAGES" not in content


def test_renderer_paginates_long_tables_and_repeats_headers():
    pdf = render_project_document_pdf(snapshot(line_count=80))
    document = reader(pdf)

    assert len(document.pages) >= 3
    item_pages = [
        page_text
        for page in document.pages
        if "Produksi wall branding" in (page_text := (page.extract_text() or ""))
    ]
    assert len(item_pages) >= 3
    assert all("DESCRIPTION" in page_text and "JUMLAH" in page_text for page_text in item_pages)
    assert all("INV/HW/2026/000001" in (page.extract_text() or "") for page in document.pages)
    assert f"Halaman {len(document.pages)} / {len(document.pages)}" in text(pdf)


def test_renderer_marks_non_issued_states_and_returns_repository_artifact():
    draft_pdf = render_project_document_pdf(snapshot(status="draft"))
    void_pdf = render_project_document_pdf(snapshot(status="void"))
    superseded_pdf = render_project_document_pdf(snapshot(status="superseded"))

    assert "DRAF" in text(draft_pdf)
    assert "BATAL" in text(void_pdf)
    assert "DIGANTI" in text(superseded_pdf)
    artifact, version = render_project_document_artifact(snapshot())
    assert artifact == render_project_document_pdf(snapshot())
    assert version == RENDERER_VERSION


def test_renderer_ignores_unsafe_optional_images_without_network_or_file_reads(monkeypatch):
    value = snapshot()
    value["project"]["image_url"] = "https://attacker.example/image.png"

    def fail(*_args, **_kwargs):
        raise AssertionError("renderer attempted external image access")

    monkeypatch.setattr("builtins.open", fail)
    pdf = render_project_document_pdf(value, logo_path=None)

    assert pdf.startswith(b"%PDF-")
    assert "Lobby Cempaka" in text(pdf)


HOSTILE_TEXT = (
    "R&D <angle> </para> <b>literal</b> "
    "<font name='DefinitelyMissingFont'>unknown-font</font>"
)


def test_renderer_renders_hostile_line_description_literally():
    value = snapshot()
    value["lines"][0]["description"] = HOSTILE_TEXT

    content = text(render_project_document_pdf(value, logo_path=None))

    assert "".join(HOSTILE_TEXT.split()) in "".join(content.split())


PARAGRAPH_STRING_PATHS = (
    ("issuer", "legal_name"),
    ("issuer", "address"),
    ("issuer", "bank_details", "bank"),
    ("issuer", "bank_details", "account_number"),
    ("issuer", "bank_details", "account_name"),
    ("project", "client_company"),
    ("project", "client_name"),
    ("project", "name"),
    ("document", "official_number"),
    ("document", "issue_date"),
    ("document", "due_date"),
    ("document", "notes"),
    ("document", "payment_terms"),
    ("document", "prepared_by"),
    ("document", "client_signatory"),
    ("lines", 0, "description"),
    ("lines", 0, "quantity"),
    ("lines", 0, "unit"),
)


def _set_nested(value: dict, path: tuple[str | int, ...], replacement: str) -> None:
    target = value
    for part in path[:-1]:
        target = target[part]
    target[path[-1]] = replacement


@pytest.mark.parametrize("path", PARAGRAPH_STRING_PATHS, ids=lambda path: ".".join(map(str, path)))
def test_renderer_escapes_every_external_paragraph_value(path):
    value = snapshot()
    _set_nested(value, path, HOSTILE_TEXT)

    content = "".join(text(render_project_document_pdf(value, logo_path=None)).split())

    assert "".join(HOSTILE_TEXT.split()) in content


def test_renderer_uses_persisted_signature_labels():
    value = snapshot()
    value["document"]["prepared_by"] = "Nadia Finance"
    value["document"]["client_signatory"] = "Arif Director"

    content = text(render_project_document_pdf(value, logo_path=None))

    assert "Nadia Finance" in content
    assert "Arif Director" in content


def test_renderer_does_not_duplicate_client_name_as_details():
    value = snapshot()
    value["project"]["client_company"] = ""
    value["project"]["client_contact"] = ""
    value["project"]["client_address"] = ""

    content = text(render_project_document_pdf(value, logo_path=None))

    assert content.count("Bapak Arif") == 1


def project_image_data_url(image_format: str = "PNG") -> str:
    buffer = io.BytesIO()
    PillowImage.new("RGB", (4, 3), (220, 30, 40)).save(buffer, format=image_format)
    subtype = "png" if image_format == "PNG" else "jpeg"
    return f"data:image/{subtype};base64,{base64.b64encode(buffer.getvalue()).decode('ascii')}"


def test_renderer_embeds_valid_small_project_data_image_deterministically():
    value = snapshot()
    value["document"]["project_image_url"] = project_image_data_url()

    baseline = render_project_document_pdf(snapshot(), logo_path=None)
    first = render_project_document_pdf(value, logo_path=None)
    second = render_project_document_pdf(deepcopy(value), logo_path=None)

    assert first == second
    assert xobject_count(first) == xobject_count(baseline) + 1


@pytest.mark.parametrize(
    "image_url",
    [
        pytest.param("https://attacker.example/project.png", id="remote-url"),
        pytest.param("file:///etc/passwd", id="local-file"),
        pytest.param("data:image/gif;base64,R0lGODlhAQABAIAAAAUEBA==", id="unsupported-mime"),
        pytest.param("data:image/png;base64,not-valid-base64!", id="invalid-base64"),
        pytest.param("data:image/png;base64,Zm9v", id="invalid-png"),
        pytest.param("data:image/png;base64," + ("A" * 196_609), id="encoded-over-limit"),
        pytest.param(
            "data:image/png;base64," + base64.b64encode(b"x" * (144 * 1024 + 1)).decode("ascii"),
            id="decoded-over-limit",
        ),
    ],
)
def test_renderer_ignores_invalid_oversized_or_remote_project_images_without_io(
    image_url,
    monkeypatch,
):
    value = snapshot()
    value["document"]["project_image_url"] = image_url
    baseline = render_project_document_pdf(snapshot(), logo_path=None)

    def fail(*_args, **_kwargs):
        raise AssertionError("renderer attempted external image access")

    monkeypatch.setattr("builtins.open", fail)
    first = render_project_document_pdf(value, logo_path=None)
    second = render_project_document_pdf(deepcopy(value), logo_path=None)

    assert first == second
    assert "Lobby Cempaka" in text(first)
    assert xobject_count(first) == xobject_count(baseline)


AGREED = {
    "lines": [
        {"description": "Mural kiri", "quantity": "10", "unit": "m²", "unit_price": 650_000, "line_total": 6_500_000, "commercial_meta": {"pricing_mode": "area_rate"}},
        {"description": "Mural kanan", "quantity": "8", "unit": "m²", "unit_price": 650_000, "line_total": 5_200_000, "commercial_meta": {"pricing_mode": "area_rate"}},
    ],
    "totals": {"subtotal": 11_700_000, "document_discount": 1_700_000, "taxable_base": 10_000_000, "tax": 0, "total": 10_000_000},
    "deposit_percent": "30",
}


def instalment(brand: str, description: str, amount: int) -> dict:
    value = branded(brand, invoice_kind="DP", due_date=None)
    value["lines"] = [{"description": description, "quantity": "1", "unit": "termin", "unit_price": amount, "line_total": amount}]
    value["totals"].update({"subtotal": amount, "taxable_base": amount, "total": amount})
    value["agreement"] = deepcopy(AGREED)
    return value


@pytest.mark.parametrize("brand", BRANDS)
def test_deposit_invoice_lists_the_agreed_work_and_asks_for_the_deposit(brand):
    content = flat(render_project_document_pdf(instalment(brand, "DP 30% — Mural Lobby", 3_000_000)))
    for expected in ("Mural kiri", "Mural kanan", "Subtotal Rp 11.700.000", "Rp 10.000.000", "30%", "Rp 3.000.000", "1234567890"):
        assert expected in content


@pytest.mark.parametrize("brand", BRANDS)
def test_later_instalments_ask_for_their_own_amount(brand):
    content = flat(render_project_document_pdf(instalment(brand, "Termin 2 Mural Lobby", 3_500_000)))
    assert "Termin 2" in content and "Rp 3.500.000" in content and "Mural kanan" in content
    assert "signature fee" not in content.lower() and "30%" not in content


def test_a_bill_worded_by_hand_is_printed_as_written():
    content = flat(render_project_document_pdf(instalment("hollawall", "Biaya tambahan scaffolding", 900_000)))
    assert "Biaya tambahan scaffolding" in content and "Mural kiri" not in content


@pytest.mark.parametrize("brand", BRANDS)
@pytest.mark.parametrize("repeats", [25, 400])
def test_long_item_descriptions_still_fit(brand, repeats):
    value = branded(brand, "quotation", prepared_by="Nadia", client_signatory="Arif")
    value["lines"][0]["description"] = "Pekerjaan dengan uraian panjang " * repeats + "SELESAI"
    pdf = render_project_document_pdf(value)
    assert "SELESAI" in text(pdf)
    assert "Nadia" in text(pdf) and "Arif" in text(pdf)
