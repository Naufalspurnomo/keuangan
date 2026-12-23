"""Catches text and controls that spill out of their box, collide, or break mid-word.

Every page is rendered with long names and large amounts, because the usual
fixtures are too short to expose layout defects. All API calls are intercepted.
"""
import copy
import json
import os
import unittest
from urllib.parse import parse_qs, urlparse

from tests.browser import dashboard_visual_acceptance_test as harness

HOLLA_NAMES = (
    "Kids Area Mural & Sticker", "Motion House - Wiyung", "Private Residential - Citraland Utama",
    "Dinas Kebudayaan dan Pariwisata Kabupaten Sidoarjo", "Mural Rumah Sakit Ibu dan Anak Kendangsari",
    "Kantor Pertanggungjawaban Administrasi", "Hotel Majapahit",
)
TEXTURIN_NAMES = (
    "Gloria Gazelle", "HE Residence", "Bizpark - Meja", "Slukiie", "Resort Nusa Dua - Panel Akustik Ballroom Utama",
    "Perumahan Grand Pakuwon Cluster Queensland",
)
WALLETS = {"HOLLA": "CV HB(101)", "TEXTURIN-Surabaya": "TX SBY(216)", "TEXTURIN-Bali": "TX BALI(087)"}


def _stress_data():
    records, summaries, rows = [], [], []
    names = [(name, "HOLLA") for name in HOLLA_NAMES]
    names += [(name, "TEXTURIN-Surabaya" if index % 2 else "TEXTURIN-Bali") for index, name in enumerate(TEXTURIN_NAMES)]
    for index, (name, company) in enumerate(names, start=1):
        project_id = f"00000000-0000-4000-8000-{index:012d}"
        started = f"2026-{10 + index % 3:02d}-{(index * 3) % 27 + 1:02d}"
        completed = index % 6 == 0
        records.append({
            **harness.PROJECT_RECORDS[0], "id": project_id, "name": name,
            "client_name": "PT Pembangunan Perumahan Nusantara Sejahtera" if index % 3 == 0 else "Ibu Ratna",
            "wallet": WALLETS[company], "company": company, "status": "completed" if completed else "active",
            "start_date": started, "completion_date": "2026-12-20" if completed else None,
        })
        amounts = (1_287_450_000 + index * 1_350_000, 864_275_500 + index * 975_000)
        for offset, (kind, amount) in enumerate(zip(("Pemasukan", "Pengeluaran"), amounts)):
            rows.append({
                "id": index * 10 + offset, "transaction_date": f"2026-12-{index + 5:02d}", "transaction_type": kind,
                "amount": amount, "admin_fee": 6_500 if offset else 0, "wallet": WALLETS[company], "company": company,
                "project": name, "project_id": project_id, "scope": "project",
                "category": "Termin" if not offset else "Transportasi & Akomodasi",
                "notes": "Pembayaran termin kedua pekerjaan mural lantai dasar" if not offset else "Material cat eksterior dan sewa scaffolding",
            })
        summaries.append({
            "name": name, "project_id": project_id, "portfolio": "Hollawall" if company == "HOLLA" else "Texturin",
            "net_cashflow": amounts[0] - amounts[1] - 6_500, "age_days": 20, "health": "healthy",
            "lifecycle_status": "completed" if completed else "active", "started_on": started, "first_activity_on": started,
            "completed_on": "2026-12-20" if completed else None, "transaction_count": 2, "last_activity_on": "2026-12-20",
            "wallet": WALLETS[company], "company": company, "cash_postings_reconciled": True,
        })
    for index, category in enumerate(("Gaji", "ATK", "Operasional Kantor", "Lain lain"), start=1):
        rows.append({
            "id": 900 + index, "transaction_date": f"2026-12-{index:02d}", "transaction_type": "Pengeluaran",
            "amount": 124_750_000 * index, "admin_fee": 0, "wallet": list(WALLETS.values())[index % 3], "company": "Hollawall",
            "project": None, "scope": "office", "category": category, "notes": "Pembayaran gaji dan tunjangan karyawan kantor",
        })
    for row in rows:
        row.update({
            "internal_movement": False, "source_key": f"fixture:{row['id']}", "transaction_version": 1,
            "canonical_transaction_id": f"00000000-0000-4000-9000-{row['id']:012d}",
            "canonical_transaction_root_id": f"00000000-0000-4000-9000-{row['id']:012d}",
        })
    snapshot = copy.deepcopy(harness.SNAPSHOT)
    snapshot["meta"].update({
        "as_of": "2026-12-23T05:00:00Z", "data_through": "2026-12-23",
        "sheets_sync": {"status": "failed", "last_synced_at": "2026-12-22T05:15:00+00:00"},
    })
    snapshot.update({
        "transactions": rows, "project_summaries": summaries,
        "wallets": [{"source_key": f"{name}:wallet:summary", "name": name, "balance": balance}
                    for name, balance in zip(WALLETS.values(), (2_868_900_000, -418_900_500, 1_250_000_000))],
        "debts": [{"source_key": f"HUTANG:{index}", "date": "2026-12-20", "amount": 1_285_500_000, "status": "OPEN",
                   "notes": "Talangan pembelian material proyek Kendangsari", "borrower": "TX BALI(087)", "lender": "CV HB(101)"} for index in (1, 2)],
        "cash_trend": [{"month": month, "balance": 3_220_000_000, "net_movement": 220_000_000} for month in ("2026-10", "2026-11", "2026-12")],
    })
    return records, snapshot


