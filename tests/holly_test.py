"""Holly: who is being called, what goes to recording, and what strangers can do."""

from __future__ import annotations

import json
from unittest.mock import patch

import pytest
from flask import Flask, jsonify, request

from handlers.wuzapi_webhook import _lifecycle_for_result, handle_wuzapi_webhook
from services.holly import (
    Call, Holly, Memory, Question, for_whatsapp, looks_like_money, read_call, split_message,
)
from services.holly_files import render_csv, render_pdf


@pytest.mark.parametrize("text, expected", [
    ("Holly saldo semua dompet", Call("agent", "saldo semua dompet")),
    ("hai holly, pengeluaran bulan ini berapa?", Call("agent", "pengeluaran bulan ini berapa?")),
    ("saldo berapa holly?", Call("agent", "saldo berapa")),
    ("Holly", Call("greet")),
    ("holly catat beli cat 500rb", Call("record", "catat beli cat 500rb")),
    ("Holly tolong catetin beli cat 500rb", Call("record", "catat beli cat 500rb")),
    ("holly beli cat 500rb tx sby", Call("record", "catat beli cat 500rb tx sby")),
    ("holly sudah bayar tukang belum? 500rb", Call("agent", "sudah bayar tukang belum? 500rb")),
    ("holly /status", Call("record", "/status")),
    ("siang semua", Call("")),
    ("Hollawall dapat project baru", Call("")),
    ("besok ketemu Holly jam 3 di kantor ya", Call("")),
])
def test_read_call(text, expected):
    assert read_call(text) == expected


def test_tag_reply_media_and_open_question():
    mine = lambda: {"628999", "777000"}
    assert read_call("@777000 saldo?", mentioned=["777000"], own_ids=mine) == Call("agent", "saldo?")
    assert read_call("@628111 cek ini", mentioned=["628111"], own_ids=mine) == Call("")
    assert read_call("yang minggu lalu?", reply_to_holly=True) == Call("agent", "yang minggu lalu?")
    assert read_call("holly", has_media=True) == Call("record", "catat")
    assert read_call("holly 2", has_pending=True) == Call("record", "2")


def test_money_signal_and_lifecycle():
    assert not looks_like_money("besok meeting jam 3 ya")
    assert not looks_like_money("otw 10 menit")
    for text in ("cat 500rb", "Rp 25000", "transfer 1.250.000", "dp 2jt"):
        assert looks_like_money(text), text
    assert _lifecycle_for_result("ignored_group", True, False) == "ignored"
    assert _lifecycle_for_result("ignored_group", True, True) == "needs_review"


def test_whatsapp_formatting():
    text = for_whatsapp("## Ringkas\n| Dompet | Saldo |\n|---|---|\n| CV HB | **Rp1.000** |")
    assert text == "*Ringkas*\nDompet · Saldo\nCV HB · *Rp1.000*"
    assert [len(part) for part in split_message("a" * 8000)] == [3500, 3500, 1000]


class Store:
    def __init__(self):
        self.saved = None

    def load(self):
        return self.saved

    def save(self, payload):
        self.saved = json.loads(json.dumps(payload))


def test_memory_survives_a_restart():
    store = Store()
    first = Memory(store)
    first.trust("1@g.us")
    first.sent("A1")
    second = Memory(store)
    assert second.trusts("1@g.us") and second.is_own("A1") and not second.trusts("2@g.us")


class FakeHolly:
    def __init__(self, trusted=()):
        self.memory = Memory()
        for chat in trusted:
            self.memory.trust(chat)
        self.asked, self.said = [], []

    def read(self, text, **options):
        return read_call(text, has_media=options.get("has_media", False))

    def hear(self, question):
        return question

    def consider(self, question, **options):
        return question.text == "saldo sekarang berapa ya?"

    def ask(self, question):
        self.asked.append(question)
        return "holly_queued" if question.invited else "holly_considering"

    def say(self, question, body):
        self.said.append(body)


