from __future__ import annotations

import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "check_public_surface.py"
WORKFLOW = ROOT / ".github" / "workflows" / "production-smoke.yml"
MANIFEST_SCRIPT = ROOT / "scripts" / "check_release_manifest.py"


def run_checker(responses: list[bytes], tmp_path: Path) -> subprocess.CompletedProcess[str]:
    calls = 0

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            nonlocal calls
            body = responses[min(calls, len(responses) - 1)]
            calls += 1
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=UTF-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:
            del format, args

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        result = subprocess.run(
            [
                sys.executable,
                str(SCRIPT),
                "--url",
                f"http://127.0.0.1:{server.server_port}/admin/",
                "--marker",
                "Hollawall",
                "--output",
                str(tmp_path / "surface.html"),
                "--attempts",
                "3",
                "--delay-seconds",
                "0",
            ],
            cwd=ROOT,
            text=True,
            capture_output=True,
        )
        result.calls = calls  # type: ignore[attr-defined]
        return result
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def test_public_surface_checker_recovers_from_transient_empty_200(tmp_path: Path) -> None:
    result = run_checker([b"", b"", b"<html><title>Hollawall</title></html>"], tmp_path)
    assert result.returncode == 0, result.stderr + result.stdout
    assert result.calls == 3  # type: ignore[attr-defined]
    assert "attempt=3" in result.stdout
    assert "marker=yes" in result.stdout


def test_public_surface_checker_fails_closed_after_bounded_attempts(tmp_path: Path) -> None:
    result = run_checker([b""], tmp_path)
    assert result.returncode != 0
    assert result.calls == 3  # type: ignore[attr-defined]
    assert "marker=no" in result.stdout


def test_public_surface_checker_rejects_file_scheme_without_copying(tmp_path: Path) -> None:
    source = tmp_path / "private.html"
    source.write_text("<html>Hollawall</html>", encoding="utf-8")
    output = tmp_path / "copied.html"
    result = subprocess.run(
        [
            sys.executable,
            str(SCRIPT),
            "--url",
            source.as_uri(),
            "--marker",
            "Hollawall",
            "--output",
            str(output),
            "--attempts",
            "1",
            "--delay-seconds",
            "0",
        ],
        cwd=ROOT,
        text=True,
        capture_output=True,
    )
    assert result.returncode != 0
    assert not output.exists()
    assert "unsupported URL scheme" in result.stdout


def run_manifest_checker(responses: list[bytes], tmp_path: Path, expected: str) -> subprocess.CompletedProcess[str]:
    calls = 0

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            nonlocal calls
            if "_smoke=" in self.path or self.headers.get("Accept") != "application/json":
                body = b"<html>generic fallback</html>"
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            body = responses[min(calls, len(responses) - 1)]
            calls += 1
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:
            del format, args

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        result = subprocess.run(
            [
                sys.executable,
                str(MANIFEST_SCRIPT),
                "--url",
                f"http://127.0.0.1:{server.server_port}/release-manifest.json",
                "--expected-revision",
                expected,
                "--output",
                str(tmp_path / "manifest.json"),
                "--attempts",
                "3",
                "--delay-seconds",
                "0",
            ],
            cwd=ROOT,
            text=True,
            capture_output=True,
        )
        result.calls = calls  # type: ignore[attr-defined]
        return result
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)


def test_release_manifest_checker_recovers_to_exact_revision(tmp_path: Path) -> None:
    expected = "a" * 40
    wrong = b'{"artifact_revision":"' + b"b" * 40 + b'"}'
    exact = b'{"artifact_revision":"' + expected.encode() + b'"}'
    result = run_manifest_checker([b"", wrong, exact], tmp_path, expected)
    assert result.returncode == 0, result.stderr + result.stdout
    assert result.calls == 3  # type: ignore[attr-defined]
    assert "revision_match=yes" in result.stdout


def test_release_manifest_checker_fails_closed_on_wrong_revision(tmp_path: Path) -> None:
    expected = "a" * 40
    wrong = b'{"artifact_revision":"' + b"b" * 40 + b'"}'
    result = run_manifest_checker([wrong], tmp_path, expected)
    assert result.returncode != 0
    assert result.calls == 3  # type: ignore[attr-defined]
    assert "revision_match=no" in result.stdout


def test_production_smoke_uses_bounded_public_surface_checker() -> None:
    workflow = WORKFLOW.read_text(encoding="utf-8")
    assert "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1" in workflow
    assert workflow.count("scripts/check_public_surface.py") == 2
    assert "--attempts 5" in workflow
    denial = workflow.split("- name: Check anonymous denial", 1)[1].split(
        "- name: Check authenticated Rumahweb snapshot proxy", 1
    )[0]
    assert "for attempt in {1..5}" in denial
    assert "anonymous access was not denied after retries" in denial
    proxy = workflow.split("- name: Check authenticated Rumahweb snapshot proxy", 1)[1].split(
        "- name: Check backend health, snapshot, and release provenance", 1
    )[0]
    assert "for attempt in {1..8}" in proxy
    assert "authenticated_snapshot_proxy=failed" in proxy


def test_production_smoke_retries_on_a_fresh_runner_before_alerting() -> None:
    workflow = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    jobs = workflow["jobs"]
    assert jobs["retry"]["steps"] == jobs["smoke"]["steps"]
    assert jobs["retry"]["needs"] == "smoke"
    assert "needs.smoke.outputs.passed != 'true'" in jobs["retry"]["if"]
    assert jobs["smoke"]["continue-on-error"] is True
    assert "continue-on-error" not in jobs["retry"]
    assert jobs["smoke"]["steps"][-2]["id"] == "verdict"
    close, alert = jobs["incident"]["steps"]
    assert "needs.retry.result == 'success'" in close["if"]
    assert alert["if"] == "needs.retry.result == 'failure'"
