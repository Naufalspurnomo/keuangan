import subprocess
import unittest
from pathlib import Path

from tests.release_test_support import build_release


ROOT = Path(__file__).resolve().parents[1]
ABSEN = ROOT / "artifacts" / "rumahweb-presensi-release" / "presensi"
ADMIN = ROOT / "artifacts" / "rumahweb-admin-release" / "admin"


class PresensiReleaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        build_release(ROOT, "build_rumahweb_presensi_release.py")
        build_release(ROOT, "build_rumahweb_admin_release.py")

    def test_employee_release_has_camera_location_and_no_gallery_fallback(self) -> None:
        page = (ABSEN / "presensi" / "index.php").read_text(encoding="utf-8")
        script = (ABSEN / "assets" / "presensi.js").read_text(encoding="utf-8")
        self.assertIn("Presensi Hollawall", page)
        self.assertIn('id="location-copy"', page)
        self.assertIn("position.latitude.toFixed(6)", script)
        self.assertNotIn("Lokasi proyek", page)
        self.assertIn("navigator.mediaDevices.getUserMedia", script)
        self.assertIn("facingMode", script)
        self.assertIn("navigator.geolocation.getCurrentPosition", script)
        self.assertIn("enableHighAccuracy: true", script)
        self.assertNotIn('type="file"', page)
        self.assertNotIn("webkitdirectory", page)
        self.assertNotIn("localStorage", script)
        self.assertIn("new URLSearchParams(window.location.search)", script)
        self.assertIn("Dipilih dari QR", script)

    def test_employee_page_restores_session_before_showing_login(self) -> None:
        page = (ABSEN / "presensi" / "index.php").read_text(encoding="utf-8")
        script = (ABSEN / "assets" / "presensi.js").read_text(encoding="utf-8")
        self.assertIn('id="session-loader"', page)
        self.assertIn('id="session-loader-title">Memulihkan sesi', page)
        self.assertIn('id="login-card" class="login-card" aria-labelledby="login-title" hidden', page)
        self.assertIn("/presensi/api/session.php", script)
        self.assertIn("/presensi/api/destinations.php", script)
        common = (ROOT / "deploy" / "rumahweb-presensi" / "api" / "presensi-common.php").read_text(encoding="utf-8")
        self.assertIn("const PRESENSI_PUBLIC_PATH = '/presensi/';", common)

    def test_employee_session_remembers_a_device_with_bounded_expiry(self) -> None:
        common = (ROOT / "deploy" / "rumahweb-presensi" / "api" / "presensi-common.php").read_text(encoding="utf-8")
        self.assertIn("const PRESENSI_SESSION_LIFETIME = 7_776_000;", common)
        self.assertIn("const PRESENSI_SESSION_IDLE_LIFETIME = 2_592_000;", common)

    def test_public_api_and_admin_api_share_private_store_contract(self) -> None:
        for path in (
            ABSEN / "api" / "bootstrap.php",
            ABSEN / "api" / "session.php",
            ABSEN / "api" / "destinations.php",
            ABSEN / "api" / "status.php",
            ABSEN / "api" / "submit.php",
            ABSEN / "api" / "presensi-common.php",
            ADMIN / "api" / "presensi.php",
            ADMIN / "api" / "presensi-all.php",
            ADMIN / "api" / "presensi-photo.php",
            ADMIN / "api" / "presensi-common.php",
            ABSEN / "bin" / "purge.php",
        ):
            self.assertTrue(path.is_file(), path)
        submit = (ABSEN / "api" / "submit.php").read_text(encoding="utf-8")
        common = (ABSEN / "api" / "presensi-common.php").read_text(encoding="utf-8")
        photo = (ADMIN / "api" / "presensi-photo.php").read_text(encoding="utf-8")
        admin_common = (ADMIN / "api" / "presensi-common.php").read_text(encoding="utf-8")
        self.assertIn("hash_equals", submit)
        self.assertNotIn("haversine", common.lower())
        self.assertNotIn("outside_geofence", submit)
        self.assertIn("'latitude' => round((float) $latitude, 6)", submit)
        self.assertIn("'longitude' => round((float) $longitude, 6)", submit)
        self.assertIn("flock", common)
        self.assertIn("finfo", common)
        self.assertIn("getimagesizefromstring", common)
        self.assertIn(".hollawall-presensi", common)
        self.assertNotIn("public_html/.hollawall-presensi", common)
        self.assertIn("presensi_admin_session", photo)
        global_feed = (ADMIN / "api" / "presensi-all.php").read_text(encoding="utf-8")
        self.assertIn("presensi.admin.feed.v1", global_feed)
        self.assertIn("presensi_admin_session", global_feed)
        self.assertIn("$limit > 100", global_feed)
        self.assertIn("next_offset", global_feed)
        self.assertIn("hollawall_admin_user", admin_common)
        self.assertIn("PRESENSI_ADMIN_SESSION_ABSOLUTE_LIFETIME", admin_common)
        self.assertIn("authenticated_at", admin_common)
        self.assertIn("X-Content-Type-Options", photo)

    def test_release_manifests_cover_every_payload_file(self) -> None:
        for payload in (ABSEN, ADMIN):
            manifest = payload / "SHA256SUMS"
            identity = payload / "release-manifest.json"
            self.assertTrue(manifest.is_file(), manifest)
            self.assertTrue(identity.is_file(), identity)
            rows = [line.split("  ", 1)[1] for line in manifest.read_text(encoding="utf-8").splitlines()]
            files = [
                path.relative_to(payload).as_posix()
                for path in sorted(payload.rglob("*"))
                if path.is_file() and path.name not in {"SHA256SUMS", "release-manifest.json"}
            ]
            self.assertEqual(rows, files)

    def test_employee_page_uses_hollawall_brand_system(self) -> None:
        page = (ABSEN / "presensi" / "index.php").read_text(encoding="utf-8")
        css = (ABSEN / "assets" / "presensi.css").read_text(encoding="utf-8")
        self.assertIn('<meta name="theme-color" content="#163746" />', page)
        self.assertIn("--holla-orange: #fb9202;", css)
        self.assertIn("--holla-cyan: #18b8c6;", css)
        self.assertIn("font-family: 'Montserrat'", css)
        self.assertNotIn("font-family: 'Staatliches'", css)
        self.assertNotIn("font-family: Inter", css)
        self.assertNotIn("font-family: Georgia", css)
        for font in (
            "Montserrat-Regular.ttf",
            "Montserrat-SemiBold.ttf",
            "Montserrat-Bold.ttf",
        ):
            self.assertTrue((ABSEN / "fonts" / font).is_file(), font)

    def test_employee_primary_actions_use_accessible_ink_on_orange(self) -> None:
        css = (ABSEN / "assets" / "presensi.css").read_text(encoding="utf-8")
        self.assertIn(".primary-button { color: #fff; background: var(--action-orange); }", css)
        submit = css.rsplit(".submit-button {", 1)[1].split("}", 1)[0]
        self.assertIn("color: #fff;", submit)
        self.assertIn(".submit-button small { color: inherit;", css)
        self.assertIn("button:disabled { color: var(--text-secondary); background: #e6edef; cursor: not-allowed; }", css)
        self.assertIn(".submit-button:disabled { color: var(--text-secondary); background: #e6edef; }", css)

    def test_release_contains_no_runtime_data_or_secret(self) -> None:
        forbidden_names = {"events.json", "rate-limits.json", ".hollawall-presensi.php"}
        for release in (ABSEN, ADMIN):
            self.assertFalse(any(path.name in forbidden_names for path in release.rglob("*")))
            for path in release.rglob("*"):
                if not path.is_file():
                    continue
                body = path.read_bytes()
                self.assertNotIn(b"synthetic-proof-token", body, str(path))
                self.assertNotIn(b"RW_FTP_PASSWORD", body, str(path))


if __name__ == "__main__":
    unittest.main()
