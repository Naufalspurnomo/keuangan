"""agent.php end to end: a real PHP server in front of a local HTTPS upstream."""

from __future__ import annotations

import base64
import hashlib
import hmac
import http.server
import json
import os
import shutil
import socket
import ssl
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
PROXY = ROOT / "deploy" / "rumahweb-admin" / "api" / "agent.php"
RUN = "3b0c6a1e-5d5f-4a57-9f0e-1c2d3e4f5a6b"
SECRET = "test-only-actor-assertion-secret-0123456789"
CSRF = "owner-csrf-token-0001"
WRITE = {"Origin": "https://hollawall.test", "Sec-Fetch-Site": "same-origin", "X-CSRF-Token": CSRF,
         "Idempotency-Key": "agent-key-0123456789"}


class Upstream(http.server.BaseHTTPRequestHandler):
    seen: list[dict] = []
    reply: tuple[int, dict | str] = (200, {})

    def _answer(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        self.seen.append({"method": self.command, "path": self.path, "headers": dict(self.headers), "body": body})
        status, payload = self.reply
        raw = (payload if isinstance(payload, str) else json.dumps(payload)).encode()
        self.send_response(status)
        self.send_header("Content-Type", "text/html" if isinstance(payload, str) else "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    do_GET = do_POST = _answer

    def log_message(self, *_args):
        pass


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.fixture(scope="module")
def site(tmp_path_factory):
    if shutil.which("php") is None or shutil.which("openssl") is None:
        pytest.skip("php or openssl CLI is unavailable")
    account = tmp_path_factory.mktemp("account")
    certificate, key = account / "cert.pem", account / "key.pem"
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", str(key), "-out", str(certificate),
         "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"],
        check=True, capture_output=True,
    )
    upstream = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certificate, key)
    upstream.socket = context.wrap_socket(upstream.socket, server_side=True)
    threading.Thread(target=upstream.serve_forever, daemon=True).start()

    api = account / "public_html" / "admin" / "api"
    api.mkdir(parents=True)
    shutil.copy2(PROXY, api / "agent.php")
    sessions = account / ".hollawall-admin-sessions"
    sessions.mkdir(mode=0o700)
    (account / ".hollawall-admin.php").write_text(f"""<?php return [
'username' => 'owner', 'proxy_token' => 'owner-proxy-token-0001', 'public_origin' => 'https://hollawall.test',
'upstream_snapshot_url' => 'https://localhost:{upstream.server_port}/api/dashboard/v1/snapshot',
'dashboard_actor_assertion_audience' => 'hollawall-finance-api', 'dashboard_actor_assertion_secret' => '{SECRET}',
'owner_email' => 'Owner@Example.test'];""")
    (account / "public_html" / "admin" / "test-login.php").write_text(f"""<?php
session_name('hollawall_admin');
session_save_path({json.dumps(str(sessions))});
session_set_cookie_params(['path'=>'/admin/','secure'=>true,'httponly'=>true,'samesite'=>'Strict']);
session_start();
$_SESSION = ['hollawall_admin_user'=>'owner','authenticated_at'=>time(),'last_seen'=>time(),'cookie_renewed_at'=>time(),'csrf'=>{json.dumps(CSRF)}];
echo '{{}}';
""")
    port = _free_port()
    process = subprocess.Popen(
        ["php", "-d", f"curl.cainfo={certificate}", "-S", f"127.0.0.1:{port}", "-t", str(account / "public_html")],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        env={name: value for name, value in os.environ.items() if name != "HOLLAWALL_ADMIN_CONFIG" and "proxy" not in name.lower()},
    )
    try:
        for _ in range(60):
            try:
                response = urllib.request.urlopen(f"http://127.0.0.1:{port}/admin/test-login.php", timeout=0.5)
                break
            except OSError:
                time.sleep(0.05)
        else:
            raise RuntimeError("PHP test server did not start")
        yield f"http://127.0.0.1:{port}/admin/api/agent.php", response.headers["Set-Cookie"].split(";", 1)[0]
    finally:
        process.terminate()
        process.wait(timeout=3)
        upstream.shutdown()


@pytest.fixture()
def call(site):
    url, cookie = site
    Upstream.seen.clear()
    Upstream.reply = (200, {"api_version": "dashboard.v1", "data": {"ok": True}})

    def send(query, body=None, headers=None, *, signed_in=True):
        request = urllib.request.Request(
            f"{url}?{query}", method="GET" if body is None else "POST",
            data=None if body is None else json.dumps(body).encode(),
            headers={**({"Cookie": cookie} if signed_in else {}),
                     **({} if body is None else {"Content-Type": "application/json", **WRITE}), **(headers or {})},
        )
        try:
            response = urllib.request.urlopen(request, timeout=5)
        except urllib.error.HTTPError as error:
            response = error
        return response.status, json.loads(response.read())

    return send


