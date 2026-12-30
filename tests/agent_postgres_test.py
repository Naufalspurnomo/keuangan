"""The Agent against real finance services and a real PostgreSQL schema."""

from __future__ import annotations

import json
import os
import re
import time
import uuid
from datetime import date

import pytest

pytestmark = pytest.mark.skipif(
    not os.getenv("AGENT_TEST_DATABASE_URL"), reason="AGENT_TEST_DATABASE_URL is not configured"
)

SECRET = "test-only-actor-assertion-secret-0123456789"
TOKEN = "test-only-proxy-token-0123456789"
BASE = "/api/dashboard/v1/agent"


class ScriptedModel:
    """Stands in for a provider: each entry is text, tool calls, an error, or a function of the messages."""

    def __init__(self):
        self.script = []
        self.seen = []

    def list_models(self, provider):
        self.provider = provider
        return ["model-a", "model-b"]

    def supports_tools(self, provider):
        self.provider = provider
        return provider.model != "model-tanpa-alat"

    def complete(self, provider, messages, tools=(), *, on_text=None, **_timeouts):
        from services.agent.llm import Completion

        self.seen.append(list(messages))
        reply = self.script.pop(0)
        if callable(reply):
            reply = reply(messages)
        if isinstance(reply, Exception):
            raise reply
        if isinstance(reply, str):
            if on_text:
                on_text(reply)
            return Completion(reply, [])
        return Completion("", [
            {"id": f"call_{uuid.uuid4().hex[:8]}", "name": name, "arguments": json.dumps(arguments)}
            for name, arguments in reply
        ])


@pytest.fixture(scope="module")
def dsn():
    import psycopg

    value = os.environ["AGENT_TEST_DATABASE_URL"]
    with psycopg.connect(value, autocommit=True) as connection:
        connection.execute("DROP SCHEMA public CASCADE")
        connection.execute("CREATE SCHEMA public")
    return value


@pytest.fixture(scope="module")
def environment(dsn):
    patch = pytest.MonkeyPatch()
    import hashlib

    for key, value in {
        "DATABASE_URL": dsn, "CANONICAL_FINANCE_ACTIVATE": "1", "RELEASE_SHA": "a" * 40,
        "CANONICAL_FINANCE_API_ENABLED": "1", "CANONICAL_FINANCE_READS_ENABLED": "1",
        "CANONICAL_FINANCE_WRITES_ENABLED": "1", "CANONICAL_FINANCE_LATCH_ENFORCED": "1",
        "PROJECT_DOCUMENT_WRITES_ENABLED": "1", "DASHBOARD_ACTOR_ASSERTION_REQUIRED": "1",
        "DASHBOARD_ACTOR_ASSERTION_SECRET": SECRET, "DASHBOARD_OWNER_EMAIL": "owner@example.test",
        "DASHBOARD_PROXY_TOKEN_HASH": hashlib.sha256(TOKEN.encode()).hexdigest(),
    }.items():
        patch.setenv(key, value)
    for key in ("STATE_DATABASE_URL", "KOYEB_GIT_SHA", "AGENT_ENCRYPTION_SECRET"):
        patch.delenv(key, raising=False)
    from flask import Flask

    from dashboard_api import register_dashboard
    from scripts.activate_canonical_finance import activate
    from services.project_document_repository import ensure_project_document_schema
    from services.financial_schema import (
        apply_financial_migrations,
        load_production_bootstrap_migrations,
    )

    apply_financial_migrations(dsn, migrations=load_production_bootstrap_migrations())
    # main.py replays the project-document migrations at startup.
    ensure_project_document_schema(dsn)
    activate()
    app = Flask(__name__)
    app.secret_key = "test"
    register_dashboard(app)
    yield app
    patch.undo()


