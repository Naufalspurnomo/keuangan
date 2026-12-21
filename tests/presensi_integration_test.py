import contextlib
import json
import os
import re
import secrets
import shutil
import socket
import struct
import subprocess
import tempfile
import threading
import time
import unittest
import zlib
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import requests

from tests.release_test_support import build_release


ROOT = Path(__file__).resolve().parents[1]
ABSEN_RELEASE = ROOT / "artifacts" / "rumahweb-presensi-release" / "presensi"
ADMIN_RELEASE = ROOT / "artifacts" / "rumahweb-admin-release" / "admin"
PROJECT_A = "11111111-1111-4111-8111-111111111111"
PROJECT_B = "22222222-2222-4222-8222-222222222222"
OUTBOX_SECRET = "synthetic-outbox-secret-at-least-32-chars"


def proof_png(
    width: int = 640,
    height: int = 480,
    solid: tuple[int, int, int] | None = None,
    include_metadata: bool = False,
) -> bytes:
    raw = bytearray()
    for y in range(height):
        raw.append(0)
        for x in range(width):
            raw.extend(solid or ((x * 17 + y * 11) % 256, (x * 7 + y * 19) % 256, (x * 23 + y * 3) % 256))

    def chunk(kind: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)

    padding = chunk(b"tEXt", b"proof=" + bytes((index * 73) % 256 for index in range(2048))) if solid or include_metadata else b""
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + padding + chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b"")


def jpeg_dimensions(data: bytes) -> tuple[int, int] | None:
    frame_markers = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
    standalone_markers = {0x01, 0xD8, 0xD9, *range(0xD0, 0xD8)}
    if not data.startswith(b"\xff\xd8"):
        return None
    offset = 2
    while offset + 4 <= len(data):
        if data[offset] != 0xFF:
            offset += 1
            continue
        while offset < len(data) and data[offset] == 0xFF:
            offset += 1
        if offset >= len(data):
            break
        marker = data[offset]
        offset += 1
        if marker in standalone_markers:
            continue
        if offset + 2 > len(data):
            break
        segment_length = int.from_bytes(data[offset : offset + 2], "big")
        if segment_length < 2 or offset + segment_length > len(data):
            break
        if marker in frame_markers and segment_length >= 7:
            height = int.from_bytes(data[offset + 3 : offset + 5], "big")
            width = int.from_bytes(data[offset + 5 : offset + 7], "big")
            return width, height
        offset += segment_length
    return None


class PresensiIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        build_release(ROOT, "build_rumahweb_presensi_release.py")
        build_release(ROOT, "build_rumahweb_admin_release.py")
        cls.username = "presensi-admin"
        cls.password = "synthetic-presensi-proof"
        cls.password_hash = subprocess.check_output(["php", "-r", f"echo password_hash('{cls.password}', PASSWORD_DEFAULT);"], text=True)
        cls.employee_pin = "synthetic-presensi-pin"
        cls.employee_pin_hash = subprocess.check_output(
            ["php", "-r", f"echo password_hash('{cls.employee_pin}', PASSWORD_DEFAULT);"], text=True
        )
        cls.selfie = proof_png()
        assert len(cls.selfie) > 8192

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="hollawall-presensi-test-")
        self.account_root = Path(self._tmp.name)
        self.web_root = self.account_root / "public_html"
        shutil.copytree(ABSEN_RELEASE, self.web_root / "presensi")
        shutil.copytree(ADMIN_RELEASE, self.web_root / "admin")
        if os.name == "nt":
            # Windows PHP reports files/directories as 0666/0777 and cannot model these POSIX mode checks.
            # Keep release artifacts unchanged; relax only filesystem mode checks in the disposable test copy.
            for common in (
                self.web_root / "presensi" / "api" / "presensi-common.php",
                self.web_root / "admin" / "api" / "presensi-common.php",
            ):
                source = common.read_text(encoding="utf-8")
                source = source.replace("        || (((int) fileperms($real)) & 0777) !== 0600) {\n", ") {\n")
                source = source.replace("        || (((int) fileperms($real)) & 0777) !== 0700\n", "")
                source = source.replace("        || (((int) fileperms($realPhotos)) & 0777) !== 0700\n", "")
                common.write_text(source, encoding="utf-8")
            admin_index = self.web_root / "admin" / "index.php"
            source = admin_index.read_text(encoding="utf-8")
            source = source.replace("        || ((int) fileperms($realPath) & 0777) !== 0600\n", "")
            source = source.replace("    || ((int) fileperms($realSessionPath) & 0777) !== 0700\n", "")
            admin_index.write_text(source, encoding="utf-8")
        self.active_projects = [
            {"id": PROJECT_A, "name": "Griya Wellness Center", "company": "Holla"},
            {"id": PROJECT_B, "name": "Fajar Distribution Hub", "company": "Texturin Surabaya"},
        ]
        self.catalog_delay_seconds = 0.0
        self.catalog_request_count = 0
        owner = self

        class CatalogHandler(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path != "/internal/presensi/projects" or self.headers.get("X-Presensi-Secret") != OUTBOX_SECRET:
                    self.send_response(401)
                    self.end_headers()
                    return
                owner.catalog_request_count += 1
                if owner.catalog_delay_seconds:
                    time.sleep(owner.catalog_delay_seconds)
                body = json.dumps({"version": "presensi.projects.v1", "projects": owner.active_projects}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format, *args):
                del format, args
                return

        self.catalog_server = ThreadingHTTPServer(("127.0.0.1", 0), CatalogHandler)
        self.catalog_thread = threading.Thread(target=self.catalog_server.serve_forever, daemon=True)
        self.catalog_thread.start()
        self.catalog_url = f"http://127.0.0.1:{self.catalog_server.server_port}/internal/presensi/projects"
        self.config = self.account_root / ".hollawall-admin.php"
        self.config.write_text(
            "<?php return ["
            f"'username'=>'{self.username}',"
            f"'password_hash'=>'{self.password_hash}',"
            "'proxy_token'=>'synthetic-presensi-upstream-token',"
            "'upstream_snapshot_url'=>'https://example.invalid/snapshot'];",
            encoding="utf-8",
        )
        self.config.chmod(0o600)
        self.presensi_config = self.account_root / ".hollawall-presensi.php"
        employees = (
            "[['id'=>'pegawai-1','name'=>'Pegawai 1','code'=>'EMP001','pin_hash'=>'" + self.employee_pin_hash + "'],"
            "['id'=>'pegawai-2','name'=>'Pegawai 2','code'=>'EMP002','pin_hash'=>'" + self.employee_pin_hash + "'],"
            "['id'=>'pegawai-3','name'=>'Pegawai 3','code'=>'EMP003','pin_hash'=>'" + self.employee_pin_hash + "']]"
        )
        self.presensi_config.write_text(
            "<?php return ['retention_days'=>90,'outbox_shared_secret'=>'" + OUTBOX_SECRET + "','project_catalog_url'=>'"
            + self.catalog_url + "','employees'=>" + employees + "];",
            encoding="utf-8",
        )
        self.presensi_config.chmod(0o600)

    def tearDown(self) -> None:
        self.catalog_server.shutdown()
        self.catalog_server.server_close()
        self.catalog_thread.join(timeout=5)
        self._tmp.cleanup()

    @contextlib.contextmanager
    def server(self, fault: str | None = None, auto_start: bool = False, workers: int = 1):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        env = {**os.environ, "HOLLAWALL_ADMIN_CONFIG": str(self.config), "HOLLAWALL_PRESENSI_CONFIG": str(self.presensi_config)}
        if workers > 1 and os.name != "nt":
            env["PHP_CLI_SERVER_WORKERS"] = str(workers)
        if fault:
            env["HOLLAWALL_PRESENSI_FAULT"] = fault
        command = ["php"]
        if auto_start:
            command.extend(["-d", "session.auto_start=1"])
        command.extend(["-S", f"127.0.0.1:{port}", "-t", str(self.web_root)])
        process = subprocess.Popen(command, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        origin = f"http://127.0.0.1:{port}"
        try:
            for _ in range(200):
                if process.poll() is not None:
                    self.fail(f"PHP test server exited before readiness (code {process.returncode})")
                try:
                    requests.get(origin + "/presensi/", timeout=0.25)
                    break
                except requests.RequestException:
                    time.sleep(0.05)
            else:
                self.fail("PHP test server did not become ready within 10 seconds")
            yield origin
        finally:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)

    @staticmethod
    def csrf_from(html: str) -> str:
        match = re.search(r'name="csrf" value="([^"]+)"', html)
        if not match:
            raise AssertionError("CSRF token missing")
        return match.group(1)

    def public_bootstrap(self, origin: str, *, name: str = "Pegawai 1", expected_employee_id: str = "pegawai-1"):
        response = requests.get(origin + "/presensi/api/bootstrap.php", timeout=5)
        self.assertEqual(response.status_code, 200, response.text)
        anonymous = response.json()
        self.assertFalse(anonymous["authenticated"])
        self.assertNotIn("employees", anonymous)
        self.assertNotIn("projects", anonymous)
        session_id = response.cookies.get("hollawall_presensi")
        self.assertTrue(session_id)
        login = requests.post(
            origin + "/presensi/api/login.php",
            headers={"Cookie": f"hollawall_presensi={session_id}", "Origin": origin, "Sec-Fetch-Site": "same-origin"},
            data={"csrf": anonymous["csrf"], "name": name},
            allow_redirects=False,
            timeout=5,
        )
        self.assertEqual(login.status_code, 200, login.text)
        session_id = login.cookies.get("hollawall_presensi") or session_id
        cookie = {"Cookie": f"hollawall_presensi={session_id}"}
        response = requests.get(origin + "/presensi/api/bootstrap.php", headers=cookie, timeout=25)
        self.assertEqual(response.status_code, 200, response.text)
        payload = response.json()
        self.assertTrue(payload["authenticated"])
        self.assertEqual(payload["employee"]["id"], expected_employee_id)
        self.capture_token = payload["capture_token"]
        return payload, cookie

    def submit(self, origin: str, cookie: dict[str, str], csrf: str, *, action: str, project_id: str = "11111111-1111-4111-8111-111111111111", destination_type: str | None = None, destination_id: str | None = None, latitude: float = -7.3546465, longitude: float = 112.7826242, accuracy: float = 10, capture_token: str | None = None, observed_at_ms: int | None = None, origin_header: str | None = None, selfie: bytes | None = None, submission_id: str | None = None):
        observed_at_ms = observed_at_ms or int(time.time() * 1000)
        submission_id = submission_id or f"sub-{secrets.token_hex(16)}"
        response = requests.post(
            origin + "/presensi/api/submit.php",
            headers={**cookie, "Origin": origin_header or origin, "Sec-Fetch-Site": "same-origin"},
            data={"csrf": csrf, "capture_token": capture_token or self.capture_token, "submission_id": submission_id, "employee_id": "pegawai-1", "project_id": project_id, "destination_type": destination_type or "", "destination_id": destination_id or "", "action": action, "latitude": latitude, "longitude": longitude, "accuracy_m": accuracy, "location_observed_at_ms": observed_at_ms, "selfie_observed_at_ms": observed_at_ms},
            files={"selfie": ("selfie.png", selfie or self.selfie, "image/png")},
            timeout=10,
        )
        if response.status_code == 201:
            self.capture_token = response.json()["capture_token"]
        return response

    def test_employee_directory_lifecycle(self):
        with self.server() as origin:
            url = origin + "/admin/api/presensi-employees.php"
            self.assertEqual(requests.get(url, timeout=5).status_code, 401)
            admin = self.admin_login(origin)
            listing = requests.get(url, headers=admin, timeout=5)
            self.assertEqual(listing.status_code, 200)
            self.assertNotIn("pin_hash", listing.text)
            headers = {**admin, "Origin": origin, "X-CSRF-Token": listing.json()["csrf"]}

            def change(payload, status=200):
                response = requests.post(url, headers=headers, json=payload, timeout=10)
                self.assertEqual(response.status_code, status)
                self.assertNotIn("pin_hash", response.text)
                return response.json().get("employees", [])

            create = dict(action="create", name="  Tim   Uji  ")
            self.assertEqual(requests.post(url, headers={**admin, "Origin": origin}, json=create, timeout=5).status_code, 403)
            row = change(create)[-1]
            self.assertEqual(row["name"], "Tim Uji")
            self.assertNotIn("code", row)
            change(create, 409)
            payload, cookie = self.public_bootstrap(origin, name="  tim   uji ", expected_employee_id=row["id"])
            checked = self.submit(origin, cookie, payload["csrf"], action="check_in")
            self.assertEqual(checked.status_code, 201)
            stale = dict(id=row["id"], revision=row["revision"])
            row = change(dict(**stale, action="disable"))[-1]
            self.assertFalse(row["active"])
            change(dict(**stale, action="disable"), 409)
            status_url = origin + "/presensi/api/status.php"
            self.assertEqual(requests.get(status_url, headers=cookie, timeout=5).status_code, 401)
            row = change(dict(id=row["id"], revision=row["revision"], action="enable"))[-1]
            self.assertTrue(row["active"])
            self.assertEqual(requests.get(status_url, headers=cookie, timeout=5).status_code, 401)
            _, current = self.public_bootstrap(origin, name="Tim Uji", expected_employee_id=row["id"])
            self.assertEqual(requests.get(status_url, headers=current, timeout=5).json()["next_action"], "check_out")
            store = self.account_root / ".hollawall-presensi" / "employees.json"
            persisted_employee = json.loads(store.read_text())["accounts"][row["id"]]
            self.assertNotIn("pin_hash", persisted_employee)
            self.assertNotIn("code", persisted_employee)
            if os.name != "nt":
                self.assertEqual(store.stat().st_mode & 0o777, 0o600)

    def test_employee_override_configured_account_and_corrupt_directory(self):
        with self.server() as origin:
            _, worker = self.public_bootstrap(origin)
            admin = self.admin_login(origin)
            url = origin + "/admin/api/presensi-employees.php"
            result = requests.get(url, headers=admin, timeout=5).json()
            headers = {**admin, "Origin": origin, "X-CSRF-Token": result["csrf"]}
            row = result["employees"][0]
            response = requests.post(url, headers=headers, json=dict(action="disable", id=row["id"], revision=row["revision"]), timeout=5)
            self.assertEqual(response.status_code, 200)
            self.assertFalse(requests.get(origin + "/presensi/api/bootstrap.php", headers=worker, timeout=5).json()["authenticated"])
            self.public_bootstrap(origin, name="Pegawai 2", expected_employee_id="pegawai-2")
            store = self.account_root / ".hollawall-presensi" / "employees.json"
            store.write_text("{")
            self.assertEqual(requests.get(url, headers=admin, timeout=5).status_code, 503)

    def test_range_finds_a_cross_midnight_session_once(self) -> None:
        with self.server() as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            first = self.submit(origin, cookie, bootstrap['csrf'], action='check_in')
            second = self.submit(origin, cookie, first.json()['csrf'], action='check_out')
            self.assertEqual(second.status_code, 201)
            events_path = self.account_root / '.hollawall-presensi' / 'events.json'
            events = json.loads(events_path.read_text(encoding='utf-8'))
            events[0]['occurred_at'] = '2026-12-14T14:00:00+00:00'
            events[1]['occurred_at'] = '2026-12-14T19:00:00+00:00'
            events_path.write_text(json.dumps(events), encoding='utf-8')
            admin = self.admin_login(origin)
            endpoint = origin + '/admin/api/presensi-all.php'
            for day in ['2026-12-14', '2026-12-15']:
                response = requests.get(endpoint, headers=admin, params={'period': 'range', 'from': day, 'to': day}, timeout=5)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()['summary']['total'], 1)
                self.assertEqual(response.json()['summary']['people'], 1)
                self.assertEqual(response.json()['summary']['completed_minutes'], 300)
                self.assertEqual(response.json()['summary']['destinations'][0]['minutes'], 300)
                self.assertEqual(response.json()['summary']['employees'][0]['days'], 1)
                self.assertEqual(response.json()['summary']['employees'][0]['minutes'], 300)
                self.assertEqual(response.json()['records'][0]['duration_minutes'], 300)
            self.assertEqual(requests.get(endpoint, headers=admin, params={'period': 'range', 'from': '2026-12-16', 'to': '2026-12-16'}, timeout=5).json()['summary']['total'], 0)
            self.assertEqual(requests.get(endpoint, headers=admin, params={'period': 'range', 'from': '2026-02-30'}, timeout=5).status_code, 422)
            second_pair = [{**event, 'id': 'second-' + event['id'], 'pair_id': 'prs-synthetic-second'} for event in events]
            events_path.write_text(json.dumps(events + second_pair), encoding='utf-8')
            params = {'period': 'range', 'from': '2026-12-14', 'to': '2026-12-15', 'limit': 1}
            page = requests.get(endpoint, headers=admin, params=params, timeout=5).json()
            self.assertEqual(len(page['records']), 1)
            exported = requests.get(endpoint, headers=admin, params={**params, 'export': '1'}, timeout=5).json()
            self.assertEqual(len(exported['records']), 2)
            self.assertIsNone(exported['pagination']['next_offset'])
            self.assertEqual(requests.get(endpoint, headers=admin, params={**params, 'employee_id': 'nobody'}, timeout=5).json()['summary']['total'], 0)
            self.assertEqual(requests.get(endpoint, headers=admin, params={**params, 'employee_id': 'pegawai-1'}, timeout=5).json()['summary']['total'], 2)
            self.assertEqual(requests.get(endpoint, headers=admin, params={**params, 'destination_id': 'office'}, timeout=5).json()['summary']['total'], 0)
            self.assertEqual(requests.get(endpoint, headers=admin, params={**params, 'destination_id': PROJECT_A}, timeout=5).json()['summary']['total'], 2)
            jakarta_now = datetime.now(timezone(timedelta(hours=7)))
            for index, event in enumerate(events):
                event['occurred_at'] = (jakarta_now.replace(hour=21, minute=0, second=0, microsecond=0) - timedelta(days=1) if index == 0
                    else jakarta_now.replace(hour=2, minute=0, second=0, microsecond=0)).isoformat()
            events_path.write_text(json.dumps(events), encoding='utf-8')
            today = requests.get(endpoint, headers=admin, params={'period': 'today'}, timeout=5).json()
            self.assertEqual(today['summary']['total'], 1)

    def test_office_is_a_separate_destination_and_checkout_gps_can_move(self) -> None:
        with self.server() as origin:
            bootstrap, worker_cookie = self.public_bootstrap(origin)
            office = next(row for row in bootstrap["destinations"] if row["type"] == "office")
            self.assertEqual(office["id"], "office")
            self.assertEqual(office["name"], "Kantor")
            self.assertNotIn(office["id"], [row["id"] for row in bootstrap["projects"]])

            check_in = self.submit(
                origin, worker_cookie, bootstrap["csrf"], action="check_in",
                destination_type="office", destination_id="office",
                latitude=-6.1944, longitude=106.8229,
            )
            self.assertEqual(check_in.status_code, 201, check_in.text)
            self.assertEqual(check_in.json()["record"]["destination_name"], "Kantor")

            status = requests.get(origin + "/presensi/api/status.php", headers=worker_cookie, timeout=5).json()
            self.assertEqual(status["next_action"], "check_out")
            self.assertEqual(status["active_destination"]["type"], "office")

            check_out = self.submit(
                origin, worker_cookie, check_in.json()["csrf"], action="check_out",
                destination_type="office", destination_id="office",
                latitude=-6.2441, longitude=106.7996,
            )
            self.assertEqual(check_out.status_code, 201, check_out.text)

            project_check_in = self.submit(
                origin, worker_cookie, check_out.json()["csrf"], action="check_in",
                destination_type="project", destination_id=PROJECT_A,
                latitude=-6.9, longitude=107.6,
            )
            self.assertEqual(project_check_in.status_code, 201, project_check_in.text)
            project_check_out = self.submit(
                origin, worker_cookie, project_check_in.json()["csrf"], action="check_out",
                destination_type="project", destination_id=PROJECT_A,
                latitude=-6.91, longitude=107.61,
            )
            self.assertEqual(project_check_out.status_code, 201, project_check_out.text)

            unauthenticated_feed = requests.get(origin + "/admin/api/presensi-all.php", timeout=5)
            self.assertEqual(unauthenticated_feed.status_code, 401, unauthenticated_feed.text)

            admin_cookie = self.admin_login(origin)
            feed = requests.get(origin + "/admin/api/presensi-all.php", headers=admin_cookie, timeout=5)
            self.assertEqual(feed.status_code, 200, feed.text)
            summary = feed.json()["summary"]
            self.assertEqual({key: summary[key] for key in ("total", "active", "completed")}, {"total": 2, "active": 0, "completed": 2})
            self.assertEqual(summary["people"], 1)
            office_record = next(row for row in feed.json()["records"] if row["destination_type"] == "office")
            self.assertEqual(office_record["destination_type"], "office")
            self.assertEqual(office_record["destination_name"], "Kantor")
            self.assertNotEqual(office_record["check_in"]["latitude"], office_record["check_out"]["latitude"])

            office_feed = requests.get(
                origin + "/admin/api/presensi-all.php?destination=office",
                headers=admin_cookie, timeout=5,
            )
            self.assertEqual(office_feed.status_code, 200, office_feed.text)
            self.assertEqual(len(office_feed.json()["records"]), 1)
            invalid_page_size = requests.get(
                origin + "/admin/api/presensi-all.php?limit=500",
                headers=admin_cookie, timeout=5,
            )
            self.assertEqual(invalid_page_size.status_code, 422, invalid_page_size.text)

            project_feed = requests.get(
                origin + f"/admin/api/presensi.php?project_id={PROJECT_A}",
                headers=admin_cookie, timeout=5,
            )
            self.assertEqual(project_feed.status_code, 200, project_feed.text)
            self.assertEqual(len(project_feed.json()["records"]), 1)
            self.assertEqual(project_feed.json()["records"][0]["destination_type"], "project")

            # Authoritative delete: one pair and its photos disappear; the other pair remains.
            csrf_response = requests.get(origin + "/admin/api/presensi-employees.php", headers=admin_cookie, timeout=5)
            self.assertEqual(csrf_response.status_code, 200, csrf_response.text)
            csrf = csrf_response.json()["csrf"]
            pair_to_delete = office_record["id"]
            delete_headers = {**admin_cookie, "Origin": origin, "Sec-Fetch-Site": "same-origin", "X-CSRF-Token": csrf}
            with ThreadPoolExecutor(max_workers=2) as executor:
                deletes = list(executor.map(
                    lambda _: requests.post(
                        origin + "/admin/api/presensi-delete.php",
                        headers=delete_headers,
                        json={"pair_id": pair_to_delete},
                        timeout=10,
                    ),
                    range(2),
                ))
            statuses = sorted(response.status_code for response in deletes)
            self.assertEqual(statuses, [200, 404])
            successful_delete = next(response for response in deletes if response.status_code == 200)
            self.assertEqual(successful_delete.json()["pair_id"], pair_to_delete)
            self.assertGreaterEqual(len(successful_delete.json()["deleted_event_ids"]), 2)
            self.assertGreaterEqual(len(successful_delete.json()["deleted_photo_names"]), 2)
            self.assertEqual(successful_delete.json()["sent_event_ids"], [])
            self.assertEqual(successful_delete.json()["delivery_cancelled"], 2)
            wrong_id = requests.post(
                origin + "/admin/api/presensi-delete.php",
                headers=delete_headers,
                json={"pair_id": "prs-ffffffffffffffffffffffff"},
                timeout=5,
            )
            self.assertEqual(wrong_id.status_code, 404, wrong_id.text)
            after_delete = requests.get(
                origin + "/admin/api/presensi-all.php",
                headers=admin_cookie,
                params={"period": "all"},
                timeout=5,
            )
            self.assertEqual(after_delete.status_code, 200, after_delete.text)
            self.assertEqual(after_delete.json()["summary"]["total"], 1)
            self.assertEqual(after_delete.json()["records"][0]["id"], project_feed.json()["records"][0]["id"])
            events = json.loads((self.account_root / ".hollawall-presensi" / "events.json").read_text())
            self.assertFalse(any(event.get("pair_id") == pair_to_delete for event in events))
            for photo_name in successful_delete.json()["deleted_photo_names"]:
                self.assertFalse((self.account_root / ".hollawall-presensi" / "photos" / photo_name).exists())

    def admin_login(self, origin: str) -> dict[str, str]:
        first = requests.get(origin + "/admin/", timeout=5)
        prelogin = first.cookies.get("hollawall_admin")
        self.assertTrue(prelogin)
        response = requests.post(
            origin + "/admin/",
            headers={"Cookie": f"hollawall_admin={prelogin}"},
            data={"username": self.username, "password": self.password, "csrf": self.csrf_from(first.text)},
            allow_redirects=False,
            timeout=5,
        )
        self.assertEqual(response.status_code, 303)
        authenticated = response.cookies.get("hollawall_admin")
        self.assertTrue(authenticated)
        return {"Cookie": f"hollawall_admin={authenticated}"}

    def test_session_restore_does_not_wait_for_project_catalog_cold_start(self) -> None:
        with self.server() as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            self.assertTrue(bootstrap["authenticated"])
            self.catalog_delay_seconds = 5.5
            started = time.monotonic()
            restored = requests.get(origin + "/presensi/api/session.php", headers=cookie, timeout=2)
            elapsed = time.monotonic() - started
            self.assertEqual(restored.status_code, 200, restored.text)
            self.assertTrue(restored.json()["authenticated"])
            self.assertLess(elapsed, 1.0)
            destinations = requests.get(origin + "/presensi/api/destinations.php", headers=cookie, timeout=10)
            self.assertEqual(destinations.status_code, 200, destinations.text)
            self.assertEqual(len(destinations.json()["projects"]), 2)

    def test_catalog_tolerates_backend_cold_start_beyond_old_timeout(self) -> None:
        self.catalog_delay_seconds = 5.5
        with self.server() as origin:
            bootstrap, _cookie = self.public_bootstrap(origin)
            self.assertEqual(len(bootstrap["projects"]), 2)

    def test_destination_catalog_reuses_private_cache_but_submit_revalidates_fresh(self) -> None:
        with self.server() as origin:
            _bootstrap, cookie = self.public_bootstrap(origin)
            initial_requests = self.catalog_request_count
            first = requests.get(origin + "/presensi/api/destinations.php", headers=cookie, timeout=5)
            second = requests.get(origin + "/presensi/api/destinations.php", headers=cookie, timeout=5)
            self.assertEqual(first.status_code, 200, first.text)
            self.assertEqual(second.status_code, 200, second.text)
            self.assertEqual(self.catalog_request_count, initial_requests + 1)
            cache = self.account_root / ".hollawall-presensi" / "project-catalog.json"
            lock = self.account_root / ".hollawall-presensi" / "project-catalog.lock"
            self.assertTrue(cache.is_file())
            self.assertTrue(lock.is_file())
            if os.name != "nt":
                self.assertEqual(cache.stat().st_mode & 0o777, 0o600)
                self.assertEqual(lock.stat().st_mode & 0o777, 0o600)
            self.assertFalse((self.web_root / "project-catalog.json").exists())

            # A project removed after the UI cache is created must still be rejected at submit time.
            self.active_projects = [row for row in self.active_projects if row["id"] != PROJECT_A]
            session = requests.get(origin + "/presensi/api/session.php", headers=cookie, timeout=5).json()
            denied = self.submit(
                origin, cookie, session["csrf"], capture_token=session["capture_token"],
                action="check_in", project_id=PROJECT_A,
            )
            self.assertEqual(denied.status_code, 422, denied.text)
            self.assertEqual(denied.json()["error"]["code"], "project_invalid")
            self.assertEqual(self.catalog_request_count, initial_requests + 2)

    def test_catalog_accepts_database_valid_multibyte_character_limits(self) -> None:
        self.active_projects = [{
            "id": PROJECT_A,
            "name": "é" * 200,
            "company": "会" * 120,
        }]
        with self.server() as origin:
            bootstrap, _cookie = self.public_bootstrap(origin)
            self.assertEqual(bootstrap["projects"][0]["name"], "é" * 200)
            self.assertEqual(bootstrap["projects"][0]["company"], "会" * 120)

    def test_employee_cookie_persists_for_ninety_days_with_secure_flags(self) -> None:
        with self.server() as origin:
            response = requests.get(origin + "/presensi/api/bootstrap.php", timeout=5)
            self.assertEqual(response.status_code, 200, response.text)
            cookie = response.headers.get("Set-Cookie", "")
            self.assertIn("hollawall_presensi=", cookie)
            self.assertIn("path=/presensi/", cookie.lower())
            self.assertIn("secure", cookie.lower())
            self.assertIn("httponly", cookie.lower())
            self.assertIn("samesite=lax", cookie.lower())
            expires = re.search(r"expires=([^;]+)", cookie, re.IGNORECASE)
            self.assertIsNotNone(expires, cookie)
            remaining = (parsedate_to_datetime(expires.group(1)) - datetime.now(timezone.utc)).total_seconds()
            self.assertGreaterEqual(remaining, 7_776_000 - 10)
            self.assertLessEqual(remaining, 7_776_000 + 10)

    def test_catalog_lookup_precedes_global_event_lock(self) -> None:
        source = (ROOT / "deploy" / "rumahweb-presensi" / "api" / "submit.php").read_text(encoding="utf-8")
        self.assertLess(
            source.index("presensi_active_projects($config)"),
            source.index("presensi_lock($paths)"),
        )

    def test_location_sequence_private_photo_and_admin_readback(self) -> None:
        with self.server() as origin:
            bootstrap, public_cookie = self.public_bootstrap(origin)
            self.assertNotIn("employees", bootstrap)
            self.assertIn("11111111-1111-4111-8111-111111111111", [row["id"] for row in bootstrap["projects"]])
            self.assertEqual(set(bootstrap["projects"][0]), {"id", "name", "company"})
            csrf = bootstrap["csrf"]

            no_checkin = self.submit(origin, public_cookie, csrf, action="check_out")
            self.assertEqual(no_checkin.status_code, 409)
            self.assertEqual(no_checkin.json()["error"]["code"], "check_in_required")

            used_capture_token = self.capture_token
            checked_in = self.submit(origin, public_cookie, csrf, action="check_in", latitude=-6.2, longitude=106.816666, accuracy=100)
            self.assertEqual(checked_in.status_code, 201, checked_in.text)
            first = checked_in.json()
            self.assertEqual(first["record"]["action"], "check_in")
            csrf = first["csrf"]

            replay = self.submit(origin, public_cookie, csrf, action="check_in", capture_token=used_capture_token)
            self.assertEqual(replay.status_code, 403)
            self.assertEqual(replay.json()["error"]["code"], "capture_expired")

            duplicate = self.submit(origin, public_cookie, csrf, action="check_in")
            self.assertEqual(duplicate.status_code, 409)
            self.assertEqual(duplicate.json()["error"]["code"], "already_checked_in")

            wrong_project = self.submit(origin, public_cookie, csrf, action="check_out", project_id="22222222-2222-4222-8222-222222222222")
            self.assertEqual(wrong_project.status_code, 409)
            self.assertEqual(wrong_project.json()["error"]["code"], "project_mismatch")

            checked_out = self.submit(origin, public_cookie, csrf, action="check_out", latitude=-7.79558, longitude=110.36949, accuracy=35)
            self.assertEqual(checked_out.status_code, 201, checked_out.text)
            second = checked_out.json()
            self.assertEqual(second["record"]["action"], "check_out")
            self.assertEqual(first["record"]["pair_id"], second["record"]["pair_id"])

            unauthenticated = requests.get(origin + "/admin/api/presensi.php?project_id=11111111-1111-4111-8111-111111111111", timeout=5)
            self.assertEqual(unauthenticated.status_code, 401)
            admin_cookie = self.admin_login(origin)
            records_response = requests.get(origin + "/admin/api/presensi.php?project_id=11111111-1111-4111-8111-111111111111", headers=admin_cookie, timeout=5)
            self.assertEqual(records_response.status_code, 200, records_response.text)
            records = records_response.json()["records"]
            self.assertEqual(len(records), 1)
            self.assertEqual(records[0]["employee_name"], "Pegawai 1")
            self.assertEqual(records[0]["status"], "completed")
            self.assertIsNotNone(records[0]["check_out"])
            self.assertEqual(records[0]["check_in"]["latitude"], -6.2)
            self.assertEqual(records[0]["check_in"]["longitude"], 106.816666)
            self.assertEqual(records[0]["check_in"]["accuracy_m"], 100)
            self.assertEqual(records[0]["check_out"]["latitude"], -7.79558)
            self.assertEqual(records[0]["check_out"]["longitude"], 110.36949)
            self.assertNotIn("distance_m", records[0]["check_in"])
            self.assertNotIn("radius_m", records[0]["check_in"])

            photo_url = records[0]["check_in"]["photo_url"]
            self.assertEqual(requests.get(origin + photo_url, timeout=5).status_code, 401)
            photo = requests.get(origin + photo_url, headers=admin_cookie, timeout=5)
            self.assertEqual(photo.status_code, 200)
            self.assertEqual(photo.headers["Content-Type"], "image/jpeg")
            self.assertTrue(photo.content.startswith(b"\xff\xd8"))
            self.assertTrue(photo.content.endswith(b"\xff\xd9"))
            self.assertNotEqual(photo.content, self.selfie)

            store = self.account_root / ".hollawall-presensi"
            self.assertTrue((store / "events.json").is_file())
            stored = (store / "events.json").read_text(encoding="utf-8")
            self.assertIn('"latitude": -6.2', stored)
            self.assertIn('"longitude": 106.816666', stored)
            self.assertNotIn('"distance_m"', stored)
            self.assertNotIn('"radius_m"', stored)
            self.assertNotIn('"ip_hash"', stored)
            self.assertTrue((store / "photos").is_dir())
            self.assertFalse((self.web_root / ".hollawall-presensi").exists())
            if os.name != "nt":
                self.assertEqual((store.stat().st_mode & 0o777), 0o700)
                self.assertTrue(all((path.stat().st_mode & 0o777) == 0o600 for path in (store / "photos").iterdir()))

    def test_selfie_is_resized_reencoded_and_bounded_before_dashboard_readback(self) -> None:
        large_selfie = proof_png(1600, 1200, include_metadata=True)
        self.assertLess(len(large_selfie), 3_145_728)
        with self.server() as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            checked_in = self.submit(origin, cookie, bootstrap["csrf"], action="check_in", selfie=large_selfie)
            self.assertEqual(checked_in.status_code, 201, checked_in.text)

            admin_cookie = self.admin_login(origin)
            records = requests.get(
                origin + f"/admin/api/presensi.php?project_id={PROJECT_A}",
                headers=admin_cookie,
                timeout=5,
            ).json()["records"]
            photo = requests.get(origin + records[0]["check_in"]["photo_url"], headers=admin_cookie, timeout=5)
            self.assertEqual(photo.status_code, 200)
            self.assertEqual(photo.headers["Content-Type"], "image/jpeg")
            dimensions = jpeg_dimensions(photo.content)
            self.assertIsNotNone(dimensions)
            assert dimensions is not None
            self.assertGreaterEqual(dimensions[0], 640)
            self.assertLessEqual(dimensions[0], 1280)
            self.assertAlmostEqual(dimensions[0] / dimensions[1], 4 / 3, places=2)
            self.assertLessEqual(len(photo.content), 250_000)
            self.assertNotIn(b"proof=", photo.content)
            photo_path = self.account_root / ".hollawall-presensi" / "photos" / f"{records[0]['check_in']['id']}.jpg"
            if os.name != "nt":
                self.assertEqual(photo_path.stat().st_mode & 0o777, 0o600)

    def test_worker_must_checkout_active_project_before_checking_into_another(self) -> None:
        with self.server() as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            checked_in_a = self.submit(origin, cookie, bootstrap["csrf"], action="check_in", project_id=PROJECT_A)
            self.assertEqual(checked_in_a.status_code, 201, checked_in_a.text)

            check_in_b_while_a_open = self.submit(
                origin,
                cookie,
                checked_in_a.json()["csrf"],
                action="check_in",
                project_id=PROJECT_B,
            )
            self.assertEqual(check_in_b_while_a_open.status_code, 409, check_in_b_while_a_open.text)
            self.assertEqual(check_in_b_while_a_open.json()["error"]["code"], "already_checked_in")

            state = requests.get(origin + "/presensi/api/status.php", headers=cookie, timeout=5)
            self.assertEqual(state.status_code, 200, state.text)
            self.assertEqual(state.json()["next_action"], "check_out")
            self.assertEqual(state.json()["active_project"]["id"], PROJECT_A)

            wrong_checkout = self.submit(
                origin,
                cookie,
                checked_in_a.json()["csrf"],
                action="check_out",
                project_id=PROJECT_B,
            )
            self.assertEqual(wrong_checkout.status_code, 409, wrong_checkout.text)
            self.assertEqual(wrong_checkout.json()["error"]["code"], "project_mismatch")

            checked_out_a = self.submit(
                origin,
                cookie,
                checked_in_a.json()["csrf"],
                action="check_out",
                project_id=PROJECT_A,
            )
            self.assertEqual(checked_out_a.status_code, 201, checked_out_a.text)
            checked_in_b = self.submit(
                origin,
                cookie,
                checked_out_a.json()["csrf"],
                action="check_in",
                project_id=PROJECT_B,
            )
            self.assertEqual(checked_in_b.status_code, 201, checked_in_b.text)
            self.assertEqual(checked_in_b.json()["record"]["project_name"], "Fajar Distribution Hub")

    def test_active_project_remains_checkout_only_after_midnight(self) -> None:
        with self.server() as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            checked_in = self.submit(origin, cookie, bootstrap["csrf"], action="check_in", project_id=PROJECT_A)
            self.assertEqual(checked_in.status_code, 201, checked_in.text)

            events_path = self.account_root / ".hollawall-presensi" / "events.json"
            events = json.loads(events_path.read_text(encoding="utf-8"))
            events[0]["occurred_at"] = "2026-12-10T17:00:00+00:00"
            events_path.write_text(json.dumps(events, indent=2) + "\n", encoding="utf-8")
            events_path.chmod(0o600)

            status = requests.get(origin + "/presensi/api/status.php", headers=cookie, timeout=5)
            self.assertEqual(status.status_code, 200, status.text)
            self.assertEqual(status.json()["next_action"], "check_out")
            self.assertEqual(status.json()["active_project"]["id"], PROJECT_A)

            checked_out = self.submit(
                origin,
                cookie,
                checked_in.json()["csrf"],
                action="check_out",
                project_id=PROJECT_A,
            )
            self.assertEqual(checked_out.status_code, 201, checked_out.text)

    def test_parallel_checkins_to_different_projects_create_only_one_open_session(self) -> None:
        with self.server(workers=4 if os.name != "nt" else 1) as origin:
            first_bootstrap, first_cookie = self.public_bootstrap(origin)
            second_bootstrap, second_cookie = self.public_bootstrap(origin)
            barrier = threading.Barrier(2)

            def attempt(bootstrap, cookie, project_id):
                barrier.wait(timeout=8)
                return self.submit(
                    origin,
                    cookie,
                    bootstrap["csrf"],
                    action="check_in",
                    project_id=project_id,
                    capture_token=bootstrap["capture_token"],
                )

            with ThreadPoolExecutor(max_workers=2) as executor:
                first = executor.submit(attempt, first_bootstrap, first_cookie, PROJECT_A)
                second = executor.submit(attempt, second_bootstrap, second_cookie, PROJECT_B)
                responses = [first.result(timeout=20), second.result(timeout=20)]

            accepted = [response for response in responses if response.status_code == 201]
            rejected = [response for response in responses if response.status_code == 409]
            self.assertEqual(len(accepted), 1, [response.text for response in responses])
            self.assertEqual(len(rejected), 1, [response.text for response in responses])
            self.assertEqual(rejected[0].json()["error"]["code"], "already_checked_in")

            state = requests.get(origin + "/presensi/api/status.php", headers=first_cookie, timeout=5)
            self.assertEqual(state.status_code, 200, state.text)
            self.assertEqual(state.json()["next_action"], "check_out")
            self.assertEqual(state.json()["active_project"]["name"], accepted[0].json()["record"]["project_name"])

    def test_any_configured_employee_uses_canonical_project_and_reaches_admin_outbox(self) -> None:
        with self.server() as origin:
            bootstrap, cookie = self.public_bootstrap(origin, name="Pegawai 2", expected_employee_id="pegawai-2")
            checked_in = self.submit(origin, cookie, bootstrap["csrf"], action="check_in")
            self.assertEqual(checked_in.status_code, 201, checked_in.text)
            self.assertEqual(checked_in.json()["record"]["employee_name"], "Pegawai 2")
            self.assertEqual(checked_in.json()["record"]["project_name"], "Griya Wellness Center")

            admin_cookie = self.admin_login(origin)
            records = requests.get(
                origin + f"/admin/api/presensi.php?project_id={PROJECT_A}",
                headers=admin_cookie,
                timeout=5,
            )
            self.assertEqual(records.status_code, 200, records.text)
            self.assertEqual(records.json()["records"][0]["employee_name"], "Pegawai 2")

            claim = requests.post(
                origin + "/presensi/api/outbox-claim.php",
                headers={"X-Presensi-Secret": OUTBOX_SECRET},
                timeout=5,
            )
            self.assertEqual(claim.status_code, 200, claim.text)
            event = claim.json()["event"]
            self.assertEqual(event["employee_name"], "Pegawai 2")
            self.assertEqual(event["project_name"], "Griya Wellness Center")
            self.assertEqual(event["latitude"], -7.354647)
            self.assertEqual(event["longitude"], 112.782624)

    def test_open_checkin_can_checkout_after_project_is_deactivated(self) -> None:
        with self.server() as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            checked_in = self.submit(origin, cookie, bootstrap["csrf"], action="check_in")
            self.assertEqual(checked_in.status_code, 201, checked_in.text)

            self.active_projects = [row for row in self.active_projects if row["id"] != PROJECT_A]
            status = requests.get(origin + "/presensi/api/status.php?employee_id=pegawai-1", headers=cookie, timeout=5)
            self.assertEqual(status.status_code, 200, status.text)
            self.assertEqual(status.json()["active_project"]["id"], "11111111-1111-4111-8111-111111111111")

            checked_out = self.submit(
                origin,
                cookie,
                checked_in.json()["csrf"],
                action="check_out",
                project_id="11111111-1111-4111-8111-111111111111",
            )
            self.assertEqual(checked_out.status_code, 201, checked_out.text)
            self.assertEqual(checked_out.json()["record"]["project_name"], "Griya Wellness Center")

    def test_open_checkin_can_checkout_when_all_projects_are_deactivated(self) -> None:
        with self.server() as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            checked_in = self.submit(origin, cookie, bootstrap["csrf"], action="check_in")
            self.assertEqual(checked_in.status_code, 201, checked_in.text)

            self.active_projects = []
            checked_out = self.submit(
                origin,
                cookie,
                checked_in.json()["csrf"],
                action="check_out",
                submission_id="sub-fedcba9876543210fedcba9876543210",
            )
            self.assertEqual(checked_out.status_code, 201, checked_out.text)
            self.assertEqual(checked_out.json()["record"]["project_name"], "Griya Wellness Center")

    def test_submission_status_confirms_only_the_exact_client_submission(self) -> None:
        with self.server() as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            own_submission = "sub-11111111111111111111111111111111"
            other_submission = "sub-22222222222222222222222222222222"
            checked_in = self.submit(origin, cookie, bootstrap["csrf"], action="check_in", submission_id=other_submission)
            self.assertEqual(checked_in.status_code, 201, checked_in.text)
            conflict = self.submit(
                origin,
                cookie,
                checked_in.json()["csrf"],
                action="check_in",
                submission_id=own_submission,
            )
            self.assertEqual(conflict.status_code, 409, conflict.text)
            self.assertEqual(conflict.json()["error"]["code"], "already_checked_in")

            own_status = requests.get(
                origin + f"/presensi/api/status.php?employee_id=pegawai-1&submission_id={own_submission}&submission_action=check_in&submission_project=11111111-1111-4111-8111-111111111111",
                headers=cookie,
                timeout=5,
            )
            other_status = requests.get(
                origin + f"/presensi/api/status.php?employee_id=pegawai-1&submission_id={other_submission}&submission_action=check_in&submission_project=11111111-1111-4111-8111-111111111111",
                headers=cookie,
                timeout=5,
            )
            self.assertEqual(own_status.status_code, 200, own_status.text)
            self.assertFalse(own_status.json()["submission_received"])
            self.assertIsNone(own_status.json()["recovery"])
            self.assertTrue(other_status.json()["submission_received"])
            recovery = other_status.json()["recovery"]
            self.assertTrue(recovery["csrf"])
            self.assertTrue(recovery["capture_token"])

            other_bootstrap, other_cookie = self.public_bootstrap(origin)
            replay = self.submit(
                origin,
                other_cookie,
                other_bootstrap["csrf"],
                action="check_in",
                capture_token=other_bootstrap["capture_token"],
                submission_id=other_submission,
            )
            self.assertEqual(replay.status_code, 409, replay.text)
            self.assertEqual(replay.json()["error"]["code"], "submission_replayed")
            stolen_status = requests.get(
                origin + f"/presensi/api/status.php?employee_id=pegawai-1&submission_id={other_submission}&submission_action=check_in&submission_project=11111111-1111-4111-8111-111111111111",
                headers=other_cookie,
                timeout=5,
            )
            self.assertEqual(stolen_status.status_code, 200, stolen_status.text)
            self.assertFalse(stolen_status.json()["submission_received"])
            self.assertIsNone(stolen_status.json()["recovery"])

            checked_out = self.submit(
                origin,
                cookie,
                recovery["csrf"],
                action="check_out",
                capture_token=recovery["capture_token"],
                submission_id="sub-33333333333333333333333333333333",
            )
            self.assertEqual(checked_out.status_code, 201, checked_out.text)

    def test_rejects_cross_origin_and_stale_observations(self) -> None:
        with self.server() as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            cross_origin = self.submit(origin, cookie, bootstrap["csrf"], action="check_in", origin_header="https://attacker.invalid")
            self.assertEqual(cross_origin.status_code, 403)
            self.assertEqual(cross_origin.json()["error"]["code"], "origin_invalid")

            stale = self.submit(origin, cookie, bootstrap["csrf"], action="check_in", observed_at_ms=int((time.time() - 180) * 1000))
            self.assertEqual(stale.status_code, 422)
            self.assertEqual(stale.json()["error"]["code"], "location_stale")
            store = self.account_root / ".hollawall-presensi"
            self.assertFalse((store / "events.json").exists())
            self.assertEqual(list((store / "photos").glob("*")), [])

    def test_auto_started_session_cannot_bypass_admin_and_public_session_remains_continuous(self) -> None:
        with self.server(auto_start=True) as origin:
            payload, cookie = self.public_bootstrap(origin)
            status = requests.get(origin + "/presensi/api/status.php?employee_id=pegawai-1", headers=cookie, timeout=5)
            self.assertEqual(status.status_code, 200, status.text)
            submitted = self.submit(
                origin,
                cookie,
                payload["csrf"],
                action="check_in",
                capture_token=payload["capture_token"],
            )
            self.assertEqual(submitted.status_code, 201, submitted.text)
            response = requests.get(origin + "/admin/api/presensi.php?project_id=11111111-1111-4111-8111-111111111111", timeout=5)
            self.assertEqual(response.status_code, 401, response.text)
            self.assertEqual(response.json()["error"]["code"], "authentication_required")

    def test_rotating_codes_hit_source_wide_login_limit_and_storage_stays_bounded(self) -> None:
        with self.server() as origin:
            response = requests.get(origin + "/presensi/api/bootstrap.php", timeout=5)
            self.assertEqual(response.status_code, 200, response.text)
            csrf = response.json()["csrf"]
            session_id = response.cookies.get("hollawall_presensi")
            headers = {
                "Cookie": f"hollawall_presensi={session_id}",
                "Origin": origin,
                "Sec-Fetch-Site": "same-origin",
            }
            statuses = []
            for index in range(30):
                login = requests.post(
                    origin + "/presensi/api/login.php",
                    headers=headers,
                    data={"csrf": csrf, "name": f"Nama Tidak Terdaftar {index:03d}"},
                    timeout=5,
                )
                statuses.append(login.status_code)
                if login.status_code == 429:
                    break
            self.assertEqual(statuses[-1], 429, statuses)
            attempts = json.loads((self.account_root / ".hollawall-presensi" / "login-attempts.json").read_text(encoding="utf-8"))
            self.assertLessEqual(len(attempts), 256)
            self.assertLessEqual(len(json.dumps(attempts).encode("utf-8")), 131_072)

    def test_expired_final_outbox_lease_becomes_terminal_unknown(self) -> None:
        root = self.account_root / ".hollawall-presensi"
        photos = root / "photos"
        root.mkdir(mode=0o700)
        photos.mkdir(mode=0o700)
        events_path = root / "events.json"
        event_id = "evt-0123456789abcdef01234567"
        events_path.write_text(json.dumps([{
            "id": event_id,
            "whatsapp_delivery": {
                "status": "pending",
                "attempts": 5,
                "next_retry_at": None,
                "provider_message_id": None,
                "last_error": None,
                "lease_token_hash": "a" * 64,
                "lease_expires_at": "2020-01-01T00:00:00+00:00",
            },
        }]) + "\n", encoding="utf-8")
        events_path.chmod(0o600)
        with self.server() as origin:
            response = requests.post(
                origin + "/presensi/api/outbox-claim.php",
                headers={"X-Presensi-Secret": "synthetic-outbox-secret-at-least-32-chars"},
                timeout=5,
            )
            self.assertEqual(response.status_code, 200, response.text)
            self.assertIsNone(response.json()["event"])
        stored = json.loads(events_path.read_text(encoding="utf-8"))[0]["whatsapp_delivery"]
        self.assertEqual(stored["status"], "unknown")
        self.assertEqual(stored["last_error"], "lease_expired_after_max_attempts")
        self.assertIsNone(stored["lease_token_hash"])
        self.assertIsNone(stored["lease_expires_at"])


    def test_rejects_black_selfie_without_writing_evidence(self) -> None:
        with self.server() as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            response = self.submit(origin, cookie, bootstrap["csrf"], action="check_in", selfie=proof_png(solid=(0, 0, 0)))
            self.assertEqual(response.status_code, 422, response.text)
            self.assertEqual(response.json()["error"]["code"], "selfie_unusable")
            store = self.account_root / ".hollawall-presensi"
            self.assertFalse((store / "events.json").exists())
            self.assertEqual(list((store / "photos").glob("*")), [])

    def test_outbox_claim_does_not_coerce_malformed_coordinates_to_null_island(self) -> None:
        root = self.account_root / ".hollawall-presensi"
        photos = root / "photos"
        root.mkdir(mode=0o700)
        photos.mkdir(mode=0o700)
        event_id = "evt-0123456789abcdef01234567"
        (photos / f"{event_id}.jpg").write_bytes(b"synthetic-jpeg")
        (photos / f"{event_id}.jpg").chmod(0o600)
        events_path = root / "events.json"
        events_path.write_text(json.dumps([{
            "id": event_id,
            "employee_name": "Pegawai 1",
            "action": "check_in",
            "project_name": "Griya Wellness Center",
            "occurred_at": "2026-11-05T08:00:00+00:00",
            "latitude": "not-a-number",
            "longitude": "",
            "accuracy_m": 10,
            "photo_name": f"{event_id}.jpg",
            "whatsapp_delivery": {
                "status": "pending",
                "attempts": 0,
                "next_retry_at": None,
                "provider_message_id": None,
                "last_error": None,
                "lease_token_hash": None,
                "lease_expires_at": None,
            },
        }]) + "\n", encoding="utf-8")
        events_path.chmod(0o600)
        with self.server() as origin:
            response = requests.post(
                origin + "/presensi/api/outbox-claim.php",
                headers={"X-Presensi-Secret": OUTBOX_SECRET},
                timeout=5,
            )
            self.assertEqual(response.status_code, 200, response.text)
            event = response.json()["event"]
            self.assertIsNone(event["latitude"])
            self.assertIsNone(event["longitude"])

    def test_legacy_event_without_coordinates_does_not_become_null_island(self) -> None:
        common = ROOT / "deploy" / "rumahweb-presensi" / "api" / "presensi-common.php"
        script = (
            f"require {str(common)!r}; "
            "$events=[['id'=>'evt-legacy','pair_id'=>'prs-legacy','action'=>'check_in',"
            "'employee_id'=>'pegawai-1','employee_name'=>'Pegawai 1','project_id'=>'11111111-1111-4111-8111-111111111111',"
            "'project_name'=>'Griya Wellness Center','occurred_at'=>'2026-10-30T00:00:00+00:00',"
            "'accuracy_m'=>12]]; echo json_encode(presensi_build_records($events));"
        )
        result = subprocess.run(["php", "-r", script], capture_output=True, text=True, check=True)
        evidence = json.loads(result.stdout)[0]["check_in"]
        self.assertIsNone(evidence["latitude"])
        self.assertIsNone(evidence["longitude"])

    def test_event_commit_failure_removes_photo_and_temporary_file(self) -> None:
        with self.server(fault="event_rename") as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            failed = self.submit(origin, cookie, bootstrap["csrf"], action="check_in")
            self.assertEqual(failed.status_code, 503, failed.text)
            self.assertEqual(failed.json()["error"]["code"], "storage_unavailable")
            store = self.account_root / ".hollawall-presensi"
            self.assertFalse((store / "events.json").exists())
            self.assertEqual(list((store / "photos").glob("*")), [])
            self.assertEqual(list(store.glob("events.*.tmp")), [])

    def test_partial_photo_write_does_not_create_an_attendance_event(self) -> None:
        with self.server(fault="photo_partial_write") as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            failed = self.submit(origin, cookie, bootstrap["csrf"], action="check_in")
            self.assertEqual(failed.status_code, 503, failed.text)
            self.assertEqual(failed.json()["error"]["code"], "storage_unavailable")
            store = self.account_root / ".hollawall-presensi"
            self.assertFalse((store / "events.json").exists())
            self.assertEqual(list((store / "photos").glob("*.jpg")), [])

    def test_partial_event_write_removes_partial_json_and_photo(self) -> None:
        with self.server(fault="event_partial_write") as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            failed = self.submit(origin, cookie, bootstrap["csrf"], action="check_in")
            self.assertEqual(failed.status_code, 503, failed.text)
            self.assertEqual(failed.json()["error"]["code"], "storage_unavailable")
            store = self.account_root / ".hollawall-presensi"
            self.assertFalse((store / "events.json").exists())
            self.assertEqual(list((store / "photos").glob("*")), [])
            self.assertEqual(list(store.glob("events.*.tmp")), [])

    def test_partial_login_attempt_write_does_not_leave_a_temporary_file(self) -> None:
        with self.server(fault="login_partial_write") as origin:
            anonymous_response = requests.get(origin + "/presensi/api/bootstrap.php", timeout=5)
            anonymous = anonymous_response.json()
            session_id = anonymous_response.cookies.get("hollawall_presensi")
            self.assertTrue(session_id)
            failed = requests.post(
                origin + "/presensi/api/login.php",
                headers={"Cookie": f"hollawall_presensi={session_id}", "Origin": origin, "Sec-Fetch-Site": "same-origin"},
                data={"csrf": anonymous["csrf"], "name": "Pegawai 1"},
                allow_redirects=False,
                timeout=5,
            )
            self.assertEqual(failed.status_code, 503, failed.text)
            self.assertEqual(failed.json()["error"]["code"], "authentication_unavailable")
            store = self.account_root / ".hollawall-presensi"
            self.assertEqual(list(store.glob("login-attempts.*.tmp")), [])

    def test_purge_removes_orphaned_photo_without_deleting_referenced_evidence(self) -> None:
        with self.server() as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            checked_in = self.submit(origin, cookie, bootstrap["csrf"], action="check_in")
            self.assertEqual(checked_in.status_code, 201, checked_in.text)
            store = self.account_root / ".hollawall-presensi"
            orphan = store / "photos" / "evt-ffffffffffffffffffffffff.jpg"
            orphan.write_bytes(self.selfie)
            orphan.chmod(0o600)

            env = {**os.environ, "HOLLAWALL_PRESENSI_CONFIG": str(self.presensi_config)}
            command = ["php", str(self.web_root / "presensi" / "bin" / "purge.php")]
            purged = subprocess.run(command, env=env, capture_output=True, text=True, check=True)
            result = json.loads(purged.stdout)
            self.assertEqual(result["removed_orphan_photos"], 1)
            self.assertFalse(orphan.exists())
            events = json.loads((store / "events.json").read_text(encoding="utf-8"))
            self.assertEqual(len(events), 1)
            self.assertTrue((store / "photos" / events[0]["photo_name"]).is_file())

    def test_retention_purge_keeps_history_and_open_checkins(self) -> None:
        with self.server() as origin:
            bootstrap, cookie = self.public_bootstrap(origin)
            first = self.submit(origin, cookie, bootstrap["csrf"], action="check_in")
            self.assertEqual(first.status_code, 201, first.text)
            second = self.submit(origin, cookie, first.json()["csrf"], action="check_out")
            self.assertEqual(second.status_code, 201, second.text)
            store = self.account_root / ".hollawall-presensi"
            events_path = store / "events.json"
            events = json.loads(events_path.read_text(encoding="utf-8"))
            old_time = "2026-01-01T00:00:00+00:00"
            for event in events:
                event["occurred_at"] = old_time
            open_photo = "evt-ffffffffffffffffffffffff.jpg"
            shutil.copy2(store / "photos" / events[0]["photo_name"], store / "photos" / open_photo)
            (store / "photos" / open_photo).chmod(0o600)
            open_event = {**events[0], "id": "evt-open-proof", "pair_id": "prs-open-proof", "employee_id": "pegawai-2", "employee_name": "Pegawai 2", "photo_name": open_photo}
            events.append(open_event)
            events_path.write_text(json.dumps(events, indent=2) + "\n", encoding="utf-8")
            events_path.chmod(0o600)
            env = {**os.environ, "HOLLAWALL_PRESENSI_CONFIG": str(self.presensi_config)}
            command = ["php", str(self.web_root / "presensi" / "bin" / "purge.php")]
            pending = subprocess.run(command, env=env, capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(pending.stdout)["removed_photos"], 0)
            for event in events[:2]:
                event["whatsapp_delivery"] = {"status": "sent", "attempts": 1}
            events_path.write_text(json.dumps(events) + "\n", encoding="utf-8")
            purged = subprocess.run(command, env=env, capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(purged.stdout)["removed_photos"], 2)
            remaining = json.loads(events_path.read_text(encoding="utf-8"))
            self.assertEqual(len(remaining), 3)
            self.assertTrue(all(event.get("photo_expired_at") and "photo_name" not in event for event in remaining[:2]))
            self.assertEqual(remaining[2]["id"], "evt-open-proof")
            self.assertEqual([path.name for path in (store / "photos").iterdir()], [open_photo])
            admin = self.admin_login(origin)
            record = requests.get(origin + f"/admin/api/presensi.php?project_id={PROJECT_A}", headers=admin, timeout=5).json()["records"]
            completed = next(item for item in record if item["status"] == "completed")
            self.assertTrue(completed["check_in"]["photo_expired"])
            self.assertEqual(completed["check_in"]["photo_url"], "")
            rerun = subprocess.run(command, env=env, capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(rerun.stdout)["removed_photos"], 0)

    def test_purge_reconciles_precommit_and_postcommit_quarantines(self) -> None:
        store = self.account_root / ".hollawall-presensi"
        photos = store / "photos"
        photos.mkdir(parents=True, mode=0o700)
        store.chmod(0o700)
        precommit_name = "evt-111111111111111111111111.jpg"
        normal_name = "evt-222222222222222222222222.jpg"
        orphan_name = "evt-333333333333333333333333.jpg"
        events = [
            {"id": "evt-in", "pair_id": "prs-old", "action": "check_in", "occurred_at": "2026-01-01T00:00:00+00:00", "photo_name": precommit_name},
            {"id": "evt-out", "pair_id": "prs-old", "action": "check_out", "occurred_at": "2026-01-01T01:00:00+00:00", "photo_name": normal_name},
        ]
        events_path = store / "events.json"
        events_path.write_text(json.dumps(events) + "\n", encoding="utf-8")
        events_path.chmod(0o600)
        (photos / f"{precommit_name}.purge-aaaaaaaaaaaa").write_bytes(b"precommit")
        (photos / normal_name).write_bytes(b"normal")
        (photos / f"{orphan_name}.purge-bbbbbbbbbbbb").write_bytes(b"postcommit")
        for path in photos.iterdir():
            path.chmod(0o600)
        env = {**os.environ, "HOLLAWALL_PRESENSI_CONFIG": str(self.presensi_config)}
        command = ["php", str(self.web_root / "presensi" / "bin" / "purge.php")]
        first = subprocess.run(command, env=env, capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(first.stdout)["removed_photos"], 2)
        saved = json.loads(events_path.read_text(encoding="utf-8"))
        self.assertEqual(len(saved), 2)
        self.assertTrue(all(event.get("photo_expired_at") for event in saved))
        self.assertEqual(list(photos.iterdir()), [])
        second = subprocess.run(command, env=env, capture_output=True, text=True, check=True)
        self.assertIn('"removed_events":0', second.stdout)
        self.assertEqual(list(photos.iterdir()), [])

    def test_purge_cleanup_failure_is_nonzero(self) -> None:
        store = self.account_root / ".hollawall-presensi"
        photos = store / "photos"
        photos.mkdir(parents=True, mode=0o700)
        store.chmod(0o700)
        (store / "events.json").write_text("[]\n", encoding="utf-8")
        (store / "events.json").chmod(0o600)
        blocked = photos / "evt-444444444444444444444444.jpg.purge-cccccccccccc"
        blocked.mkdir()
        env = {**os.environ, "HOLLAWALL_PRESENSI_CONFIG": str(self.presensi_config)}
        command = ["php", str(self.web_root / "presensi" / "bin" / "purge.php")]
        result = subprocess.run(command, env=env, capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("purge failed", result.stderr.lower())

    def assert_config_rejected(self, config: str) -> None:
        self.presensi_config.write_text(config, encoding="utf-8")
        self.presensi_config.chmod(0o600)
        with self.server() as origin:
            response = requests.get(origin + "/presensi/api/bootstrap.php", timeout=5)
            self.assertEqual(response.status_code, 503, response.text)
            self.assertEqual(response.json()["error"]["code"], "configuration_invalid")

    def test_config_wrong_mode_and_symlink_fail_closed(self) -> None:
        if os.name == "nt":
            self.skipTest("Windows PHP does not expose POSIX file modes or unprivileged symlink creation.")
        self.presensi_config.chmod(0o644)
        with self.server() as origin:
            wrong_mode = requests.get(origin + "/presensi/api/bootstrap.php", timeout=5)
            self.assertEqual(wrong_mode.status_code, 503, wrong_mode.text)
            self.assertEqual(wrong_mode.json()["error"]["code"], "configuration_unavailable")
        self.presensi_config.chmod(0o600)
        real_config = self.account_root / ".hollawall-presensi-real.php"
        self.presensi_config.rename(real_config)
        self.presensi_config.symlink_to(real_config)
        with self.server() as origin:
            symlinked = requests.get(origin + "/presensi/api/bootstrap.php", timeout=5)
            self.assertEqual(symlinked.status_code, 503, symlinked.text)
            self.assertEqual(symlinked.json()["error"]["code"], "configuration_insecure")

    def test_all_required_employees_plus_duplicate_fail_closed(self) -> None:
        duplicate = "<?php return ['retention_days'=>90,'employees'=>[['id'=>'pegawai-1','name'=>'Pegawai 1'],['id'=>'pegawai-2','name'=>'Pegawai 2'],['id'=>'pegawai-3','name'=>'Pegawai 3'],['id'=>'pegawai-1','name'=>'Pegawai 1']],'projects'=>[['id'=>'11111111-1111-4111-8111-111111111111','name'=>'Griya Wellness Center','company'=>'Holla','active'=>true]]];"
        self.assert_config_rejected(duplicate)

    def test_active_inactive_duplicate_project_identity_fails_closed(self) -> None:
        duplicate = "<?php return ['retention_days'=>90,'employees'=>[['id'=>'pegawai-1','name'=>'Pegawai 1'],['id'=>'pegawai-2','name'=>'Pegawai 2'],['id'=>'pegawai-3','name'=>'Pegawai 3']],'projects'=>[['id'=>'11111111-1111-4111-8111-111111111111','name'=>'Griya Wellness Center','company'=>'Holla','active'=>true],['id'=>'11111111-1111-4111-8111-111111111111','name'=>'Griya Wellness Center','company'=>'Holla','active'=>false]]];"
        self.assert_config_rejected(duplicate)

    def test_inactive_duplicate_project_names_fail_closed(self) -> None:
        duplicate = "<?php return ['retention_days'=>90,'employees'=>[['id'=>'pegawai-1','name'=>'Pegawai 1'],['id'=>'pegawai-2','name'=>'Pegawai 2'],['id'=>'pegawai-3','name'=>'Pegawai 3']],'projects'=>[['id'=>'11111111-1111-4111-8111-111111111111','name'=>'Griya Wellness Center','company'=>'Holla','active'=>true],['id'=>'p26-old-a','name'=>'Arsip Sama','active'=>false],['id'=>'p26-old-b','name'=>'arsip sama','active'=>false]]];"
        self.assert_config_rejected(duplicate)


if __name__ == "__main__":
    unittest.main()