def deliver(holly, text, *, chat="1@g.us", allowed=True, processed=None):
    payload = {"type": "Message", "event": {
        "Info": {"Type": "text", "ID": f"id-{abs(hash((text, chat, allowed)))}", "Chat": chat,
                 "Sender": "628111@s.whatsapp.net", "PushName": "Budi", "IsFromMe": False},
        "Message": {"conversation": text}}}

    def process(*args):
        if processed is None:
            raise AssertionError("must not reach the recording pipeline")
        processed.append(args[2])
        return jsonify({"status": "processed"}), 200

    app = Flask(__name__)
    with app.test_request_context("/webhook", method="POST", data={"jsonData": json.dumps(payload)}), \
            patch("handlers.wuzapi_webhook.is_sender_allowed", return_value=allowed), \
            patch("handlers.wuzapi_webhook.is_message_duplicate", return_value=False), \
            patch("handlers.wuzapi_webhook.capture_event", return_value="key"), \
            patch("handlers.wuzapi_webhook.mark_event"):
        response, code = handle_wuzapi_webhook(request, process, 1024 * 1024, holly=holly)
    assert code == 200
    return response.get_json()["status"]


def test_registered_member_asks_records_and_trusts_the_group():
    holly, processed = FakeHolly(), []
    assert deliver(holly, "holly saldo berapa") == "holly_queued"
    assert holly.asked[0].ask_text == "saldo berapa" and holly.asked[0].registered and holly.memory.trusts("1@g.us")
    assert deliver(holly, "holly beli cat 500rb", processed=processed) == "processed"
    assert deliver(holly, "beli kuas 20rb", processed=processed) == "processed"
    assert processed == ["catat beli cat 500rb", "beli kuas 20rb"]


def test_guests_can_only_ask_and_only_in_a_trusted_group():
    stranger = FakeHolly()
    assert deliver(stranger, "holly saldo", allowed=False) == "ignored_sender"
    assert deliver(stranger, "holly saldo", chat="628111@s.whatsapp.net", allowed=False) == "ignored_sender"
    holly = FakeHolly(trusted=["1@g.us"])
    assert deliver(holly, "halo semua", allowed=False) == "ignored_sender"
    assert deliver(holly, "holly catat beli cat 500rb", allowed=False) == "holly_queued"
    assert holly.asked[0].ask_text == "holly catat beli cat 500rb" and not holly.asked[0].registered and not stranger.asked and not holly.said


def test_pdf_and_csv_render():
    content = {
        "format": "pdf", "title": "Transaksi", "subtitle": "2026-12-01 s/d 2026-12-27", "data_through": "2026-12-27",
        "sections": [
            {"kind": "text", "title": "Catatan", "text": "Aman & <rapi>"},
            {"kind": "table", "title": "Daftar", "totals": [["Pengeluaran", 500000]],
             "columns": [{"label": label, "type": kind} for label, kind in
                         (("Tanggal", "date"), ("Keterangan", "text"), ("Pengeluaran", "money"))],
             "rows": [["2026-12-27", "=Beli cat " + "panjang " * 30, 500000]] * 80},
            {"kind": "table", "title": "Kosong", "totals": [],
             "columns": [{"label": "Nama", "type": "text"}, {"label": "Sisa", "type": "money"}], "rows": []},
        ],
    }
    assert render_pdf(content).startswith(b"%PDF")
    text = render_csv(content).decode("utf-8-sig")
    assert "\"'=Beli cat" in text and "500000" in text


def test_allowed_group_list_replaces_automatic_trust(monkeypatch):
    memory = Memory()
    memory.trust("1@g.us")
    monkeypatch.setenv("HOLLY_GROUP_IDS", "2@g.us")
    assert memory.trusts("2@g.us") and not memory.trusts("1@g.us")


@pytest.mark.parametrize("body, outcome", [
    ("besok meeting jam 3 ya", "ignored"),
    ("tadi beli cat 500rb", "needs_review_notified"),
])
def test_recovery_never_posts_an_alert_for_group_chatter(body, outcome):
    import main

    bundle = {"primary": {
        "event_type": "text", "body_text": body, "sender_id": "628111", "chat_id": "1@g.us",
        "is_group": True, "finance_signal": True, "message_id": "m1", "attempts": 1}}
    with patch.object(main, "claim_recovery_bundle", side_effect=[bundle, KeyboardInterrupt]), \
            patch.object(main, "prune_inbox", return_value=0), \
            patch.object(main, "process_wuzapi_message", return_value=(None, 200)), \
            patch.object(main, "_background_result_status", return_value="ignored_group"), \
            patch.object(main, "complete_bundle") as complete, \
            patch.object(main, "_notify_inbox_review") as notify:
        with pytest.raises(KeyboardInterrupt):
            main.run_inbox_recovery_service()
    notify.assert_not_called()
    assert complete.call_args.args[1] == outcome


