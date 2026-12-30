"""Holly: the finance assistant people call from WhatsApp.

A message reaches Holly when it uses the name, tags the bot number, or replies to
something Holly sent. Transaction reports keep going through the recording
pipeline; everything else is answered by the dashboard Agent, read-only.
"""

from __future__ import annotations

import os
import queue
import re
import tempfile
import threading
import time
import uuid
from collections import deque
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Any

from dashboard_api.write_contracts import DASHBOARD_TIMEZONE
from security import secure_log
from services import holly_brain
from services.agent.store import ACTIVE, AgentBusy
from services.agent.verification import UNVERIFIED_MESSAGE, verification_blocked
from services.state_store import PostgresStateStore
from utils.amounts import has_amount_pattern
from utils.parsers import should_respond_in_group

MAX_QUEUE = 8
BUSY_SECONDS = 120
ANSWER_SECONDS = 240
POLL_SECONDS = 1.5
MESSAGE_LIMIT = 3500
REMEMBERED_MESSAGES = 200
FOLLOWUP_SECONDS = 180  # after an answer, that person can continue without the name
INTERJECT_COOLDOWN = 600  # at most one uninvited answer per group in this time
REACT_COOLDOWN = 300  # and one uninvited emoji in this time
MUTE_SECONDS = 3600
MAX_CHAT_QUEUE = 20
MAX_PEOPLE = 50
CONTEXT_LINES = 20
CONTEXT_SECONDS = 1800

_GREETING = r"(?:(?:hai|hi|halo|hallo|hello|hey|hei|oi|woi|pagi|siang|sore|malam|tolong|min|kak|mbak|mas)[\s,!]+){0,2}"
_LEADING = re.compile(rf"^\s*{_GREETING}@?holly\b[\s,:;!.\-]*", re.I)
_TRAILING = re.compile(r"[\s,]+@?holly\s*[?!.]*\s*$", re.I)
_QUESTION = re.compile(
    r"\?|\b(berapa|apa|apakah|gimana|bagaimana|kapan|siapa|mana|kenapa|mengapa|cek|lihat|tampilkan|rekap|"
    r"ringkas|ringkasan|laporan|daftar|buatkan|buatin|analisa|analisis|bandingkan|cari|pdf|excel)\b", re.I)
_REPORT = re.compile(
    r"\b(beli|bayar|dibayar|dp|transfer|tf|gaji|upah|fee|terima|masuk|keluar|biaya|lunas|pelunasan|termin|"
    r"pinjam|minjam|utang|hutang|isi|topup|ongkir|kasbon)\b", re.I)
_RECORD_COMMAND = re.compile(r"^(?:(?:tolong|coba|bisa)\s+)?(?:\+?catat(?:kan|in)?|catetin|masukin|input|simpan)\b[\s:]*", re.I)
_SHORT_ANSWER = re.compile(r"^\s*(\d{1,2}|ya|iya|y|ok|oke|batal|cancel|tidak|gak|no)\s*$", re.I)
_DATA = re.compile(
    r"\b(saldo|dompet|kas|pengeluaran|pemasukan|utang|hutang|piutang|tagihan|invoice|penawaran|kwitansi|"
    r"cashflow|untung|rugi|laba|biaya|anggaran|transaksi|keuangan|rekap|laporan|project|proyek|projek|"
    r"termin|pelunasan|omzet|pdf|excel)\b", re.I)
_MONEY = re.compile(
    r"\brp\.?\s*\d|\d[\d.,]*\s*(?:rb|ribu|jt|juta|k)\b|\b\d{1,3}(?:[.,]\d{3})+\b|\b\d{5,}\b", re.I)

_MUTE = re.compile(r"^\W*(?:(?:tolong|please)\s+)?(?:diem|diam|mute|sst+|jangan\s+(?:nimbrung|berisik|ikut))\b", re.I)
_UNMUTE = re.compile(r"\b(?:boleh\s+(?:ngomong|nimbrung|bersuara)|unmute|nimbrung\s+lagi|ngomong\s+lagi)\b", re.I)
_FILLER = re.compile(r"^(?:(?:wk|ha|he|hi)+[wkhaei]*|ok|oke|okey|sip|siap|iya|ya|y|gas|mantap|noted)[\s.!]*$", re.I)


def without_tags(text: str) -> str:
    """A tagged phone number is a person, not an amount of money."""
    return re.sub(r"@\d{5,}", " ", text or "")