RECORDS, SNAPSHOT = _stress_data()
PROJECT_ID = RECORDS[3]["id"]
EVENT = {
    "event_key": "a" * 64, "provider": "wuzapi", "message_id": "3EB0C767D097B7C9A5F1D2E4B8A6", "event_type": "image",
    "is_group": True, "finance_signal": True, "payload_score": 9, "status": "needs_review_notified",
    "result_status": "ignored_finance_signal", "attempts": 2, "received_at": "2026-12-22T10:00:00Z", "updated_at": "2026-12-22T10:05:00Z",
}


def _attendance():
    point = {"occurred_at": "2026-12-23T01:10:00Z", "latitude": -7.28, "longitude": 112.73, "accuracy_m": 12,
             "photo_url": "/admin/api/presensi-photo.php?id=x", "whatsapp_delivery": {"status": "sent", "attempts": 1}}
    records = [{
        "id": f"prs-{index}", "employee_id": f"emp-{index}", "employee_name": name, "destination_type": "project",
        "destination_id": PROJECT_ID, "destination_name": RECORDS[3]["name"], "project_id": PROJECT_ID, "project_name": RECORDS[3]["name"],
        "check_in": {**point, "id": f"in-{index}"}, "check_out": {**point, "id": f"out-{index}"} if index else None,
        "status": "completed" if index else "active", "duration_minutes": 605 if index else None,
    } for index, name in enumerate(("Muhammad Firmansyah Kurniawan", "Rani"))]
    return {
        "records": records,
        "summary": {"total": 2, "active": 1, "completed": 1, "people": 2, "completed_minutes": 605,
                    "employees": [{"id": f"emp-{i}", "name": r["employee_name"], "sessions": 1, "minutes": 605, "days": 1, "destinations": 1} for i, r in enumerate(records)],
                    "destinations": [{"name": RECORDS[3]["name"], "destination_id": PROJECT_ID, "destination_type": "project", "sessions": 2, "minutes": 605, "people": 2}]},
        "pagination": {"limit": 50, "offset": 0, "next_offset": None},
    }


ROUTES = (
    "overview", "cashflow", "wallets", "projects", "office", "debts", "reports", "presensi", "presensi?view=karyawan", "inbox-reviews", "agent",
    *(f"projects?project={PROJECT_ID}&tab={tab}" for tab in ("overview", "transactions", "debts", "profitability", "documents", "presensi", "audit")),
)
VIEWPORTS = ((360, 740, "light"), (390, 844, "dark"), (768, 1024, "light"), (1024, 768, "dark"), (1280, 800, "light"), (1440, 900, "dark"), (1920, 1080, "light"))