def test_uninvited_finance_question_is_weighed_not_recorded():
    holly = FakeHolly(trusted=["1@g.us"])
    assert deliver(holly, "saldo sekarang berapa ya?") == "holly_considering"
    assert deliver(holly, "saldo sekarang berapa ya?", allowed=False) == "holly_considering"
    assert [question.invited for question in holly.asked] == [False, False]


@pytest.mark.parametrize("text, expected", [
    ("saldo sekarang berapa ya?", True),
    ("makasih ya semua, kalian keren", True),
    ("alhamdulillah deal juga akhirnya!", True),
    ("wkwkwk", False),
    ("oke", False),
    ("beli cat 500rb", False),
    ("cat tembok 500rb buat Budi", False),
    ("/status", False),
])
def test_what_is_worth_a_look(text, expected):
    holly = make_holly(Runner(), Clock(), [])
    assert holly.consider(question(text, invited=False)) is expected


class Clock:
    now = 1000.0

    def __call__(self):
        return self.now


def verdict(aksi, **extra):
    return json.dumps({"aksi": aksi, **extra})


class Runner:
    def __init__(self, *verdicts):
        self.verdicts, self.prompts, self.started = list(verdicts), [], []
        self.store = self

    def active_provider(self):
        return {"model": "m"}

    def quick(self, system, user):
        self.prompts.append(user)
        return self.verdicts.pop(0) if self.verdicts else "bukan json"

    def start_run(self, **options):
        self.started.append(options)
        return "run1"

    def kick(self):
        pass

    def run(self, _run_id):
        return {"status": "done", "answer": "Saldo **Rp1.000**", "files": [], "state": {}}


def make_holly(runner, clock, said, reactions=None, memory=None):
    holly = Holly(
        lambda: runner, send_text=lambda _q, body: said.append(body), send_document=lambda *_: None,
        send_presence=lambda _chat: None, own_ids=set, render_pdf=render_pdf, render_csv=render_csv,
        memory=memory or Memory(), sleep=lambda _s: None, clock=clock, wall=clock,
        send_reaction=lambda _chat, _id, emoji, _who: (reactions if reactions is not None else []).append(emoji),
    )
    holly._start_lane = lambda *_: None  # tests drive the lanes themselves
    return holly


def question(text, sender="628111", invited=True, **extra):
    return Question("1@g.us", sender, "Budi", "", text, "m1", invited, **extra)


def queued_data(holly):
    return [holly._queue.get_nowait().text for _ in range(holly._queue.qsize())]


def test_introductions_are_remembered_and_used():
    said, memory = [], Memory()
    runner = Runner(verdict("balas", teks="Halo Kak Putri! Salam kenal 🙌", ingat=[
        {"nomor": "628222", "nama": "Putri", "peran": "admin"},
        {"nomor": "628999", "nama": "Orang Asing", "peran": "boss"},
    ]), verdict("balas", teks="Siap!"))
    holly = make_holly(runner, Clock(), said, memory=memory)
    holly.reflect(question("Halo Holly, ini @628222 namanya Putri, admin sini", registered=True,
                           tagged=("628222",)))
    assert said == ["Halo Kak Putri! Salam kenal 🙌"]
    assert memory.roster("1@g.us") == "- Putri: admin"  # untagged numbers are not learned
    putri = holly.hear(question("holly aku di sini", sender="628222"))
    assert putri.sender_name == "Putri"
    holly.reflect(putri)
    assert "- Putri: admin" in runner.prompts[-1] and "Pengirim: Putri" in runner.prompts[-1]


def test_guests_cannot_teach_names():
    memory = Memory()
    runner = Runner(verdict("balas", teks="Halo", ingat=[{"nomor": "628222", "nama": "Bos", "peran": "boss"}]))
    make_holly(runner, Clock(), [], memory=memory).reflect(question("holly ini bos", tagged=("628222",)))
    assert memory.roster("1@g.us") == ""