def for_the_books(text: str) -> bool:
    """Whether the recording flow would pick this up; Holly leaves those alone."""
    if _QUESTION.search(text) and _DATA.search(text):
        return False  # a money question, which she can answer
    plain = without_tags(text)
    return has_amount_pattern(plain) or should_respond_in_group(plain, True)[0]


GREETING_REPLY = (
    "Halooo, Holly hadir! 🙌 Mau kepo soal duit kantor? Tanya aja santai, misalnya:\n"
    "• Holly saldo semua dompet\n"
    "• Holly pengeluaran bulan ini paling besar apa?\n"
    "• Holly buatkan PDF transaksi minggu ini\n"
    "Habis belanja? Lapor ya: Holly catat beli cat 500rb project ..."
)


def looks_like_money(text: str) -> bool:
    """A figure that reads as an amount, not a clock time or a headcount."""
    return bool(_MONEY.search(text or ""))


def jid_user(jid: str) -> str:
    return str(jid or "").split("@")[0].split(":")[0]


def mentioned_users(context_info: Mapping[str, Any] | None) -> list[str]:
    info = context_info or {}
    jids = info.get("mentionedJID") or info.get("mentionedJid") or info.get("MentionedJID") or []
    return [jid_user(jid) for jid in jids if jid]


@dataclass(frozen=True)
class Call:
    """What Holly makes of a message: 'agent', 'record', 'greet' or not for her."""

    kind: str
    text: str = ""


NOT_CALLED = Call("")


class Memory:
    """Trusted groups and Holly's own message ids, kept across restarts."""

    def __init__(self, store: Any = None) -> None:
        self._store = store
        self._lock = threading.Lock()
        self._loaded = False
        self.groups: list[str] = []
        self.messages: list[str] = []
        self.people: dict[str, dict[str, dict[str, str]]] = {}
        self.muted: dict[str, float] = {}

    @classmethod
    def from_environment(cls) -> "Memory":
        dsn = str(os.getenv("STATE_DATABASE_URL") or os.getenv("DATABASE_URL") or "").strip()
        return cls(PostgresStateStore(dsn, "holly") if dsn else None)

    def _load(self) -> None:
        if self._loaded:
            return
        if self._store is not None:
            try:
                saved = self._store.load() or {}
            except Exception as exc:
                secure_log("WARNING", f"Holly memory unavailable: {type(exc).__name__}")
                return
            self.groups = list(dict.fromkeys([*saved.get("groups", []), *self.groups]))
            self.messages = [*saved.get("messages", []), *self.messages][-REMEMBERED_MESSAGES:]
            self.people = {**saved.get("people", {}), **self.people}
            self.muted = {**saved.get("muted", {}), **self.muted}
        self._loaded = True

    def _save(self) -> None:
        if self._store is None or not self._loaded:
            return
        try:
            self._store.save({"groups": self.groups, "messages": self.messages,
                              "people": self.people, "muted": self.muted})
        except Exception as exc:
            secure_log("WARNING", f"Holly memory not saved: {type(exc).__name__}")

    def trusts(self, chat_jid: str) -> bool:
        """Whether people outside the allowlist may ask Holly in this group.

        HOLLY_GROUP_IDS, when set, is the complete list. Without it a group is
        trusted once a registered number has called Holly there.
        """
        configured = [item for item in re.split(r"[,\s]+", os.getenv("HOLLY_GROUP_IDS", "")) if item]
        if configured:
            return chat_jid in configured
        with self._lock:
            self._load()
            return chat_jid in self.groups

    def trust(self, chat_jid: str) -> None:
        with self._lock:
            self._load()
            if chat_jid not in self.groups:
                self.groups.append(chat_jid)
                self._save()

    def sent(self, message_id: str) -> None:
        if not message_id:
            return
        with self._lock:
            self._load()
            self.messages = [*self.messages, str(message_id)][-REMEMBERED_MESSAGES:]
            self._save()

    def person(self, chat: str, ids: Iterable[str]) -> dict[str, str]:
        with self._lock:
            self._load()
            known = self.people.get(chat, {})
            return next((dict(known[key]) for key in ids if key in known), {})

    def remember_person(self, chat: str, ids: Iterable[str], name: str, role: str) -> None:
        with self._lock:
            self._load()
            known = self.people.setdefault(chat, {})
            for key in ids:
                if not key or (key not in known and len(known) >= MAX_PEOPLE):
                    continue
                before = known.get(key, {})
                known[key] = {"name": name or before.get("name", ""), "role": role or before.get("role", "")}
            self._save()

    def roster(self, chat: str) -> str:
        with self._lock:
            self._load()
            entries = self.people.get(chat, {}).values()
            lines = (f"- {item['name'] or '?'}" + (f": {item['role']}" if item["role"] else "") for item in entries)
            return "\n".join(dict.fromkeys(lines))

    def mute(self, chat: str, until: float) -> None:
        with self._lock:
            self._load()
            self.muted[chat] = until
            self._save()

    def is_muted(self, chat: str, now: float) -> bool:
        with self._lock:
            self._load()
            return now < self.muted.get(chat, 0)

    def is_own(self, message_id: str) -> bool:
        if not message_id:
            return False
        with self._lock:
            self._load()
            return str(message_id) in self.messages