DETAIL = f"projects?project={PROJECT_ID}&tab="
DIALOGS = (
    ("project-baru", "projects", ("Buat Project",)), ("project-hapus", "projects", ("Hapus permanen Bizpark - Meja",)),
    ("biaya-kantor", "office", ("Biaya kantor",)), ("biaya-hapus", "office", ("Hapus transaksi Pembayaran gaji dan tunjangan karyawan kantor",)),
    ("hutang-baru", "debts", ("Tambah hutang",)), ("hutang-bayar", "debts", ("Bayar hutang Talangan pembelian material proyek Kendangsari",)),
    ("transaksi-baru", DETAIL + "transactions", ("Tambah transaksi",)),
    ("transaksi-ubah", DETAIL + "transactions", ("Ubah transaksi Material cat eksterior dan sewa scaffolding",)),
    ("project-batal", DETAIL + "overview", ("Batalkan Project",)),
    ("project-ubah", DETAIL + "overview", ("Ubah Project",)), ("qr-presensi", DETAIL + "presensi", ("QR Presensi",)),
    ("karyawan-baru", "presensi?view=karyawan", ("Karyawan", "Tambah karyawan")),
    ("karyawan-nonaktif", "presensi?view=karyawan", ("Karyawan", "Nonaktifkan Muhammad Firmansyah Kurniawan")),
    ("pesan-abaikan", "inbox-reviews", ("Buka Foto, 22 Des 2026, 17.00", "Abaikan")),
)
BACKDROP = r"""() => {
  const dialog = [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].pop();
  const backdrop = dialog.closest('.modal-backdrop,.finance-modal-backdrop,.delete-dialog-backdrop'), found = [];
  if (!backdrop) return ['dialog has no shared backdrop'];
  const b = backdrop.getBoundingClientRect(), d = dialog.getBoundingClientRect(), style = getComputedStyle(backdrop);
  if (b.left > 0 || b.top > 0 || b.right < innerWidth || b.bottom < innerHeight) found.push(`backdrop covers ${b.width}x${b.height} of ${innerWidth}x${innerHeight}`);
  for (const [x, y] of [[3, 3], [innerWidth - 4, 3], [3, innerHeight - 4]]) if (!backdrop.contains(document.elementFromPoint(x, y))) found.push(`page shows above the backdrop at ${x},${y}`);
  if (style.backgroundColor !== 'rgba(6, 14, 18, 0.68)' || style.backdropFilter !== 'none') found.push(`backdrop looks different: ${style.backgroundColor} ${style.backdropFilter}`);
  if (d.left < 0 || d.right > innerWidth || (d.bottom > innerHeight && !/auto|scroll/.test(style.overflowY + getComputedStyle(dialog).overflowY))) found.push('dialog is cut off by the screen');
  return found;
}"""

