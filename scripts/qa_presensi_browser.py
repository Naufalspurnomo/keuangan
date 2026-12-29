#!/usr/bin/env python3
from __future__ import annotations

import contextlib
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import requests
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(os.environ.get(
    'PRESENSI_QA_OUTPUT',
    ROOT / 'artifacts' / 'presensi-browser-qa' / f'{os.getpid()}-{time.time_ns()}',
))
EMPLOYEE_ID = 'pegawai-1'
EMPLOYEE_NAME = 'Pegawai 1'
PROJECT_ID = '11111111-1111-4111-8111-111111111111'
OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222222'
OUTBOX_SECRET = 'browser-test-outbox-secret-at-least-32-chars'
LAT = -7.3546465
LON = 112.7826242


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return int(sock.getsockname()[1])


def php_config() -> str:
    return f'''<?php
return [
  'username' => 'admin',
  'password_hash' => password_hash('browser-test-password', PASSWORD_DEFAULT),
  'proxy_token' => 'browser-test-token',
  'upstream_snapshot_url' => 'https://example.com/snapshot',
];
'''


def presensi_config(catalog_url: str) -> str:
    return f'''<?php
return [
  'retention_days' => 90,
  'outbox_shared_secret' => '{OUTBOX_SECRET}',
  'project_catalog_url' => '{catalog_url}',
  'employees' => [
    ['id' => 'pegawai-1', 'name' => 'Pegawai 1'],
    ['id' => 'pegawai-2', 'name' => 'Pegawai 2'],
    ['id' => 'pegawai-3', 'name' => 'Pegawai 3'],
  ],
];
'''