def read_call(
    text: str,
    *,
    mentioned: Iterable[str] = (),
    own_ids: Callable[[], set[str]] = set,
    reply_to_holly: bool = False,
    has_media: bool = False,
    has_pending: bool = False,
) -> Call:
    """Decide whether the message is for Holly and where it should go."""
    original = (text or "").strip()
    rest, called = original, reply_to_holly

    mentioned = set(mentioned)
    if mentioned:
        mine = mentioned & own_ids()
        if mine:
            called = True
            for user in mine:
                rest = rest.replace(f"@{user}", " ").strip()

    leading = _LEADING.match(rest)
    if leading:
        called, rest = True, rest[leading.end():].strip()
    elif _TRAILING.search(rest):
        called = True
    if not called:
        return NOT_CALLED

    # An open question from the recording flow gets its short answer first.
    if has_pending and _SHORT_ANSWER.match(rest):
        return Call("record", rest)
    command = _RECORD_COMMAND.match(rest)
    if command:
        return Call("record", f"catat {rest[command.end():].strip()}".strip())
    if rest.startswith(("/", "+catat")):
        return Call("record", rest)
    if has_media:
        return Call("record", f"catat {rest}".strip())
    if not rest:
        return Call("greet")
    if has_amount_pattern(without_tags(rest)) and _REPORT.search(rest) and not _QUESTION.search(rest):
        return Call("record", f"catat {rest}")
    return Call("agent", _TRAILING.sub("", rest).strip() or rest)


def for_whatsapp(answer: str) -> str:
    """Dashboard Markdown to what WhatsApp renders."""
    text = re.sub(r"\s*\((?:[TPHD]|D)-?[0-9a-f]{8}\)", "", answer or "")
    lines = []
    for line in text.splitlines():
        stripped = line.strip()
        if re.fullmatch(r"\|?[\s:|\-]+\|[\s:|\-]*", stripped):
            continue
        if stripped.startswith("|") and stripped.endswith("|"):
            line = " · ".join(cell.strip() for cell in stripped.strip("|").split("|"))
        line = re.sub(r"^\s*#{1,6}\s*(.+)$", r"*\1*", line)
        line = re.sub(r"\*\*(.+?)\*\*", r"*\1*", line)
        lines.append(line)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def split_message(text: str, limit: int = MESSAGE_LIMIT) -> list[str]:
    parts = []
    while len(text) > limit:
        cut = text.rfind("\n", 0, limit)
        cut = cut if cut > limit // 2 else limit
        parts.append(text[:cut].rstrip())
        text = text[cut:].lstrip()
    return [*parts, text] if text else parts


@dataclass(frozen=True)
class Question:
    chat: str
    sender: str
    sender_name: str
    sender_jid: str
    text: str
    message_id: str
    invited: bool = True
    recent: tuple[str, ...] = ()
    registered: bool = False
    tagged: tuple[str, ...] = ()
    sender_ids: tuple[str, ...] = ()
    reply_jid: str = ""  # the sender exactly as WhatsApp named them, for reactions
    order: int = 0
    ask_text: str = ""  # the request without her name, for the Agent
    greeting: bool = False  # only her name and a hello