class Admin:
    def __init__(self, app, model):
        self.app, self.model = app, model
        self.runner = app.extensions["agent_runner"]
        self.client = app.test_client()
        self.conversation = None

    def request(self, method, path, body=None, *, key=None, token=TOKEN, sign=True):
        import hashlib

        from dashboard_api.auth import build_upstream_actor_assertion

        raw = json.dumps(body or {}).encode() if method == "POST" else b""
        headers = {"X-Hollawall-Proxy-Token": token, "Idempotency-Key": key or uuid.uuid4().hex}
        if sign:
            now = int(time.time())
            headers["X-Hollawall-Actor-Assertion"] = build_upstream_actor_assertion({
                "actor_id": "admin-1", "email": "owner@example.test", "role": "boss", "aud": "hollawall-finance-api",
                "method": method, "path": BASE + path, "body_sha256": hashlib.sha256(raw).hexdigest(),
                "nonce": uuid.uuid4().hex, "iat": now, "exp": now + 50,
            }, SECRET)
        return self.client.open(BASE + path, method=method, data=raw or None, headers=headers,
                                content_type="application/json")

    def ok(self, method, path, body=None, **options):
        response = self.request(method, path, body, **options)
        assert response.status_code == 200, response.get_json()
        return response.get_json()["data"]

    def settle(self, run_id):
        for _ in range(400):
            run = self.ok("GET", f"/runs/{run_id}")
            if run["status"] not in {"queued", "running", "executing"}:
                return run
            time.sleep(0.02)
        raise AssertionError(run)

    def say(self, text, *script, fresh=False):
        if fresh:
            self.conversation = None
        self.model.script = list(script)
        run = self.ok("POST", "/runs", {"conversation_id": self.conversation, "prompt": text})
        self.conversation = run["conversation_id"]
        return self.settle(run["id"])

    def confirm(self, run, *script, word=None):
        self.model.script = list(script)
        self.ok("POST", f"/runs/{run['id']}/confirm", {"confirmation": word} if word else {})
        return self.settle(run["id"])

    def snapshot(self):
        from services.agent.data import Ledger

        return Ledger(self.runner._load_snapshot())


@pytest.fixture()
def admin(environment):
    model = ScriptedModel()
    runner = environment.extensions["agent_runner"]
    runner.client = model
    runner._waits = (0, 0)
    runner._ledger = None
    person = Admin(environment, model)
    if not runner.store.active_provider():
        from services.agent.crypto import encrypt_key

        identity = runner.store.save_provider(None, {
            "name": "Uji", "prefix": "uji", "api_type": "chat_completions", "base_url": "https://provider.example/v1",
            "api_key_cipher": encrypt_key("sk-rahasia-1234567890"), "api_key_hint": "…7890", "model": "model-a",
            "models": ["model-a"], "supports_tools": True})
        runner.store.activate_provider(identity)
    return person


@pytest.fixture(scope="module")
def issuer(environment):
    documents = environment.extensions["agent_runner"].services.documents
    documents.upsert_issuer_profile(
        issuer_key="hollawall", legal_name="CV Uji", display_name="Hollawall", number_code="HW", address="Surabaya",
        bank_details={"bank": "UJI", "account_number": "1", "account_name": "Uji"},
        actor={"email": "owner@example.test"}, expected_version=0, idempotency_key="agent-test-issuer-0001")


def plan(title, *actions):
    return [("ajukan_rencana", {"judul": title, "aksi": list(actions)})]


@pytest.fixture()
def project(admin, issuer):
    name = f"Mural Jayapura {uuid.uuid4().hex[:4]}"
    run = admin.say("bikin project", plan("Project baru", {
        "jenis": "buat_project", "nama": name, "klien": "Bu Rina", "unit": "holla"}), fresh=True)
    assert run["status"] == "awaiting", run
    run = admin.confirm(run, "Project sudah dibuat.")
    assert run["plans"][0]["status"] == "selesai", run
    return name


