"""Local project finance layout, with all network responses replaced by fixtures."""
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect
from tests.browser import dashboard_visual_acceptance_test as harness


class ProjectFinanceCompactTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        harness.DashboardVisualAcceptanceTests.setUpClass.__func__(cls)

    @classmethod
    def tearDownClass(cls):
        harness.DashboardVisualAcceptanceTests.tearDownClass.__func__(cls)

    new_page = harness.DashboardVisualAcceptanceTests.new_page

    def test_compact_project_finance_on_desktop_and_mobile(self):
        output = Path('artifacts/project-finance')
        output.mkdir(parents=True, exist_ok=True)
        project_id = harness.PROJECT_IDS['Surabaya Office']
        for width, height in ((1440, 900), (390, 844)):
            with self.subTest(width=width):
                context, page, errors = self.new_page(width, height)

                def documents(route):
                    action = parse_qs(urlparse(route.request.url).query).get('action', [''])[0]
                    if action == 'payment_summary':
                        data = {'project_id': project_id, 'contract_total': 100000000, 'invoiced_total': 40000000,
                                'unbilled_total': 60000000, 'paid_total': 30000000, 'contract_outstanding': 70000000,
                                'overpaid_total': 0, 'unapplied_total': 0, 'payment_status': 'PARTIALLY_PAID', 'invoices': []}
                    else:
                        data = {'items': []}
                    route.fulfill(json={'api_version': 'dashboard.v1', 'data': data, 'meta': {'capabilities': {'reads_enabled': True}}})

                context.route('**/admin/api/documents.php**', documents)
                context.route('**/admin/api/evidence.php**', lambda route: route.fulfill(json={'api_version': 'dashboard.v1', 'data': {'items': []}, 'meta': {}}))
                page.goto(self.base_url + '/admin/#projects?project=' + project_id + '&tab=overview')
                # The 829ed39 release replaced the Laba Rugi/Arus Kas pane with the
                # cash summary overview; assert the live sections instead.
                expect(page.get_by_role('region', name='Ringkasan kas Surabaya Office')).to_be_visible()
                expect(page.get_by_role('region', name='Rincian kas berdasarkan kategori')).to_be_visible()
                page.screenshot(path=str(output / f'summary-{width}.png'), full_page=True)
                overflow = page.evaluate('''() => [...document.querySelectorAll('body *')].filter(e => {
                    const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 2 && getComputedStyle(e).position !== 'fixed';
                }).map(e => ({tag:e.tagName, className:String(e.className), width:e.getBoundingClientRect().width, right:e.getBoundingClientRect().right})).slice(0, 25)''')
                self.assertLessEqual(page.evaluate('document.documentElement.scrollWidth'), width + 1, str(overflow))
                self.assertEqual(errors, [])
                context.close()

    def test_cashflow_filters_by_project_identity(self):
        context, page, errors = self.new_page(1440, 900)
        page.goto(self.base_url + '/admin/#cashflow')
        selector = page.get_by_label('Filter Project arus kas')
        expect(selector).to_be_visible()
        selector.select_option(harness.PROJECT_IDS['Surabaya Office'])
        ledger = page.locator('.ops-ledger-section')
        expect(ledger.get_by_text('Termin pekerjaan utama')).to_be_visible()
        expect(ledger.get_by_text('Material dan vendor')).to_have_count(0)
        self.assertEqual(errors, [])
        context.close()

    def test_project_cash_details_render_without_integrity_banner(self):
        """Guards the production regression: canonical rows must satisfy the snapshot gate."""
        context, page, errors = self.new_page(1440, 900)
        project_id = harness.PROJECT_IDS['Surabaya Office']
        capabilities = {'reads_enabled': True}

        context.route('**/admin/api/documents.php**', lambda route: route.fulfill(json={
            'api_version': 'dashboard.v1', 'data': {'items': []}, 'meta': {'capabilities': capabilities}}))
        context.route('**/admin/api/evidence.php**', lambda route: route.fulfill(json={
            'api_version': 'dashboard.v1', 'data': {'items': []}, 'meta': {'capabilities': capabilities}}))
        page.goto(self.base_url + '/admin/#projects?project=' + project_id + '&tab=overview')
        region = page.get_by_role('region', name='Ringkasan kas Surabaya Office')
        expect(region).to_be_visible()
        expect(region.get_by_text('Kas masuk').first).to_be_visible()
        expect(page.get_by_text('Rincian kas belum dapat diverifikasi')).to_have_count(0)
        self.assertEqual(errors, [])
        context.close()