@contextlib.contextmanager
def server():
    tmp = Path(tempfile.mkdtemp(prefix='hollawall-presensi-browser-'))
    provenance = tmp / 'provenance.json'
    presensi_release = tmp / 'presensi-release'
    admin_release = tmp / 'admin-release'
    dashboard_dist = tmp / 'dashboard-dist'
    qa_revision = '1111111111111111111111111111111111111111'
    try:
        provenance.write_text(json.dumps({
            'schema': 'hollawall.release-provenance/v1',
            'dirty': False,
            'implementation_head_sha': qa_revision,
            'required_baseline_sha': '0000000000000000000000000000000000000000',
            'dependency_lockfiles': {'qa.lock': 'local-browser-qa'},
            'submodules': [],
        }), encoding='utf-8')
        subprocess.run([
            sys.executable, 'scripts/build_rumahweb_presensi_release.py',
            '--output', str(presensi_release),
            '--provenance', str(provenance),
            '--artifact-revision', qa_revision,
        ], cwd=ROOT, check=True)
        subprocess.run([
            sys.executable, 'scripts/build_rumahweb_admin_release.py',
            '--output', str(admin_release),
            '--provenance', str(provenance),
            '--artifact-revision', qa_revision,
            '--dashboard-dist', str(dashboard_dist),
        ], cwd=ROOT, check=True)
        public = tmp / 'public_html'
        public.mkdir()
        shutil.copytree(presensi_release / 'presensi', public / 'presensi')
        shutil.copytree(presensi_release / 'legacy', public / 'absen')
        shutil.copytree(admin_release / 'admin', public / 'admin')
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    projects = [
        {'id': PROJECT_ID, 'name': 'Griya Wellness Center', 'company': 'Holla'},
        {'id': OTHER_PROJECT_ID, 'name': 'Fajar Distribution Hub', 'company': 'Texturin Surabaya'},
    ]

    class CatalogHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != '/internal/presensi/projects' or self.headers.get('X-Presensi-Secret') != OUTBOX_SECRET:
                self.send_response(401); self.end_headers(); return
            body = json.dumps({'version': 'presensi.projects.v1', 'projects': projects}).encode()
            self.send_response(200); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)

        def log_message(self, format, *args):
            del format, args

    catalog = ThreadingHTTPServer(('127.0.0.1', 0), CatalogHandler)
    catalog_thread = threading.Thread(target=catalog.serve_forever, daemon=True)
    catalog_thread.start()
    catalog_url = f'http://127.0.0.1:{catalog.server_port}/internal/presensi/projects'
    (tmp / '.hollawall-admin.php').write_text(php_config(), encoding='utf-8')
    (tmp / '.hollawall-admin.php').chmod(0o600)
    (tmp / '.hollawall-presensi.php').write_text(presensi_config(catalog_url), encoding='utf-8')
    (tmp / '.hollawall-presensi.php').chmod(0o600)
    port = free_port()
    env = {**os.environ, 'HOLLAWALL_ADMIN_CONFIG': str(tmp / '.hollawall-admin.php'), 'HOLLAWALL_PRESENSI_CONFIG': str(tmp / '.hollawall-presensi.php')}
    proc = subprocess.Popen(['php', '-S', f'127.0.0.1:{port}', '-t', str(public)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f'http://127.0.0.1:{port}'
    try:
        for _ in range(50):
            try:
                requests.get(base + '/presensi/api/bootstrap.php', timeout=.25)
                break
            except requests.RequestException:
                time.sleep(.1)
        yield base, tmp, projects
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
        catalog.shutdown()
        catalog.server_close()
        catalog_thread.join(timeout=5)
        shutil.rmtree(tmp, ignore_errors=True)


def assert_no_errors(errors: list[str]) -> None:
    assert not errors, errors


def login_employee(page) -> None:
    expect(page.get_by_role('heading', name='Masuk')).to_be_visible()
    page.get_by_label('Nama pegawai').fill(EMPLOYEE_NAME)
    page.get_by_role('button', name='Masuk').click()
    expect(page.locator('#presensi-card')).to_be_visible(timeout=10000)
    expect(page.locator('#employee-greeting')).to_contain_text('Pegawai 1')


def select_project(page, project_id: str, company_key: str = 'holla') -> None:
    page.locator(f'.company-choice[data-company-key="{company_key}"]').click()
    page.locator(f'.project-choice[data-destination-id="{project_id}"]').click()


def fake_camera_file() -> Path:
    path = Path(tempfile.gettempdir()) / 'hollawall-presensi-camera.y4m'
    width, height = 320, 240
    colors = [(242, 107, 45), (26, 163, 168), (247, 244, 238), (23, 32, 51)]
    y_plane = bytearray(width * height)
    u_plane = bytearray((width // 2) * (height // 2))
    v_plane = bytearray((width // 2) * (height // 2))
    def yuv(rgb):
        r, g, b = rgb
        return (
            max(0, min(255, round(.257 * r + .504 * g + .098 * b + 16))),
            max(0, min(255, round(-.148 * r - .291 * g + .439 * b + 128))),
            max(0, min(255, round(.439 * r - .368 * g - .071 * b + 128))),
        )
    converted = [yuv(color) for color in colors]
    for y in range(height):
        for x in range(width):
            band = min(3, x * 4 // width)
            luminance, _, _ = converted[band]
            if 90 < x < 230 and 65 < y < 175:
                luminance = min(235, luminance + 20)
            y_plane[y * width + x] = luminance
    for y in range(height // 2):
        for x in range(width // 2):
            band = min(3, x * 4 // (width // 2))
            _, u, v = converted[band]
            offset = y * (width // 2) + x
            u_plane[offset] = u
            v_plane[offset] = v
    frame = b'FRAME\n' + bytes(y_plane) + bytes(u_plane) + bytes(v_plane)
    path.write_bytes(f'YUV4MPEG2 W{width} H{height} F10:1 Ip A1:1 C420jpeg\n'.encode() + frame * 300)
    return path


def run() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    results = {'employee': {}, 'dashboard': {}, 'events': []}
    with server() as (base, account_root, projects), sync_playwright() as p:
        camera = fake_camera_file()
        chrome_candidates = [
            shutil.which('chromium'), shutil.which('chromium-browser'),
            shutil.which('google-chrome'), shutil.which('google-chrome-stable'),
            shutil.which('chrome'),
            str(Path(os.environ.get('PROGRAMFILES', '')) / 'Google/Chrome/Application/chrome.exe'),
            str(Path(os.environ.get('PROGRAMFILES(X86)', '')) / 'Google/Chrome/Application/chrome.exe'),
            str(Path(os.environ.get('LOCALAPPDATA', '')) / 'Google/Chrome/Application/chrome.exe'),
        ]
        chrome = next((path for path in chrome_candidates if path and Path(path).is_file()), None)
        if not chrome:
            raise RuntimeError('Chromium/Chrome executable is unavailable')
        browser = p.chromium.launch(headless=True, executable_path=chrome, args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', f'--use-file-for-fake-video-capture={camera}'])

        camera_denied = browser.new_context(viewport={'width': 320, 'height': 720}, geolocation={'latitude': LAT, 'longitude': LON, 'accuracy': 12}, permissions=['geolocation'])
        camera_denied.add_init_script("navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'))")
        camera_page = camera_denied.new_page()
        camera_page.goto(base + '/presensi/', wait_until='networkidle')
        login_employee(camera_page)
        assert camera_page.locator('#open-camera').is_disabled()
        expect(camera_page.locator('#action-badge')).not_to_contain_text('MENYIAPKAN FORM', timeout=10000)
        assert camera_page.locator('#camera-requirements').inner_text() == 'Pilih tujuan kerja terlebih dahulu.'
        expect(camera_page.locator('.company-choice[data-company-key="hojja"]')).to_be_disabled()
        expect(camera_page.locator('#office-choice')).to_be_visible()
        select_project(camera_page, PROJECT_ID)
        camera_page.get_by_role('button', name='Buka kamera').click()
        expect(camera_page.locator('#notice')).to_contain_text('Izinkan Kamera', timeout=10000)
        assert camera_page.locator('#submit-presensi').is_disabled()
        assert camera_page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')
        camera_page.screenshot(path=str(OUT / 'employee-camera-denied-320.png'), full_page=True)
        camera_denied.close()

        location_denied = browser.new_context(viewport={'width': 390, 'height': 844}, permissions=['camera'])
        location_denied.add_init_script("Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition: (_ok, fail) => fail({ code: 1, message: 'denied' }) } })")
        location_page = location_denied.new_page()
        location_page.goto(base + '/presensi/', wait_until='networkidle')
        login_employee(location_page)
        select_project(location_page, PROJECT_ID)
        location_page.get_by_role('button', name='Buka kamera').click()
        location_page.get_by_role('button', name='Ambil selfie & lokasi').click()
        expect(location_page.locator('#notice')).to_contain_text('Izinkan Lokasi', timeout=10000)
        assert location_page.locator('#submit-presensi').is_disabled()
        location_page.screenshot(path=str(OUT / 'employee-location-denied-390.png'), full_page=True)
        location_denied.close()
        results['denial_paths'] = {'camera_320': 'PASS', 'location_390': 'PASS'}

        context = browser.new_context(
            viewport={'width': 390, 'height': 844},
            geolocation={'latitude': LAT, 'longitude': LON, 'accuracy': 12},
            permissions=['camera', 'geolocation'],
        )
        page = context.new_page()
        errors: list[str] = []
        intentional_submit_drop = {'active': False}
        intentional_session_fault = {'active': False}
        page.on('console', lambda msg: None if (intentional_submit_drop['active'] or intentional_session_fault['active']) and msg.type == 'error' else errors.append(f'console:{msg.type}:{msg.text}') if msg.type == 'error' else None)
        page.on('pageerror', lambda exc: errors.append(f'page:{exc}'))
        page.on('requestfailed', lambda req: None if (intentional_submit_drop['active'] and req.url.endswith('/presensi/api/submit.php')) or (intentional_session_fault['active'] and req.failure == 'net::ERR_ABORTED') else errors.append(f'request:{req.url}:{req.failure}'))
        page.goto(base + f'/presensi/?project_id={PROJECT_ID}', wait_until='networkidle')
        login_employee(page)
        assert page.locator('#presensi-card').is_visible()

        intentional_session_fault['active'] = True
        page.route('**/presensi/api/destinations.php', lambda route: route.fulfill(
            status=503,
            content_type='application/json',
            body=json.dumps({'error': {'code': 'project_catalog_unavailable', 'message': 'Daftar Project aktif belum tersedia. Coba lagi.'}}),
        ), times=1)
        page.reload(wait_until='domcontentloaded')
        expect(page.locator('#presensi-card')).to_be_visible(timeout=5000)
        expect(page.locator('#employee-greeting')).to_contain_text(EMPLOYEE_NAME)
        expect(page.locator('#notice')).to_contain_text('Daftar Project aktif belum tersedia', timeout=5000)
        page.locator('#notice').get_by_role('button', name='Coba lagi').click()
        expect(page.locator('#action-badge')).to_have_text('CHECK-IN', timeout=10000)

        page.route('**/presensi/api/session.php', lambda route: route.fulfill(
            status=503,
            content_type='application/json',
            body=json.dumps({'error': {'code': 'session_unavailable', 'message': 'Sesi presensi belum tersedia.'}}),
        ), times=1)
        page.reload(wait_until='domcontentloaded')
        expect(page.locator('#session-loader-title')).to_have_text('Sesi belum terhubung', timeout=5000)
        expect(page.locator('#session-retry')).to_be_visible()
        page.locator('#session-retry').click()
        expect(page.locator('#presensi-card')).to_be_visible(timeout=10000)
        expect(page.locator('#employee-greeting')).to_contain_text(EMPLOYEE_NAME)

        page.route('**/presensi/api/session.php', lambda route: route.fulfill(
            status=200,
            content_type='application/json',
            body=json.dumps({'version': 'presensi.session.v1', 'authenticated': False, 'employee': None, 'csrf': 'expired-session-csrf'}),
        ), times=1)
        page.reload(wait_until='domcontentloaded')
        expect(page.locator('#login-card')).to_be_visible(timeout=5000)
        expect(page.locator('#session-loader')).to_be_hidden()
        page.reload(wait_until='domcontentloaded')
        expect(page.locator('#presensi-card')).to_be_visible(timeout=10000)
        expect(page.locator('#employee-greeting')).to_contain_text(EMPLOYEE_NAME)
        page.wait_for_load_state('networkidle')
        intentional_session_fault['active'] = False
        results['session_lifecycle'] = {
            'initial_loader': 'PASS',
            'valid_cookie_restore': 'PASS',
            'catalog_failure_retry': 'PASS',
            'session_failure_retry': 'PASS',
            'expired_session_login': 'PASS',
        }

        expect(page.locator('#action-badge')).to_have_text('CHECK-IN')
        expect(page.locator('#project')).to_have_value(PROJECT_ID)
        expect(page.locator('#selected-name')).to_contain_text('Griya Wellness Center')
        assert page.locator('#submit-presensi').is_disabled()
        assert page.locator('#employee-name').count() == 1
        assert page.locator('#project option').all_text_contents() == [
            'Pilih Kantor atau Project aktif', 'Kantor',
            'Griya Wellness Center · Holla', 'Fajar Distribution Hub · Texturin Surabaya',
        ]
        expect(page.locator('#project')).to_be_enabled()
        assert page.locator('#office-choice').is_hidden()
        expect(page.locator('#open-camera')).to_be_enabled()
        page.evaluate("""() => {
          const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
          window.__cameraCalls = 0
          navigator.mediaDevices.getUserMedia = (...args) => { window.__cameraCalls += 1; return original(...args) }
          document.querySelector('#open-camera').click()
          document.querySelector('#open-camera').click()
        }""")
        expect(page.get_by_role('button', name='Ambil selfie & lokasi')).to_be_enabled(timeout=10000)
        assert page.evaluate('window.__cameraCalls') == 1
        page.get_by_role('button', name='Ambil selfie & lokasi').click()
        expect(page.locator('#submit-presensi')).to_be_enabled(timeout=20000)
        assert 'Akurasi' in page.locator('#location-detail').inner_text()
        page.screenshot(path=str(OUT / 'employee-proof-ready-390.png'), full_page=True)
        page.set_viewport_size({'width': 320, 'height': 720})
        assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')
        assert page.locator('#project').evaluate('(node) => node.getBoundingClientRect().height >= 44')
        assert page.locator('#submit-presensi').evaluate('(node) => node.getBoundingClientRect().height >= 44')
        page.screenshot(path=str(OUT / 'employee-proof-ready-320.png'), full_page=True)
        page.set_viewport_size({'width': 390, 'height': 844})
        def drop_committed_response(route):
            response = route.fetch()
            assert response.status == 201
            route.fulfill(
                status=503,
                content_type='application/json',
                body=json.dumps({'error': {'code': 'synthetic_gateway_failure', 'message': 'Synthetic lost success response.'}}),
            )
        intentional_submit_drop['active'] = True
        page.route('**/presensi/api/submit.php', drop_committed_response, times=1)
        page.get_by_role('button', name='Kirim Check-in').click()
        expect(page.locator('#action')).to_have_value('check_out', timeout=20000)
        expect(page.locator('#project')).to_have_value(PROJECT_ID)
        intentional_submit_drop['active'] = False
        page.screenshot(path=str(OUT / 'employee-mobile-checkin.png'), full_page=True)
        event_path = account_root / '.hollawall-presensi' / 'events.json'
        qa_events = json.loads(event_path.read_text(encoding='utf-8'))
        qa_events[0]['occurred_at'] = time.strftime('%Y-%m-%dT%H:%M:%S+00:00', time.gmtime(time.time() - 3900))
        event_path.write_text(json.dumps(qa_events, indent=2) + '\n', encoding='utf-8')
        event_path.chmod(0o600)

        projects[:] = [project for project in projects if project['id'] != PROJECT_ID]
        page.reload(wait_until='networkidle')
        expect(page.locator('#action')).to_have_value('check_out', timeout=20000)
        page.get_by_role('button', name='Keluar').click()
        login_employee(page)
        expect(page.locator('#action')).to_have_value('check_out', timeout=20000)
        assert page.locator('#project').input_value() == PROJECT_ID
        historical_label = page.locator('#project option:checked').inner_text()
        assert historical_label.startswith('Griya Wellness Center ·'), historical_label
        assert page.locator('#project').is_disabled()
        page.get_by_role('button', name='Buka kamera').click()
        page.get_by_role('button', name='Ambil selfie & lokasi').click()
        expect(page.locator('#submit-presensi')).to_be_enabled(timeout=20000)
        page.get_by_role('button', name='Kirim Check-out').click()
        expect(page.locator('#notice')).to_contain_text('berhasil', ignore_case=True, timeout=20000)
        results['employee'] = {'mobile_320': 'PASS', 'mobile_390': 'PASS', 'camera_required': True, 'location_required': True, 'proof_ready': 'PASS', 'check_in': 'PASS', 'check_out': 'PASS', 'overflow': page.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth')}
        assert results['employee']['overflow'] is False
        assert_no_errors(errors)

        admin = context.new_page()
        admin_errors: list[str] = []
        admin.on('console', lambda msg: admin_errors.append(f'console:{msg.type}:{msg.text}') if msg.type == 'error' else None)
        admin.on('pageerror', lambda exc: admin_errors.append(f'page:{exc}'))
        admin.on('requestfailed', lambda req: admin_errors.append(f'request:{req.url}:{req.failure}'))
        admin.on('response', lambda response: admin_errors.append(f'http:{response.status}:{response.url}') if response.status >= 400 else None)
        admin.set_viewport_size({'width': 1440, 'height': 1000})
        snapshot = {
            'version': 'dashboard.snapshot.v1',
            'meta': {'as_of': '2026-11-05T12:00:00Z', 'data_through': '2026-11-05', 'source': 'qa', 'source_status': 'live', 'freshness': 'fresh', 'data_completeness': {'valid_rows': 1, 'invalid_rows': 0, 'completeness_pct': 100}},
            'overview': {'metrics': {'cash_balance': 0, 'operating_inflow': 0, 'operating_outflow': 0, 'net_operating_cashflow': 0, 'open_internal_debt': 0, 'project_cashflow': 0}, 'counts': {'valid_rows': 1, 'invalid_rows': 0}, 'labels': {}, 'drilldowns': {}},
            'wallets': [], 'transactions': [], 'debts': [], 'cash_trend': [],
            'project_summaries': [{'name': 'Griya Wellness Center', 'project_id': PROJECT_ID, 'source_key_first': PROJECT_ID, 'wallet': 'CV HB(101)', 'company': 'HOLLA', 'cash_postings_reconciled': True, 'net_cashflow': 0, 'transaction_count': 0, 'first_activity_on': '2026-11-05', 'last_activity_on': '2026-11-05', 'lifecycle_status': 'active'}],
        }
        admin.route('**/admin/api/snapshot.php', lambda route: route.fulfill(status=200, content_type='application/json', body=json.dumps(snapshot)))
        project_payload = {
            'api_version': 'dashboard.v1',
            'data': {'items': [{'id': PROJECT_ID, 'name': 'Griya Wellness Center', 'client_name': 'QA', 'client_company': '', 'client_address': '', 'client_contact': '', 'issuer_key': 'cv-holla-berkreasi', 'status': 'active', 'start_date': '2026-11-05', 'completion_date': None, 'contract_notes': '', 'wallet': 'CV HB(101)', 'company': 'HOLLA', 'lock_version': 1, 'archived_at': None, 'created_at': '2026-11-05T00:00:00Z', 'updated_at': '2026-11-05T00:00:00Z'}]},
            'meta': {'capabilities': {'project_document_writes_enabled': False, 'transaction_correction_reversal': False}},
        }
        admin.route('**/admin/api/projects.php*', lambda route: route.fulfill(status=200, content_type='application/json', body=json.dumps(project_payload)))
        admin.route('**/admin/api/documents.php?action=payment_summary*', lambda route: route.fulfill(status=200, content_type='application/json', body=json.dumps({
            'api_version': 'dashboard.v1', 'data': {'project_id': PROJECT_ID, 'contract_total': None, 'invoiced_total': 0, 'paid_total': 0, 'outstanding_total': 0, 'payment_status': 'NOT_CONTRACTED', 'invoices': []}, 'meta': {'capabilities': {}}
        })))
        admin.route('**/admin/api/evidence.php?action=list*', lambda route: route.fulfill(status=200, content_type='application/json', body=json.dumps({'items': []})))
        admin.route('**/admin/api/write-session.php', lambda route: route.fulfill(status=200, content_type='application/json', body=json.dumps({'api_version': 'dashboard.v1', 'data': {'csrf_token': 'qa-csrf-token-at-least-16-chars', 'capabilities': {'writes_enabled': False}}})))
        admin.goto(base + '/admin/', wait_until='domcontentloaded')
        admin.get_by_label('Username').fill('admin')
        admin.get_by_label('Password').fill('browser-test-password')
        admin.get_by_role('button', name='Masuk').click()
        admin.wait_for_load_state('domcontentloaded')
        admin.goto(base + '/admin/#projects?project=' + PROJECT_ID, wait_until='domcontentloaded')
        assert admin.get_by_role('alert').count() == 0
        transaction_tab = admin.get_by_role('tab', name='Transaksi')
        presensi_tab = admin.get_by_role('tab', name='Presensi')
        expect(transaction_tab).to_be_visible(timeout=30000)
        transaction_tab.click()
        transaction_tab.focus()
        for _ in range(6):
            if presensi_tab.get_attribute('aria-selected') == 'true':
                break
            admin.locator(':focus').press('ArrowRight')
        expect(presensi_tab).to_be_focused()
        admin.wait_for_selector('text=Pegawai 1')
        results['keyboard_tabs'] = 'PASS'
        assert admin.get_by_text('Selesai', exact=True).count() >= 1
        admin.locator('details.book-session > summary.book-line').first.click()
        assert admin.locator('.presensi-evidence img').count() == 2
        map_link = admin.locator('.presensi-evidence a[href^="https://www.google.com/maps?q="]').first
        assert map_link.get_attribute('href') == 'https://www.google.com/maps?q=-7.354647%2C112.782624'
        assert map_link.get_attribute('aria-label') == 'Buka lokasi Check-in Pegawai 1 di peta'
        assert admin.get_by_text('-7.354647, 112.782624', exact=True).count() == 2
        for index in range(2):
            assert admin.locator('.presensi-evidence img').nth(index).evaluate('(img) => img.complete && img.naturalWidth > 0')
        admin.get_by_role('button', name='QR Presensi').click()
        qr_dialog = admin.get_by_role('dialog', name='QR Presensi Project')
        expect(qr_dialog).to_be_visible()
        poster = qr_dialog.locator('canvas.presensi-poster')
        assert '/presensi/?project_id=' + PROJECT_ID in qr_dialog.inner_text()
        image_button = qr_dialog.get_by_role('button', name='Unduh gambar')
        expect(image_button).to_be_enabled()
        assert poster.evaluate('(canvas) => canvas.width === 2382 && canvas.height === 3369')
        with admin.expect_download() as download_info:
            image_button.click()
        assert download_info.value.suggested_filename.endswith('.png')
        with admin.expect_download() as pdf_info:
            qr_dialog.get_by_role('button', name='Unduh PDF').click()
        assert pdf_info.value.suggested_filename.endswith('.pdf')
        assert Path(pdf_info.value.path()).read_bytes().startswith(b'%PDF')
        admin.screenshot(path=str(OUT / 'dashboard-desktop-qr-poster.png'))
        admin.keyboard.press('Escape')
        expect(qr_dialog).to_be_hidden()
        admin.screenshot(path=str(OUT / 'dashboard-desktop-presensi.png'), full_page=True)
        admin.set_viewport_size({'width': 390, 'height': 844})
        admin.reload(wait_until='domcontentloaded')
        admin.get_by_role('tab', name='Presensi').click()
        admin.wait_for_selector('text=Pegawai 1')
        overflow = admin.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth')
        assert overflow is False
        assert admin.locator('.project-detail-back').evaluate('(node) => node.getBoundingClientRect().height >= 44')
        assert admin.locator('.project-detail-filter .command-search').evaluate('(node) => node.getBoundingClientRect().height >= 44')
        assert admin.locator('.project-detail-tabs [role="tab"]').first.evaluate('(node) => node.getBoundingClientRect().height >= 44')
        admin.screenshot(path=str(OUT / 'dashboard-mobile-presensi.png'), full_page=True)
        assert_no_errors(admin_errors)
        results['dashboard'] = {'default_transactions': True, 'presensi_tab': 'PASS', 'selfies': 2, 'desktop': 'PASS', 'mobile': 'PASS', 'touch_targets_44px': True, 'overflow': overflow}
        event_file = next((Path(admin.url).parent for _ in []), None)
        results['events'] = ['check_in', 'check_out']
        context.close()
        browser.close()
        camera.unlink(missing_ok=True)
    (OUT / 'QA.json').write_text(json.dumps(results, indent=2), encoding='utf-8')
    print(json.dumps(results, ensure_ascii=False))


if __name__ == '__main__':
    run()