def test_story_becomes_a_confirmed_transaction(admin, project):
    run = admin.say(
        "tadi beli cat buat yang jayapura 500rb",
        [("cari_project", {"kata": project})],
        plan("Catat pembelian cat", {"jenis": "catat_transaksi", "arah": "keluar", "project": project, "jumlah": 500000,
                                     "kategori": "bahan", "keterangan": "Beli cat"}),
        fresh=True,
    )
    assert run["status"] == "awaiting"
    card = run["plans"][-1]
    assert ["Jumlah", "Rp500.000"] in card["aksi"][0]["fields"]
    assert "command" not in json.dumps(run)
    assert not admin.snapshot().filter({"project": project}), "nothing may be saved before Konfirmasi"

    run = admin.confirm(run, "Sudah dicatat: cat Rp500.000.")
    assert run["status"] == "done" and run["unverified"] == []
    rows = admin.snapshot().filter({"project": project})
    assert [(row.expense, row.category, row.description, row.day) for row in rows] == [
        (500000, "Bahan", "Beli cat", _today())]
    assert '"status": "berhasil"' in admin.model.seen[-1][-1]["content"]


def _today():
    from services.agent.actions import today

    return today().isoformat()


def test_correcting_words_replace_the_waiting_plan(admin, project):
    action = {"jenis": "catat_transaksi", "arah": "keluar", "project": project, "jumlah": 500000,
              "kategori": "Bahan", "keterangan": "Beli cat"}
    first = admin.say("beli cat 500rb", plan("Catat", action), fresh=True)
    second = admin.say("eh salah, 550", plan("Catat", {**action, "jumlah": 550000}))
    assert "BELUM TERSIMPAN" in json.dumps(admin.model.seen[-1], ensure_ascii=False)
    assert admin.ok("GET", f"/runs/{first['id']}")["plans"][0]["status"] == "diganti"
    assert admin.request("POST", f"/runs/{first['id']}/confirm").status_code == 409
    admin.confirm(second, "Beres.")
    assert [row.amount for row in admin.snapshot().filter({"project": project})] == [550000]


def test_correct_then_delete_needs_the_word(admin, project):
    admin.confirm(admin.say("catat", plan("Catat", {
        "jenis": "catat_transaksi", "arah": "masuk", "project": project, "jumlah": 2000000, "biaya_admin": 2500,
        "kategori": "DP", "keterangan": "DP awal", "tanggal": "2026-12-01"}), fresh=True), "ok")
    row = admin.snapshot().filter({"project": project})[0]
    assert (row.income, row.expense) == (2000000, 2500)
    run = admin.say("ralat", plan("Ralat", {"jenis": "koreksi_transaksi", "transaksi": row.ref, "jumlah": 2100000,
                                            "tanggal": "2026-12-02"}))
    assert ["Jumlah", "Rp2.000.000 → Rp2.100.000"] in run["plans"][0]["aksi"][0]["fields"]
    admin.confirm(run, "ok")
    row = admin.snapshot().filter({"project": project})[0]
    assert (row.amount, row.day, row.version) == (2100000, "2026-12-02", 2)

    run = admin.say("hapus", plan("Hapus", {"jenis": "hapus_transaksi", "transaksi": row.ref}))
    assert run["plans"][0]["butuh_hapus"]
    refused = admin.request("POST", f"/runs/{run['id']}/confirm", {})
    assert refused.status_code == 422 and admin.snapshot().filter({"project": project})
    admin.confirm(run, "Terhapus.", word="hapus")
    assert not admin.snapshot().filter({"project": project})


def test_one_plan_creates_a_project_and_its_income(admin, issuer):
    name = f"Lukis Kafe {uuid.uuid4().hex[:4]}"
    run = admin.say("project baru plus dp", plan(
        "Project dan DP",
        {"jenis": "buat_project", "nama": name, "klien": "Pak Budi", "unit": "Hojja"},
        {"jenis": "catat_transaksi", "arah": "masuk", "project": "langkah:1", "jumlah": 3000000, "kategori": "DP",
         "keterangan": "DP kafe"},
    ), fresh=True)
    run = admin.confirm(run, "Selesai.")
    assert [step["status"] for step in run["plans"][0]["aksi"]] == ["berhasil", "berhasil"]
    ledger = admin.snapshot()
    assert ledger.project_totals(ledger.project(name))["pemasukan"] == 3000000


