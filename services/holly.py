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
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from dashboard_api.write_contracts import DASHBOARD_TIMEZONE
from security import secure_log
from services.agent.store import ACTIVE, AgentBusy
from services.state_store import PostgresStateStore
from utils.amounts import has_amount_pattern

MAX_QUEUE = 8
BUSY_SECONDS = 120
ANSWER_SECONDS = 240
POLL_SECONDS = 1.5
MESSAGE_LIMIT = 3500
REMEMBERED_MESSAGES = 200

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
_MONEY = re.compile(
    r"\brp\.?\s*\d|\d[\d.,]*\s*(?:rb|ribu|jt|juta|k)\b|\b\d{1,3}(?:[.,]\d{3})+\b|\b\d{5,}\b", re.I)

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
        self._loaded = True

    def _save(self) -> None:
        if self._store is None or not self._loaded:
            return
        try:
            self._store.save({"groups": self.groups, "messages": self.messages})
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
    if has_amount_pattern(rest) and _REPORT.search(rest) and not _QUESTION.search(rest):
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
        sleep: Callable[[float], None] = time.sleep,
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
        self._queue: queue.Queue[Question] = queue.Queue(MAX_QUEUE)
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None

    # ---- incoming ------------------------------------------------------
    def read(self, text: str, *, context_info=None, quoted_id: str = "", has_media=False, has_pending=False) -> Call:
        return read_call(
            text, mentioned=mentioned_users(context_info), own_ids=self.own_ids,
            reply_to_holly=self.memory.is_own(quoted_id), has_media=has_media, has_pending=has_pending,
        )

    def ask(self, question: Question) -> str:
        """Queue a question and return at once; the webhook must not wait."""
        try:
            self._queue.put_nowait(question)
        except queue.Full:
            self.say(question, "Waduh, antreanku lagi penuh 😵 Colek lagi bentar ya.")
            return "holly_busy"
        with self._lock:
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._work, name="holly", daemon=True)
                self._thread.start()
        return "holly_queued"

    def say(self, question: Question, body: str) -> None:
        for part in split_message(body):
            self._remember(self._send_text(question, part))

    def _remember(self, sent: Any) -> None:
        data = sent.get("data") if isinstance(sent, Mapping) else None
        if isinstance(data, Mapping):
            self.memory.sent(data.get("Id") or "")

    # ---- answering -----------------------------------------------------
    def _work(self) -> None:
        while True:
            try:
                question = self._queue.get(timeout=30)
            except queue.Empty:
                with self._lock:
                    if self._queue.empty():
                        self._thread = None
                        return
                continue
            try:
                self.answer(question)
            except Exception as exc:
                secure_log("ERROR", f"Holly failed: {type(exc).__name__}: {exc}")
                self.say(question, "Aduh, maaf, server-ku lagi ngambek 🙏 Coba tanya sekali lagi ya.")

    def answer(self, question: Question) -> None:
        runner = self._get_runner()
        if runner is None:
            self.say(question, "Aku belum nyambung ke Agent di server nih, jadi belum bisa jawab 🙏")
            return
        store = runner.store
        provider = store.active_provider()
        if provider is None or not provider.get("model"):
            self.say(question, "Otakku belum dipasang nih 😅 Pilih model dulu di dashboard > Agent > Pengaturan model.")
            return
        run_id = self._start(runner, question)
        if run_id is None:
            self.say(question, "Aku masih ngerjain punya yang lain nih. Colek lagi bentar ya 🙏")
            return
        run = self._wait(runner, run_id, question)
        if run is None:
            self.say(question, "Yang ini mikirnya kelamaan 😅 Cek hasilnya di dashboard menu Agent ya.")
            return
        if run["status"] != "done":
            self.say(question, run.get("error") or "Hmm, yang ini belum ketemu jawabannya. Coba tanya lagi ya.")
            return
        text = for_whatsapp(run.get("answer") or "")
        unverified = (run.get("state") or {}).get("unverified")
        if unverified:
            text += f"\n\n⚠️ Angka ini belum cocok dengan data, cek lagi: {', '.join(unverified)}"
        if text:
            self.say(question, text)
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
                    prompt=f"[WhatsApp · {name}] {question.text}"[:4000],
                    actor={"id": question.sender, "role": "viewer", "channel": "whatsapp", "name": name},
                    request_key=f"wa:{question.chat}:{question.message_id or uuid.uuid4().hex}",
                )
                runner.kick()
                return run_id
            except AgentBusy:
                if waited >= BUSY_SECONDS:
                    return None
                if not waited:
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