def test_a_signed_in_admin_reaches_the_agent_with_a_signed_request(call):
    assert call("action=state")[0] == 200
    status, body = call("action=start", {"conversation_id": None, "prompt": "beli cat 500rb \u2013 jayapura"})
    assert (status, body["data"]) == (200, {"ok": True})
    read, write = Upstream.seen
    assert (read["method"], read["path"]) == ("GET", "/api/dashboard/v1/agent/state")
    assert (write["method"], write["path"]) == ("POST", "/api/dashboard/v1/agent/runs")
    assert json.loads(write["body"]) == {"conversation_id": None, "prompt": "beli cat 500rb \u2013 jayapura"}
    assert write["headers"]["Idempotency-Key"] == WRITE["Idempotency-Key"]
    assert write["headers"]["X-Hollawall-Proxy-Token"] == "owner-proxy-token-0001"
    encoded, signature = write["headers"]["X-Hollawall-Actor-Assertion"].split(".")
    expected = base64.urlsafe_b64encode(hmac.new(SECRET.encode(), encoded.encode(), hashlib.sha256).digest()).rstrip(b"=")
    assert signature.encode() == expected
    claims = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
    assert claims["path"] == write["path"] and claims["body_sha256"] == hashlib.sha256(write["body"]).hexdigest()
    assert claims["email"] == "owner@example.test" and claims["exp"] - claims["iat"] == 60


def test_ids_become_paths_only_when_they_are_ids(call):
    assert call(f"action=file&id={RUN}&position=0")[0] == 200
    assert call(f"action=confirm&id={RUN}", {"confirmation": "hapus"})[0] == 200
    assert [item["path"].removeprefix("/api/dashboard/v1/agent") for item in Upstream.seen] == [
        f"/runs/{RUN}/files/0", f"/runs/{RUN}/confirm"]
    for query in ("action=run", "action=run&id=../state", f"action=run&id={RUN}%0a", f"action=file&id={RUN}&position=x"):
        assert call(query)[0] == 422, query
    assert call("action=confirm")[0] == 400, "a write must not be reachable with GET"
    assert call("action=unknown", {})[0] == 400
    assert len(Upstream.seen) == 2


@pytest.mark.parametrize(("headers", "body", "status", "code"), [
    ({"Origin": "https://evil.test"}, {"prompt": "x"}, 403, "same_origin_required"),
    ({"Sec-Fetch-Site": "cross-site"}, {"prompt": "x"}, 403, "same_origin_required"),
    ({"X-CSRF-Token": "salah"}, {"prompt": "x"}, 403, "csrf_validation_failed"),
    ({"Idempotency-Key": "pendek"}, {"prompt": "x"}, 422, "idempotency_key_required"),
    ({"Content-Type": "text/plain"}, {"prompt": "x"}, 415, "json_required"),
    ({}, {"prompt": "x", "actor": "boss"}, 422, "unsupported_fields"),
    ({}, {"prompt": {"a": 1}}, 422, "unsupported_fields"),
    ({}, {"prompt": "x" * 40000}, 413, "request_too_large"),
])
def test_unsafe_writes_stop_before_the_network(call, headers, body, status, code):
    result = call("action=start", body, headers)
    assert (result[0], result[1]["error"]["code"]) == (status, code)
    assert not Upstream.seen


def test_visitors_are_refused(call):
    assert call("action=state", signed_in=False)[0] == 401
    assert call("action=start", {"prompt": "x"}, signed_in=False)[0] == 401
    assert not Upstream.seen


def test_only_understood_answers_come_back(call):
    Upstream.reply = (409, {"error": {"code": "agent_busy", "message": "Tunggu sebentar."}})
    assert call("action=state") == (409, {"error": {"code": "agent_busy", "message": "Tunggu sebentar."}})
    Upstream.reply = (401, {"error": {"code": "authentication_required", "message": "x"}})
    assert call("action=state")[0] == 503, "a server sign-in problem must not look like an expired admin session"
    Upstream.reply = (500, "<html>Traceback rahasia</html>")
    status, body = call("action=state")
    assert status == 502 and "rahasia" not in json.dumps(body)
    Upstream.reply = (404, "<html>not found</html>")
    assert call("action=state")[1]["error"]["code"] == "agent_not_deployed"