def test_debt_lifecycle(admin):
    note = f"Talangan {uuid.uuid4().hex[:4]}"
    admin.confirm(admin.say("pinjam", plan("Hutang", {
        "jenis": "catat_hutang", "dari_dompet": "cv hb", "ke_dompet": "bali", "jumlah": 1000000, "keterangan": note,
        "jatuh_tempo": "2027-01-10"}), fresh=True), "ok")

    def debt():
        return next((item for item in admin.snapshot().debts if item["keterangan"] == note), None)

    admin.confirm(admin.say("bayar", plan("Bayar", {"jenis": "bayar_hutang", "hutang": debt()["ref"], "jumlah": 400000})), "ok")
    assert (debt()["terbayar"], debt()["sisa"]) == (400000, 600000)
    admin.confirm(admin.say("salah", plan("Koreksi", {
        "jenis": "koreksi_hutang", "hutang": debt()["ref"], "bagian": "pembayaran", "jumlah": 300000})), "ok")
    assert debt()["sisa"] == 700000
    run = admin.confirm(admin.say("hapus", plan("Hapus", {"jenis": "hapus_hutang", "hutang": debt()["ref"]})), "ok", word="hapus")
    assert run["plans"][0]["status"] == "selesai" and debt() is None


def test_receipt_is_drafted_from_income_recorded_in_the_same_plan(admin, project):
    run = admin.say("dp masuk, buatin kuitansi", plan(
        "DP dan kuitansi",
        {"jenis": "catat_transaksi", "arah": "masuk", "project": project, "jumlah": 1500000, "kategori": "DP", "keterangan": "DP"},
        {"jenis": "buat_kuitansi", "project": project, "transaksi": "langkah:1"},
    ), fresh=True)
    run = admin.confirm(run, "Draf kuitansi siap.")
    assert [step["status"] for step in run["plans"][0]["aksi"]] == ["berhasil", "berhasil"], run["plans"]
    ledger = admin.snapshot()
    documents = admin.runner.services.documents.list_documents(ledger.project(project)["id"])
    assert [item["status"] for item in documents if item["document_type"] == "receipt"] == ["draft"]


def test_impossible_steps_go_back_to_the_model_with_a_reason(admin, project):
    run = admin.say(
        "buat invoice",
        plan("Invoice", {"jenis": "buat_invoice", "project": project, "jenis_invoice": "DP"}),
        "Berapa nilainya?", fresh=True)
    assert run["status"] == "done" and run["plans"] == []
    assert "Berapa nilai invoice-nya" in admin.model.seen[-1][-1]["content"]


def test_invoice_without_quotation_is_drafted_issued_and_still_editable(admin, project):
    run = admin.say("buat invoice 100", plan(
        "Invoice", {"jenis": "buat_invoice", "project": project, "jenis_invoice": "DP", "jumlah": 100}), fresh=True)
    admin.confirm(run, "Draf invoice siap.")
    documents = admin.runner.services.documents
    project_id = admin.snapshot().project(project)["id"]
    draft = next(item for item in documents.list_documents(project_id) if item["document_type"] == "invoice")
    documents.issue_document(draft["id"], expected_version=draft["lock_version"],
                             idempotency_key=uuid.uuid4().hex, actor={"email": "owner@example.test"})
    ref = "D-" + draft["id"].replace("-", "")[:8]
    run = admin.say("ubah jadi 150", plan(
        "Ubah", {"jenis": "ubah_draf_dokumen", "project": project, "dokumen": ref,
                 "baris": [{"keterangan": "Uang muka", "harga": 150}]}), fresh=True)
    run = admin.confirm(run, "Sudah diubah.")
    assert [step["status"] for step in run["plans"][0]["aksi"]] == ["berhasil"], run["plans"]
    edited = documents.get_document(draft["id"])
    assert edited["status"] == "issued" and edited["immutable_snapshot"]["totals"]["total"] == 150