DEFECTS = r"""() => {
  const root = document.querySelector('[role=dialog],[role=alertdialog]') ?? document.querySelector('.app-shell');
  const found = [], boxes = [];
  const name = el => el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '');
  const report = (kind, el, text, extra) => found.push(`${kind} | ${name(el)} | ${text.trim().slice(0, 48)} | ${extra}`);
  const hiddenText = el => el.closest('.sr-only,.visually-hidden,option,svg,noscript,.app-notification-region') || !el.checkVisibility({opacityProperty: true, visibilityProperty: true});
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement, text = node.textContent;
    if (!text.trim() || !el || hiddenText(el)) continue;
    const range = document.createRange(); range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1);
    if (!rects.length) continue;
    const rect = {left: Math.min(...rects.map(r => r.left)), right: Math.max(...rects.map(r => r.right)), top: Math.min(...rects.map(r => r.top)), bottom: Math.max(...rects.map(r => r.bottom))};
    let hidden = false;
    for (let box = el; box && box !== document.body && !hidden; box = box.parentElement) {
      const style = getComputedStyle(box), b = box.getBoundingClientRect();
      hidden = !['inline', 'contents'].includes(style.display) && (b.width <= 1 || b.height <= 1 || style.clipPath !== 'none' || (style.clip !== 'auto' && style.position === 'absolute'));
    }
    if (hidden) continue;
    let clipped = false;
    for (let box = el; box && box !== document.body; box = box.parentElement) {
      const style = getComputedStyle(box), b = box.getBoundingClientRect();
      if (style.display === 'inline' || style.display === 'contents') continue;
      if (/auto|scroll/.test(style.overflowX)) { if (rect.right > b.right + 1) clipped = true; break; }
      const ellipsis = style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none';
      if (/hidden|clip/.test(style.overflowX)) {
        if (ellipsis) { clipped = true; break; }
        if (rect.right > b.right + 1 || rect.left < b.left - 1) report('cut', box, text, `${Math.round(Math.max(rect.right - b.right, b.left - rect.left))}px`);
        break;
      }
      const framed = parseFloat(style.borderRightWidth) > 0 || parseFloat(style.borderLeftWidth) > 0 || (style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor !== 'transparent');
      const control = box.matches('button,a,[role=dialog],[role=alertdialog],[class*=chip],[class*=badge]') && framed ? 3 : -1;
      if (framed && (rect.right > b.right - control || rect.left < b.left + control)) { report('spill', box, text, `${Math.round(Math.max(rect.right - b.right, b.left - rect.left))}px`); break; }
      if (style.position === 'fixed') break;
    }
    for (const match of text.matchAll(/[\p{L}\p{N}.,]+/gu)) {
      if (match[0].length > 22) continue;
      range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
      const tops = new Set([...range.getClientRects()].filter(r => r.width > 1).map(r => Math.round(r.top / 4)));
      const cardWidth = el.closest('.vertical-project-bar')?.clientWidth ?? Infinity;
      if (tops.size > 1 && match[0].length * 7 < cardWidth) report('broken-word', el, text, match[0]);
    }
    if (!clipped && !el.closest('.recharts-wrapper,.sidebar')) for (const r of rects) boxes.push({el, text, r});
  }
  const sticky = el => { for (let e = el; e; e = e.parentElement) if (/sticky|fixed/.test(getComputedStyle(e).position)) return true; return false; };
  const plain = boxes.filter(b => !sticky(b.el));
  for (let i = 0; i < plain.length; i++) for (let j = i + 1; j < plain.length; j++) {
    const a = plain[i], b = plain[j];
    if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
    const x = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), y = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
    if (x > 2 && y > 5) report('collision', a.el, a.text, `with "${b.text.trim().slice(0, 30)}"`);
  }
  const pen = document.createElement('canvas').getContext('2d');
  for (const field of root.querySelectorAll('select,input[placeholder]')) {
    if (!field.checkVisibility({visibilityProperty: true})) continue;
    const style = getComputedStyle(field), text = field.matches('select') ? field.selectedOptions[0]?.textContent ?? '' : field.placeholder;
    pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const room = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - (field.matches('select') && style.appearance !== 'none' ? 16 : 0);
    if (field.clientWidth > 4 && text.length <= 24 && pen.measureText(text).width > room + 1) report('field-cut', field, text, `${Math.round(pen.measureText(text).width - room)}px`);
  }
  for (const button of root.querySelectorAll('button')) if (button.checkVisibility() && getComputedStyle(button).borderTopStyle === 'outset') report('unstyled', button, button.textContent, 'browser default look');
  const page = document.documentElement.scrollWidth - innerWidth;
  if (page > 0) found.push(`page-overflow | html | | ${page}px`);
  return [...new Set(found)];
}"""