def conversation_id(chat: str, day: str) -> str:
    """One Agent conversation per chat per day, so history stays short."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"holly:{chat}:{day}"))


class Holly:
    def __init__(
        self,
        get_runner: Callable[[], Any],
        *,
        send_text: Callable[..., Any],
        send_document: Callable[..., Any],
        send_presence: Callable[[str], Any],
        own_ids: Callable[[], set[str]],
        render_pdf: Callable[[Mapping[str, Any]], bytes],
        render_csv: Callable[[Mapping[str, Any]], bytes],
        memory: Memory,
        send_reaction: Callable[[str, str, str, str], Any] = lambda *_args: None,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
        wall: Callable[[], float] = time.time,
    ) -> None:
        self._get_runner = get_runner
        self._send_text = send_text
        self._send_document = send_document
        self._send_presence = send_presence
        self.own_ids = own_ids
        self._render_pdf = render_pdf
        self._render_csv = render_csv
        self.memory = memory
        self._sleep = sleep
        self._send_reaction = send_reaction
        self._queue: queue.Queue[Question] = queue.Queue(MAX_QUEUE)
        # Chat has its own lane, so a long report never holds up "halo".
        self._chat: queue.Queue[Question] = queue.Queue(MAX_CHAT_QUEUE)
        self._lock = threading.Lock()
        self._threads: dict[str, threading.Thread | None] = {}
        self._wall = wall
        self._order = 0
        self._latest: dict[tuple[str, str], int] = {}
        self._reacted: dict[str, float] = {}
        self._clock = clock
        self._talk: dict[str, deque] = {}  # recent chat lines, in memory only
        self._following: dict[tuple[str, str], float] = {}
        self._interjected: dict[str, float] = {}

    # ---- incoming ------------------------------------------------------
    def read(self, text: str, *, context_info=None, quoted_id: str = "", has_media=False, has_pending=False) -> Call:
        return read_call(
            text, mentioned=mentioned_users(context_info), own_ids=self.own_ids,
            reply_to_holly=self.memory.is_own(quoted_id), has_media=has_media, has_pending=has_pending,
        )

    def observe(self, chat: str, speaker: str, text: str) -> None:
        name = " ".join(re.sub(r"[\[\]\n:]", " ", speaker or "").split())[:30] or "Anggota"
        line = " ".join((text or "").split())[:160]
        if line:
            with self._lock:
                self._talk.setdefault(chat, deque(maxlen=CONTEXT_LINES)).append((self._clock(), f"{name}: {line}"))

    def hear(self, question: Question) -> Question:
        """Attach what was said just before, then remember this message."""
        known = self.memory.person(question.chat, question.sender_ids or (question.sender,))
        name = known.get("name") or question.sender_name
        with self._lock:
            since = self._clock() - CONTEXT_SECONDS
            recent = tuple(line for at, line in self._talk.get(question.chat, ()) if at >= since)
        self.observe(question.chat, name, question.text)
        return replace(question, recent=recent, sender_name=name)

    def following(self, question: Question) -> bool:
        return self._clock() < self._following.get((question.chat, question.sender), float("-inf"))

    def consider(self, question: Question, *, context_info=None, quoted_id: str = "", has_pending=False) -> bool:
        """Whether an unaddressed message deserves a look. The model still decides."""
        if has_pending or mentioned_users(context_info) or "@g.us" not in question.chat:
            return False
        if quoted_id and not self.memory.is_own(quoted_id):
            return False  # a reply to someone else is their conversation
        text = question.text.strip()
        if len(text) < 4 or len(text) > 500 or _FILLER.match(text) or for_the_books(text):
            return False
        if self.memory.is_muted(question.chat, self._wall()):
            return False
        return self.following(question) or self._may_speak(question.chat) or self._may_react(question.chat)

    def _may_speak(self, chat: str) -> bool:
        return self._clock() - self._interjected.get(chat, float("-inf")) >= INTERJECT_COOLDOWN

    def _may_react(self, chat: str) -> bool:
        return self._clock() - self._reacted.get(chat, float("-inf")) >= REACT_COOLDOWN

    def ask(self, question: Question) -> str:
        """Queue a message and return at once; the webhook must not wait."""
        with self._lock:
            self._order += 1
            question = replace(question, order=self._order)
            self._latest[(question.chat, question.sender)] = self._order
        try:
            self._chat.put_nowait(question)
        except queue.Full:
            if question.invited:
                self.say(question, "Waduh, antreanku lagi penuh 😵 Colek lagi bentar ya.")
            return "holly_busy"
        self._start_lane("chat", self._chat, self.reflect)
        return "holly_queued" if question.invited else "holly_considering"

    def _start_lane(self, name: str, lane: queue.Queue, handle: Callable[[Question], None]) -> None:
        with self._lock:
            thread = self._threads.get(name)
            if thread is None or not thread.is_alive():
                thread = threading.Thread(target=self._work, args=(name, lane, handle), name=f"holly-{name}",
                                          daemon=True)
                self._threads[name] = thread
                thread.start()

    def say(self, question: Question, body: str) -> None:
        for part in split_message(body):
            self._remember(self._send_text(question, part))
            self.observe(question.chat, "Holly", part)

    def _remember(self, sent: Any) -> None:
        data = sent.get("data") if isinstance(sent, Mapping) else None
        if isinstance(data, Mapping):
            self.memory.sent(data.get("Id") or "")

    # ---- answering -----------------------------------------------------
    def _work(self, name: str, lane: queue.Queue, handle: Callable[[Question], None]) -> None:
        while True:
            try:
                question = lane.get(timeout=30)
            except queue.Empty:
                with self._lock:
                    if lane.empty():
                        self._threads[name] = None
                        return
                continue
            try:
                handle(question)
            except Exception as exc:
                secure_log("ERROR", f"Holly failed: {type(exc).__name__}: {exc}")
                if question.invited:
                    self.say(question, "Aduh, maaf, server-ku lagi ngambek 🙏 Coba tanya sekali lagi ya.")

    # ---- judging -------------------------------------------------------
    def reflect(self, question: Question) -> None:
        """Choose what this message calls for, then do only that."""
        now = self._wall()
        command = question.ask_text or question.text
        if question.invited and _UNMUTE.search(command):
            self.memory.mute(question.chat, 0)
            self._chat_reply(question, "Siap, aku balik nimbrung. Kangen ya? 😄")
            return
        if question.invited and _MUTE.match(command):
            self.memory.mute(question.chat, now + MUTE_SECONDS)
            for key in [key for key in self._following if key[0] == question.chat]:
                del self._following[key]
            self._chat_reply(question, "Oke, aku anteng sejam 🤐 Kalau butuh, panggil namaku aja.")
            return
        following = self.following(question)
        if not question.invited and self._superseded(question):
            return
        # A plain money question to her needs no second opinion.
        if question.invited and not question.tagged and _QUESTION.search(question.text) and _DATA.search(question.text):
            self._queue_data(question)
            return
        decision = self._decide(question, following)
        if decision is None:
            if question.greeting:
                self._chat_reply(question, GREETING_REPLY)
            elif question.invited:
                self._queue_data(question)  # the Agent can still answer
            return
        self._learn(question, decision.people)
        action = decision.action
        if action == "balas" and looks_like_money(decision.text):
            action = "data" if question.invited else "diam"  # figures come from the books only
        if question.invited and (action == "diam" or (action == "balas" and not decision.text)):
            action = "reaksi"
        if not question.invited and self._superseded(question):
            return  # they are still typing; the newer message gets judged instead
        if action == "reaksi":
            if not question.invited:
                if not self._may_react(question.chat):
                    return
                self._reacted[question.chat] = self._clock()
            self._send_reaction(question.chat, question.message_id, decision.emoji, question.reply_jid)
            return
        if action == "diam":
            return
        if not question.invited and not following:
            if not self._may_speak(question.chat):
                return
            self._interjected[question.chat] = self._clock()
        if action == "data":
            self._queue_data(question)
        else:
            self._chat_reply(question, decision.text)

    def _superseded(self, question: Question) -> bool:
        return self._latest.get((question.chat, question.sender), 0) > question.order

    def _decide(self, question: Question, following: bool) -> Any:
        runner = self._get_runner()
        if runner is None:
            return None
        try:
            return holly_brain.parse(runner.quick(holly_brain.PROMPT, holly_brain.describe(
                invited=question.invited, following=following, speaker=question.sender_name,
                speaker_number=(question.sender_ids or (question.sender,))[0], registered=question.registered,
                message=question.text, recent=question.recent, people=self.memory.roster(question.chat),
                tagged=question.tagged,
            )))
        except Exception as exc:
            secure_log("WARNING", f"Holly could not judge a message: {type(exc).__name__}")
            return None

    def _learn(self, question: Question, people: Iterable[Mapping[str, str]]) -> None:
        """Only registered people introduce others, and only those tagged or themselves."""
        if not question.registered:
            return
        own = question.sender_ids or (question.sender,)
        for person in people:
            number = person["number"]
            if number in own:
                self.memory.remember_person(question.chat, own, person["name"], person["role"])
            elif number in question.tagged:
                self.memory.remember_person(question.chat, (number,), person["name"], person["role"])

    def _chat_reply(self, question: Question, body: str) -> None:
        # Small talk goes without an @mention, the way a person would write it.
        self.say(replace(question, sender_jid=""), for_whatsapp(body))
        self._following[(question.chat, question.sender)] = self._clock() + FOLLOWUP_SECONDS

    def _queue_data(self, question: Question) -> None:
        try:
            self._queue.put_nowait(question)
        except queue.Full:
            if question.invited:
                self.say(question, "Waduh, antreanku lagi penuh 😵 Colek lagi bentar ya.")
            return
        self._start_lane("data", self._queue, self.answer)

    def answer(self, question: Question) -> None:
        runner = self._get_runner()
        provider = runner.store.active_provider() if runner is not None else None
        # Uninvited, she either has a useful answer or says nothing at all.
        explain = self.say if question.invited else (lambda _question, _body: None)
        if runner is None:
            explain(question, "Aku belum nyambung ke Agent di server nih, jadi belum bisa jawab 🙏")
            return
        if provider is None or not provider.get("model"):
            explain(question, "Otakku belum dipasang nih 😅 Pilih model dulu di dashboard > Agent > Pengaturan model.")
            return
        store = runner.store
        run_id = self._start(runner, question)
        if run_id is None:
            explain(question, "Aku masih ngerjain punya yang lain nih. Colek lagi bentar ya 🙏")
            return
        run = self._wait(runner, run_id, question)
        if run is None:
            explain(question, "Yang ini mikirnya kelamaan 😅 Cek hasilnya di dashboard menu Agent ya.")
            return
        # Also protect old completed runs written before the fail-closed guard.
        if verification_blocked(run):
            explain(question, UNVERIFIED_MESSAGE)
            return
        if run["status"] != "done":
            explain(question, run.get("error") or "Hmm, yang ini belum ketemu jawabannya. Coba tanya lagi ya.")
            return
        text = for_whatsapp(run.get("answer") or "")
        if text:
            self.say(question, text)
            self._following[(question.chat, question.sender)] = self._clock() + FOLLOWUP_SECONDS
        for file in run.get("files") or []:
            self._deliver(store.file(run_id, file["position"]), question)

    def _start(self, runner: Any, question: Question) -> str | None:
        name = " ".join(re.sub(r"[\[\]\n]", " ", question.sender_name or "").split())[:30] or "Anggota"
        day = f"{datetime.now(DASHBOARD_TIMEZONE):%Y-%m-%d}"
        waited = 0.0
        while True:
            try:
                run_id = runner.store.start_run(
                    conversation_id=conversation_id(question.chat, day),
                    prompt=f"[WhatsApp · {name}] {question.ask_text or question.text}"[:4000],
                    actor={"id": question.sender, "role": "viewer", "channel": "whatsapp", "name": name,
                           "recent": list(question.recent), "people": self.memory.roster(question.chat)},
                    request_key=f"wa:{question.chat}:{question.message_id or uuid.uuid4().hex}",
                )
                runner.kick()
                return run_id
            except AgentBusy:
                if waited >= BUSY_SECONDS:
                    return None
                if not waited and question.invited:
                    self.say(question, "Sabar yaa, aku beresin yang tadi dulu ⏳")
                runner.kick()  # resumes a run left behind by a restart
                self._sleep(3)
                waited += 3

    def _wait(self, runner: Any, run_id: str, question: Question) -> dict[str, Any] | None:
        waited, step = 0.0, 0
        while waited < ANSWER_SECONDS:
            run = runner.store.run(run_id)
            if run["status"] not in ACTIVE:
                return run
            if step % 8 == 0:
                self._send_presence(question.chat)
            if step and step % 20 == 0:
                runner.kick()
            self._sleep(POLL_SECONDS)
            waited += POLL_SECONDS
            step += 1
        return None

    def _deliver(self, content: Mapping[str, Any], question: Question) -> None:
        pdf = content.get("format") == "pdf"
        title = re.sub(r"[^\w .-]+", " ", str(content.get("title") or "Laporan"), flags=re.UNICODE)
        name = f"{' '.join(title.split())[:80] or 'Laporan'}.{'pdf' if pdf else 'csv'}"
        data = self._render_pdf(content) if pdf else self._render_csv(content)
        caption = None
        if content.get("format") == "xlsx":
            caption = "Ini versi CSV (bisa dibuka di Excel). File .xlsx asli ada di dashboard menu Agent."
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, name)
            with open(path, "wb") as target:
                target.write(data)
            sent = self._send_document(question.chat if "@g.us" in question.chat else question.sender, path, caption)
        if not sent:
            self.say(question, f"File {name} gagal terkirim. Bisa diunduh di dashboard menu Agent.")
            return
        self._remember(sent)