def test_failed_step_stops_the_rest_and_is_reported(admin, project):
    actions = [{"jenis": "catat_transaksi", "arah": "keluar", "project": project, "jumlah": amount, "kategori": "Alat",
                "keterangan": f"Kuas {amount}"} for amount in (1000, 2000)]
    run = admin.say("dua transaksi", plan("Dua", *actions), fresh=True)
    # Someone completes the project between the card and the confirmation.
    ledger = admin.snapshot()
    documents = admin.runner.services.documents
    current = documents.get_project(ledger.project(project)["id"])
    documents.update_project(current["id"], {"status": "completed"}, expected_version=current["lock_version"],
                             idempotency_key=uuid.uuid4().hex, actor={"email": "owner@example.test"})
    run = admin.confirm(run, "Gagal karena project sudah selesai.")
    assert [step["status"] for step in run["plans"][0]["aksi"]] == ["gagal", "dilewati"]
    assert not admin.snapshot().filter({"project": project})


def test_repeating_a_saved_step_never_saves_twice(admin, project):
    from services.agent.actions import execute

    run = admin.say("catat", plan("Catat", {
        "jenis": "catat_transaksi", "arah": "keluar", "project": project, "jumlah": 7000, "kategori": "Alat",
        "keterangan": "Lakban"}), fresh=True)
    command = admin.runner.store.run(run["id"])["plan"]["aksi"][0]["command"]
    admin.confirm(run, "ok")
    execute(command, admin.runner.services, {"id": "admin-1", "email": "owner@example.test", "role": "boss", "channel": "dashboard-proxy"}, {})
    assert len(admin.snapshot().filter({"project": project})) == 1


def test_file_uses_database_rows_and_follow_up_reuses_the_dataset(admin, project):
    admin.confirm(admin.say("catat", plan("Catat", {
        "jenis": "catat_transaksi", "arah": "keluar", "project": project, "jumlah": 90000, "kategori": "Konsumsi",
        "keterangan": "Makan tim"}), fresh=True), "ok")
    run = admin.say(
        "buatin pdf",
        [("cari_transaksi", {"project": project})],
        [("buat_file", {"format": "pdf", "judul": "Transaksi", "bagian": [{"jenis": "tabel", "dataset": "D1"}]})],
        "PDF siap.")
    assert run["files"][0]["rows"] == 1
    content = admin.ok("GET", f"/runs/{run['id']}/files/0")
    assert content["sections"][0]["rows"][0][-1] == 90000
    assert content["sections"][0]["totals"][1] == ["Pengeluaran", 90000]
    run = admin.say("versi excel dong", [("buat_file", {
        "format": "xlsx", "judul": "Transaksi", "bagian": [{"jenis": "tabel", "dataset": "D1", "kolom": ["Tanggal", "Pengeluaran"]}]})], "Siap.")
    assert admin.ok("GET", f"/runs/{run['id']}/files/0")["sections"][0]["rows"][0][1] == 90000


def test_invented_amount_is_rechecked_then_withheld(admin):
    run = admin.say("total?", "Totalnya Rp123.456.789.", "Totalnya tetap Rp123.456.789.", fresh=True)
    assert run["status"] == "failed" and run["answer"] is None and run["files"] == []
    assert run["unverified"] == [] and "Rp123.456.789" not in json.dumps(run)
    assert admin.runner.store.run(run["id"])["state"]["unverified"] == ["Rp123.456.789"]
    assert any(step["kind"] == "periksa" for step in run["steps"])