class DashboardLayoutIntegrityTests(unittest.TestCase):
    base_url: str

    @classmethod
    def setUpClass(cls):
        harness.DashboardVisualAcceptanceTests.setUpClass.__func__(cls)

    @classmethod
    def tearDownClass(cls):
        harness.DashboardVisualAcceptanceTests.tearDownClass.__func__(cls)

    new_page = harness.DashboardVisualAcceptanceTests.new_page

    def open(self, width, height, theme, sync="failed"):
        context, page, _errors = self.new_page(width, height, theme)
        page.clock.set_fixed_time("2026-12-23T05:20:00Z")
        capabilities = {"reads_enabled": True, "project_document_writes_enabled": True, "transaction_correction_reversal": True, "hard_delete": True}

        def reply(pattern, body):
            context.route(f"**/admin/api/{pattern}**", lambda route: route.fulfill(json=body(route.request.url) if callable(body) else body))

        def projects(url):
            project_id = parse_qs(urlparse(url).query).get("project_id", [""])[0]
            data = next((r for r in RECORDS if r["id"] == project_id), None) if "action=get" in url else {"items": RECORDS}
            return {"api_version": "dashboard.v1", "data": data, "meta": {"capabilities": capabilities}}

        def documents(url):
            data = {"items": []}
            if "payment_summary" in url:
                data = {"project_id": PROJECT_ID, "payment_status": "NOT_CONTRACTED", "contract_amount": 0, "invoiced_amount": 0,
                        "received_amount": 0, "outstanding_amount": 0, "invoices": []}
            return {"api_version": "dashboard.v1", "data": data, "meta": {"capabilities": capabilities}}

        snapshot = copy.deepcopy(SNAPSHOT)
        snapshot["meta"]["sheets_sync"]["status"] = sync
        reply("snapshot.php", snapshot)
        reply("projects.php", projects)
        reply("documents.php", documents)
        reply("write-session.php", {"api_version": "dashboard.v1", "data": {"csrf_token": "acceptance-csrf-token-0001", "capabilities": {
            "writes_enabled": True, "canonical_finance_writes_enabled": True, "canonical_debt_writes_enabled": True, **capabilities}}, "meta": {"capabilities": capabilities}})
        reply("presensi-all.php", {"version": "presensi.admin.feed.v1", **_attendance()})
        reply("presensi.php", {"version": "presensi.admin.v1", **_attendance()})
        reply("presensi-employees.php", {"version": "presensi.employees.v1", "csrf": "form", "employees": [
            {"id": "emp-0", "name": "Muhammad Firmansyah Kurniawan", "active": True, "revision": "1"}, {"id": "emp-1", "name": "Rani", "active": False, "revision": "1"}]})
        reply("inbox-reviews.php", lambda url: {"api_version": "dashboard.v1", "data": {
            **EVENT, "body_text": "Pelunasan mural Kendangsari 1.285.500.000 dari Ibu Ratna", "quoted_message_id": None, "media_available": True,
        } if "action=detail" in url else {
            "items": [EVENT], "writes_enabled": True, "allowed_actions": ["ignore", "confirm_processed"], "total": 1, "offset": 0, "limit": 25, "has_more": False}})
        reply("agent.php", {"api_version": "dashboard.v1", "data": {"providers": [], "ready": False, "conversations": [], "memories": [], "active_run": None, "writes_enabled": True}})
        return context, page

    def test_no_page_spills_collides_or_breaks_words(self):
        shots = os.environ.get("LAYOUT_SHOTS")
        only = [int(value) for value in os.environ.get("LAYOUT_WIDTHS", "").split(",") if value]
        for width, height, theme in VIEWPORTS:
            if only and width not in only:
                continue
            context, page = self.open(width, height, theme)
            page.goto(f"{self.base_url}/#overview", wait_until="domcontentloaded")
            page.get_by_role("heading", name="Dashboard", exact=True).wait_for()
            page.evaluate("document.fonts.ready")
            for route in ROUTES:
                with self.subTest(width=width, theme=theme, route=route.replace(PROJECT_ID, "id")):
                    page.goto(f"{self.base_url}/#{route}")
                    page.wait_for_timeout(350)
                    if shots:
                        label = route.replace(f"projects?project={PROJECT_ID}&tab=", "detail-").replace("?view=", "-")
                        page.screenshot(path=f"{shots}/{width}-{label}.png", full_page=True)
                    self.assertEqual(page.evaluate(DEFECTS), [])
            context.close()

    def test_dialogs_dim_the_whole_screen_and_fit(self):
        shots = os.environ.get("LAYOUT_SHOTS")
        only = [int(value) for value in os.environ.get("LAYOUT_WIDTHS", "").split(",") if value]
        for width, height, theme in VIEWPORTS:
            if width not in (only or (360, 768, 1440)):
                continue
            context, page = self.open(width, height, theme, sync="synced")
            for name, route, steps in DIALOGS:
                with self.subTest(width=width, theme=theme, dialog=name):
                    page.goto("about:blank")
                    page.goto(f"{self.base_url}/#{route}", wait_until="domcontentloaded")
                    for index, step in enumerate(steps):
                        if name == "pesan-abaikan" and index:
                            page.get_by_label("Catatan").fill("Bukan transaksi")
                        page.locator("main").get_by_role("button", name=step, exact=True).first.click(timeout=5000)
                    page.locator("[role=dialog],[role=alertdialog]").last.wait_for(timeout=5000)
                    page.wait_for_timeout(350)
                    if shots:
                        page.screenshot(path=f"{shots}/{width}-dialog-{name}.png")
                    self.assertEqual(page.evaluate(BACKDROP) + page.evaluate(DEFECTS), [])
            context.close()


if __name__ == "__main__":
    unittest.main()
