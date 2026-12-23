"""Local-only commercial editor geometry; all API calls intercepted fixtures."""
import json
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from playwright.sync_api import expect
from tests.browser import dashboard_visual_acceptance_test as harness

EVIDENCE = Path(__file__).resolve().parents[2] / 'artifacts/commercial-responsive'

class CommercialResponsiveTests(unittest.TestCase):
    base_url: str

    @classmethod
    def setUpClass(cls):
        harness.DashboardVisualAcceptanceTests.setUpClass.__func__(cls)

    @classmethod
    def tearDownClass(cls):
        harness.DashboardVisualAcceptanceTests.tearDownClass.__func__(cls)

    new_page = harness.DashboardVisualAcceptanceTests.new_page

    def test_commercial_editors_across_breakpoints(self):
        EVIDENCE.mkdir(parents=True, exist_ok=True)
        measurements = []
        project = harness.PROJECT_IDS['Surabaya Office']
        for width, height in ((320, 720), (390, 844), (844, 390), (768, 1024), (1024, 768), (1440, 1000)):
            with self.subTest(width=width, height=height):
                context, page, errors = self.new_page(width, height)
                def projects(route):
                    data = harness.PROJECT_RECORDS[0] if 'action=get' in route.request.url else {'items': harness.PROJECT_RECORDS}
                    route.fulfill(json={'api_version':'dashboard.v1', 'data':data, 'meta':{'capabilities':{'reads_enabled':True,'project_document_writes_enabled':True}}})
                context.route('**/admin/api/projects.php**', projects)
                context.route('**/admin/api/write-session.php', lambda r: r.fulfill(json={'api_version':'dashboard.v1','data':{'csrf_token':'acceptance-csrf-token-0001','capabilities':{'writes_enabled':True,'project_document_writes_enabled':True}},'meta':{'capabilities':{'project_document_writes_enabled':True}}}))
                def documents(route):
                    action = parse_qs(urlparse(route.request.url).query).get('action',[''])[0]
                    data = {'items':[]}
                    if action == 'payment_summary':
                        data = {'project_id':project,'payment_status':'PAID','contract_total':2500000000,'invoiced_total':0,'unbilled_total':2500000000,'paid_total':0,'contract_outstanding':2500000000,'overpaid_total':0,'unapplied_total':0,'invoices':[]}
                    route.fulfill(json={'api_version':'dashboard.v1','data':data,'meta':{'capabilities':{'project_document_writes_enabled':True}}})
                context.route('**/admin/api/documents.php**', documents)
                offenders = '''() => [...document.querySelectorAll('.qi input:not([type=file]),.qi textarea,.qi select,.qi button,.qi output,.qi strong,.qi dd')].filter(e=>{const r=e.getBoundingClientRect();return r.width && (r.right>innerWidth+1||r.left< -1)}).map(e=>({tag:e.tagName,label:e.getAttribute('aria-label'),right:e.getBoundingClientRect().right}))'''
                for kind in ('invoice', 'quotation'):
                    if kind == 'invoice':
                        page.goto(self.base_url + f'/admin/#projects?project={project}&tab=documents')
                        page.get_by_role('button',name='Buat invoice',exact=True).click()
                        expect(page.get_by_role('heading',name='Invoice baru',exact=True)).to_be_visible()
                        page.get_by_label('Nominal item 1',exact=True).fill('2500000000')
                    else:
                        page.goto(self.base_url + f'/admin/#projects?project={project}&tab=documents')
                        page.get_by_role('button',name='Buat quotation',exact=True).click()
                        page.get_by_label('Jumlah item 1',exact=True).fill('1250.75')
                        page.get_by_label('Harga item 1',exact=True).fill('1850000')
                    page.get_by_label('Deskripsi item 1',exact=True).fill('Panel akustik penerimaan visual')
                    self.assertEqual(page.evaluate(offenders), [], f'{kind} {width}')
                    page.screenshot(path=str(EVIDENCE / f'{kind}-{width}x{height}.png'),full_page=True)
                    if width <= 1180:
                        page.get_by_role('tab', name='Pratinjau', exact=True).click()
                    sheet = page.get_by_role('article', name='Pratinjau ' + ('Invoice' if kind == 'invoice' else 'Quotation'))
                    expect(sheet).to_be_visible()
                    bounds = sheet.evaluate('''el => {
                        const box = (name) => el.querySelector(name).getBoundingClientRect();
                        return {head: box('.paper-head').bottom, parties: box('.paper-parties').top, lines: box('table').bottom, totals: box('.paper-totals').top, inside: el.scrollWidth <= el.clientWidth + 1};
                    }''')
                    self.assertLessEqual(bounds['head'], bounds['parties'])
                    self.assertLessEqual(bounds['lines'], bounds['totals'] + 1)
                    self.assertTrue(bounds['inside'])
                    measurements.append({'kind': kind, 'width': width, 'scroll': page.evaluate('document.documentElement.scrollWidth')})
                    self.assertLessEqual(measurements[-1]['scroll'], width + 1, kind)
                self.assertEqual(errors, [], str(errors))
                context.close()
        (EVIDENCE / 'geometry.json').write_text(json.dumps(measurements,indent=2))