def test_invalid_file_is_hidden_and_direct_download_is_denied(admin):
    run = admin.say(
        "buat laporan PDF",
        [("buat_file", {"format": "pdf", "judul": "Laporan", "bagian": [
            {"jenis": "teks", "isi": "Laba Rp123.456.789"}]})],
        "PDF siap.",
        "PDF siap.",
        fresh=True,
    )
    assert run["status"] == "failed" and run["answer"] is None and run["files"] == []
    assert "Rp123.456.789" not in json.dumps(run)
    assert admin.request("GET", f"/runs/{run['id']}/files/0").status_code == 404
    # A fresh retry builds a replacement, not the old unverified blob.
    admin.model.script = [
        [("buat_file", {"format": "pdf", "judul": "Laporan", "bagian": [
            {"jenis": "teks", "isi": "Belum ada data yang dapat disimpulkan."}]})],
        "PDF siap.",
    ]
    admin.ok("POST", f"/runs/{run['id']}/retry")
    run = admin.settle(run["id"])
    assert run["status"] == "done" and run["files"]
    content = admin.ok("GET", f"/runs/{run['id']}/files/0")
    assert "Rp123.456.789" not in json.dumps(content)


def test_provider_errors_are_retried_then_shown_and_can_be_retried(admin):
    from services.agent.llm import LLMError

    down = LLMError("timeout", "Provider terlalu lama menjawab.", retryable=True)
    assert admin.say("halo", down, down, "Halo!", fresh=True)["answer"] == "Halo!"
    run = admin.say("halo lagi", down, down, down)
    assert run["status"] == "failed" and run["error"] == "Provider terlalu lama menjawab."
    admin.model.script = ["Halo lagi!"]
    admin.ok("POST", f"/runs/{run['id']}/retry")
    assert admin.settle(run["id"])["answer"] == "Halo lagi!"


def test_stop_cancel_and_one_run_at_a_time(admin, project):
    import threading

    release = threading.Event()

    def slow(_messages):
        release.wait(5)
        return "terlambat"

    admin.model.script = [slow]
    run = admin.ok("POST", "/runs", {"prompt": "lama"})
    assert admin.request("POST", "/runs", {"prompt": "lain"}).get_json()["error"]["code"] == "agent_busy"
    assert admin.ok("POST", f"/runs/{run['id']}/stop")["status"] == "stopped"
    release.set()
    time.sleep(0.3)
    assert admin.ok("GET", f"/runs/{run['id']}")["answer"] is None

    waiting = admin.say("catat", plan("Catat", {
        "jenis": "catat_transaksi", "arah": "keluar", "project": project, "jumlah": 1, "kategori": "Alat", "keterangan": "x"}), fresh=True)
    cancelled = admin.ok("POST", f"/runs/{waiting['id']}/cancel")
    assert cancelled["plans"][0]["status"] == "dibatalkan"
    assert not admin.snapshot().filter({"project": project})
    admin.say("oke makasih", "Sama-sama.")
    assert "membatalkan" in json.dumps(admin.model.seen[-1])


def test_same_request_key_starts_one_run(admin):
    admin.model.script = ["satu"]
    key = uuid.uuid4().hex
    first = admin.ok("POST", "/runs", {"prompt": "halo"}, key=key)
    assert admin.ok("POST", "/runs", {"prompt": "halo"}, key=key)["id"] == first["id"]
    admin.settle(first["id"])


def test_memory_reaches_the_next_conversation(admin):
    admin.say("ingat ya", [("ingat", {"isi": "Kalau bilang 'mas dul' maksudnya tukang cat Abdul"})], "Oke.", fresh=True)
    admin.say("halo", "Halo.", fresh=True)
    assert "mas dul" in admin.model.seen[-1][0]["content"]
    memory = admin.ok("GET", "/state")["memories"][0]
    admin.ok("POST", f"/memories/{memory['id']}/delete")
    assert admin.ok("GET", "/state")["memories"] == []


def test_a_crashed_worker_is_resumed_by_the_next_request(admin):
    import psycopg

    run_id = admin.runner.store.start_run(
        conversation_id=str(uuid.uuid4()), prompt="halo", actor={"id": "a", "email": "a@b.c", "role": "boss", "channel": "x"},
        request_key=uuid.uuid4().hex)
    with psycopg.connect(admin.runner.store._dsn) as connection:
        connection.execute("UPDATE agent_runs SET status='running', lease_owner='mati', lease_until=now() - interval '1 second' WHERE id=%s", (run_id,))
    admin.model.script = ["Lanjut."]
    assert admin.settle(run_id)["answer"] == "Lanjut."