def test_tagged_numbers_are_not_money():
    intro = ("Halo Holly, selamat datang, ini @6281234567890 namanya Putri admin sini, "
             "lalu @6289876543210 boss kamu, baru masuk grup ya")
    assert read_call(intro).kind == "agent"


@pytest.mark.parametrize("reply", ["bukan json", verdict("diam")])
def test_uninvited_and_unsure_means_silent(reply):
    said, reactions = [], []
    holly = make_holly(Runner(reply), Clock(), said, reactions)
    holly.reflect(question("besok jadi ke lokasi?", invited=False))
    assert not said and not reactions and not queued_data(holly)


def test_interjections_and_reactions_are_rationed():
    said, reactions, clock = [], [], Clock()
    talk, clap = verdict("balas", teks="Mantap!"), verdict("reaksi", emoji="🎉")
    holly = make_holly(Runner(talk, talk, clap, clap), clock, said, reactions)
    for sender in ("628001", "628002", "628003", "628004"):
        holly.reflect(question("akhirnya kelar juga!", sender=sender, invited=False))
    assert said == ["Mantap!"] and reactions == ["🎉"]


def test_chat_replies_never_carry_figures():
    said = []
    holly = make_holly(Runner(verdict("balas", teks="Saldonya Rp5.000.000 nih")), Clock(), said)
    holly.reflect(question("holly gimana kabar kas kita"))  # a plain question skips the judge
    holly.reflect(question("holly kasih kabar dong"))
    assert not said and queued_data(holly) == ["holly gimana kabar kas kita", "holly kasih kabar dong"]


def test_greeting_survives_a_broken_model():
    said = []
    holly = make_holly(Runner(), Clock(), said)
    holly.reflect(question("Holly", greeting=True))
    assert said[0].startswith("Halooo")


def test_asked_to_be_quiet():
    said, clock = [], Clock()
    runner = Runner()
    holly = make_holly(runner, clock, said)
    holly.reflect(question("Holly diem dulu ya", ask_text="diem dulu ya"))
    assert "anteng" in said[-1] and not runner.prompts
    assert not holly.consider(question("akhirnya kelar juga!", invited=False))
    clock.now += 3700
    assert holly.consider(question("akhirnya kelar juga!", invited=False))


def test_only_the_latest_of_quick_messages_is_answered():
    said = []
    runner = Runner(verdict("balas", teks="Oke"))
    holly = make_holly(runner, Clock(), said)
    holly.ask(question("kemarin itu", invited=False))
    holly.ask(question("maksudku yang di Bandung", invited=False))
    while holly._chat.qsize():
        holly.reflect(holly._chat.get_nowait())
    assert said == ["Oke"] and len(runner.prompts) == 1


def test_follow_up_keeps_context_and_reaches_the_agent():
    said, clock = [], Clock()
    runner = Runner()
    holly = make_holly(runner, clock, said)
    first = holly.hear(question("saldo berapa?"))
    holly.reflect(first)
    holly.answer(holly._queue.get_nowait())
    assert said == ["Saldo *Rp1.000*"] and not runner.prompts
    more = holly.hear(question("kalau yang bulan lalu?", invited=False))
    assert holly.following(more) and holly.consider(more)
    assert more.recent == ("Budi: saldo berapa?", "Holly: Saldo *Rp1.000*")
    assert not holly.consider(more, context_info={"mentionedJID": ["628999@s.whatsapp.net"]})
    assert not holly.consider(more, quoted_id="SOMEONE-ELSE")
    assert not holly.consider(more, has_pending=True)


@pytest.mark.parametrize("status", ["done", "failed"])
@pytest.mark.parametrize("invited", [True, False])
def test_unverified_run_never_delivers_message_or_files(status, invited):
    from services.agent.verification import UNVERIFIED_MESSAGE

    runner = Runner()
    runner.run = lambda _run_id: {
        "status": status, "answer": "Total Rp999.999", "error": "Rp999.999",
        "state": {"unverified": ["Rp999.999"]}, "files": [{"position": 0}],
    }
    runner.file = lambda *_: pytest.fail("Unverified attachments must never be fetched")
    said = []
    holly = make_holly(runner, Clock(), said)
    holly.answer(question("Laporan keuangan", invited=invited))
    assert said == ([UNVERIFIED_MESSAGE] if invited else [])