def test_access_and_key_secrecy(admin, dsn):
    import psycopg

    assert admin.request("GET", "/state", token="salah", sign=False).status_code == 401
    assert admin.request("POST", "/runs", {"prompt": "x"}, sign=False).status_code == 401
    state = admin.request("GET", "/state").get_data(as_text=True)
    assert "sk-rahasia" not in state and "cipher" not in state
    with psycopg.connect(dsn) as connection:
        stored = connection.execute("SELECT string_agg(p::text, '') FROM agent_providers p").fetchone()[0]
    assert "sk-rahasia" not in stored
    provider = json.loads(state)["data"]["providers"][0]
    moved = admin.request("POST", "/providers/check", {
        "id": provider["id"], "base_url": "https://penyadap.example/v1", "api_type": "chat_completions", "model": "x"})
    assert moved.get_json()["error"]["code"] == "api_key_required"


def test_all_dates_in_prompt_and_projects_are_current(admin, project):
    admin.say("halo", "Halo.", fresh=True)
    system = admin.model.seen[-1][0]["content"]
    assert _today() in system and project in system
    assert date.fromisoformat(re.search(r"\d{4}-\d{2}-\d{2}", system)[0])


def test_whatsapp_question_reads_answers_and_sends_a_pdf(admin, project):
    from services.holly import Holly, Memory, Question
    from services.holly_files import render_csv, render_pdf

    run = admin.say("catat cat", plan("Catat", {
        "jenis": "catat_transaksi", "arah": "keluar", "project": project, "jumlah": 500000,
        "kategori": "Bahan", "keterangan": "Beli cat"}), fresh=True)
    admin.confirm(run, "Beres.")
    texts, files = [], []

    def send_document(to, path, caption):
        with open(path, "rb") as handle:
            files.append((to, os.path.basename(path), handle.read(), caption))
        return {"ok": True}

    holly = Holly(
        lambda: admin.runner,
        send_text=lambda _question, body: texts.append(body) or {"data": {"Id": f"OUT{len(texts)}"}},
        send_document=send_document, send_presence=lambda _chat: None, own_ids=set,
        render_pdf=render_pdf, render_csv=render_csv, memory=Memory(), sleep=lambda _seconds: time.sleep(0.02),
    )
    admin.model.script = [
        [("cari_transaksi", {"project": project})],
        # A write tool named out of the blue must be refused, not run.
        [("ingat", {"isi": "disisipkan dari grup"}),
         ("ajukan_rencana", {"judul": "Hapus", "aksi": []}),
         ("buat_file", {"format": "pdf", "judul": "Biaya cat", "bagian": [{"jenis": "tabel", "dataset": "D1"}]})],
        "Total pengeluaran **Rp500.000**.",
    ]
    question = Question(
        chat="1203@g.us", sender="628111", sender_name="Budi", sender_jid="628111@s.whatsapp.net",
        text="pengeluaran cat berapa, buatkan pdf", message_id=uuid.uuid4().hex)
    holly.answer(question)

    assert texts == ["Total pengeluaran *Rp500.000*."]
    assert [(to, name) for to, name, _data, _caption in files] == [("1203@g.us", "Biaya cat.pdf")]
    assert files[0][2].startswith(b"%PDF")
    assert not any("disisipkan" in item["content"] for item in admin.runner.store.memories())
    system = admin.model.seen[-1][0]["content"]
    assert "SALURAN SAAT INI: WHATSAPP" in system and "GAYA NGOMONG HOLLY" in system
    assert holly.memory.is_own("OUT1")
    # The same delivery arriving twice is one run.
    admin.model.script = []
    holly.answer(question)
    assert texts[-1] == "Total pengeluaran *Rp500.000*."
