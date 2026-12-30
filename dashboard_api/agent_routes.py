"""Private HTTP boundary for the dashboard Agent."""

from __future__ import annotations

import json
import logging
import re
import uuid
from collections.abc import Callable, Mapping
from functools import wraps
from typing import Any

from flask import Blueprint, Response, jsonify, request

from dashboard_api.auth import actor_identity, owner_required, write_csrf_valid
from services.agent.crypto import AgentSecretUnavailable, decrypt_key, encrypt_key
from services.agent.llm import API_TYPES, LLMClient, LLMError, Provider, normalize_base_url
from services.agent.runner import AgentRunner, public_plan
from services.agent.store import AgentBusy, AgentConflict, AgentNotFound, AgentStore
from services.agent.verification import UNVERIFIED_MESSAGE, can_deliver, verification_blocked

LOGGER = logging.getLogger(__name__)
MAX_BODY_BYTES = 32 * 1024
MAX_PROMPT = 6000
_KEY = re.compile(r"^[^\s\x00-\x1f\x7f]{16,128}$")
_PREFIX = re.compile(r"^[a-z0-9][a-z0-9._-]{0,39}$")


class AgentRequestError(ValueError):
    def __init__(self, code: str, message: str, status: int = 422) -> None:
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


def _error(code: str, message: str, status: int) -> Response:
    response = jsonify({"error": {"code": code, "message": message}})
    response.status_code = status
    return response


def _ok(data: Any) -> Response:
    return jsonify({"api_version": "dashboard.v1", "data": data})


def _body(allowed: set[str]) -> dict[str, Any]:
    raw = request.get_data(cache=True)
    if len(raw) > MAX_BODY_BYTES:
        raise AgentRequestError("request_too_large", "Pesan terlalu panjang.", 413)
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise AgentRequestError("invalid_json", "Permintaan tidak valid.") from exc
    if not isinstance(value, dict) or set(value) - allowed:
        raise AgentRequestError("unsupported_fields", "Permintaan tidak valid.")
    return value


def _line(value: Any, label: str, limit: int, *, required: bool = True) -> str:
    text = value.strip() if isinstance(value, str) else ""
    if required and not text:
        raise AgentRequestError("field_required", f"{label} wajib diisi.")
    if len(text) > limit or any(ord(character) < 32 or ord(character) == 127 for character in text):
        raise AgentRequestError("field_invalid", f"{label} tidak valid.")
    return text


def public_provider(row: Mapping[str, Any], active_id: str | None) -> dict[str, Any]:
    return {
        "id": row["id"], "name": row["name"], "prefix": row["prefix"], "api_type": row["api_type"],
        "base_url": row["base_url"], "has_key": bool(row["api_key_cipher"]), "key_hint": row["api_key_hint"],
        "model": row["model"], "models": row["models"], "supports_tools": row["supports_tools"],
        "checked_at": row["checked_at"], "active": row["id"] == active_id,
        "encrypted_transport": row["base_url"].startswith("https://"),
    }


def public_run(run: Mapping[str, Any], live: str | None = None) -> dict[str, Any]:
    state = run["state"]
    plans = list(state.get("done_plans") or [])
    current = public_plan(run["plan"])
    if current and current["status"] not in {"selesai", "gagal"}:
        plans.append(current)
    blocked = verification_blocked(run)
    delivered = can_deliver(run)
    status = "failed" if blocked and run["status"] == "done" else run["status"]
    # Display tool progress, never streamed model drafts or generated file names
    # before verification. Keep confirmation cards and completed write history.
    steps = [
        {**step, "detail": ""} if blocked or not step.get("ok", True) or step.get("kind") in {"buat_file", "hitung", "ingat", "lupakan", "ajukan_rencana"} else step
        for step in run["steps"] if step.get("kind") != "catatan"
    ]
    return {
        "id": run["id"], "conversation_id": run["conversation_id"], "prompt": run["prompt"], "status": status,
        "steps": steps, "plans": plans, "files": run["files"] if delivered else [],
        "answer": run["answer"] if delivered else None,
        "error": UNVERIFIED_MESSAGE if blocked and status == "failed" else run["error"],
        "unverified": [], "live": None, "model": run["model"],
        "created_at": run["created_at"], "updated_at": run["updated_at"],
    }


def create_agent_blueprint(
    store: AgentStore, runner: AgentRunner, *, client: LLMClient | None = None,
    can_write: Callable[[], bool] = lambda: False,
) -> Blueprint:
    blueprint = Blueprint("agent_api", __name__, url_prefix="/api/dashboard/v1/agent")
    llm = client or LLMClient()

    def read(function):
        return owner_required(function)

    def write(function):
        @wraps(function)
        @owner_required
        def wrapped(*args, **kwargs):
            if not write_csrf_valid():
                return _error("csrf_validation_failed", "Sesi perlu dimuat ulang.", 403)
            actor = actor_identity()
            if actor is None:
                return _error("actor_assertion_required", "Sesi admin tidak dapat diverifikasi.", 401)
            if actor["role"] == "owner":
                actor["role"] = "boss"
            if actor["role"] != "boss":
                return _error("actor_role_forbidden", "Hanya admin yang bisa memakai Agent.", 403)
            return function(actor, *args, **kwargs)
        return wrapped

    @blueprint.after_request
    def no_store(response: Response) -> Response:
        response.headers["Cache-Control"] = "no-store, private"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @blueprint.errorhandler(Exception)
    def failed(exc: Exception):
        if isinstance(exc, AgentRequestError):
            return _error(exc.code, exc.message, exc.status)
        if isinstance(exc, LLMError):
            return _error(exc.code, exc.public_message, 422)
        if isinstance(exc, AgentSecretUnavailable):
            return _error("agent_secret_unavailable", "API key tidak bisa dibaca di server. Isi ulang API key.", 503)
        if isinstance(exc, AgentBusy):
            return _error("agent_busy", "Agent masih mengerjakan permintaan lain. Tunggu sebentar.", 409)
        if isinstance(exc, AgentNotFound):
            return _error("agent_not_found", "Data itu sudah tidak ada.", 404)
        if isinstance(exc, AgentConflict):
            message = "Prefix itu sudah dipakai." if str(exc) == "prefix" else "Statusnya sudah berubah. Muat ulang percakapan."
            return _error("agent_conflict", message, 409)
        LOGGER.error("agent request failed error=%s", type(exc).__name__, exc_info=True)
        return _error("agent_unavailable", "Agent sedang tidak tersedia.", 503)

    # ---- reads ---------------------------------------------------------
    @blueprint.get("/state")
    @read
    def state():
        active = store.active_provider()
        active_id = active["id"] if active else None
        busy = store.active_run()
        if busy and busy["stale"]:
            runner.kick()
        return _ok({
            "providers": [public_provider(row, active_id) for row in store.providers()],
            "ready": bool(active and active["model"]),
            "conversations": store.conversations(),
            "memories": store.memories(),
            "active_run": {"id": busy["id"], "conversation_id": busy["conversation_id"]} if busy else None,
            "writes_enabled": can_write(),
        })

    @blueprint.get("/conversations/<uuid:conversation_id>")
    @read
    def conversation(conversation_id: uuid.UUID):
        return _ok({"runs": [public_run(run, runner.live.get(run["id"])) for run in store.runs(str(conversation_id))]})

    @blueprint.get("/runs/<uuid:run_id>")
    @read
    def one_run(run_id: uuid.UUID):
        run = store.run(str(run_id))
        if run["status"] in {"queued", "running", "executing"}:
            busy = store.active_run()
            if busy and busy["stale"]:
                runner.kick()
        return _ok(public_run(run, runner.live.get(run["id"])))

    @blueprint.get("/runs/<uuid:run_id>/files/<int:position>")
    @read
    def run_file(run_id: uuid.UUID, position: int):
        run = store.run(str(run_id))
        if not can_deliver(run) or not any(file["position"] == position for file in run["files"]):
            raise AgentNotFound("file")
        return _ok(store.file(str(run_id), position))

    # ---- conversation --------------------------------------------------
    @blueprint.post("/runs")
    @write
    def start(actor):
        body = _body({"conversation_id", "prompt"})
        prompt = body.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip():
            raise AgentRequestError("prompt_required", "Tulis pesannya dulu.")
        if len(prompt) > MAX_PROMPT:
            raise AgentRequestError("prompt_too_long", f"Pesan maksimal {MAX_PROMPT} karakter.")
        key = str(request.headers.get("Idempotency-Key") or "")
        if not _KEY.fullmatch(key):
            raise AgentRequestError("idempotency_key_required", "Permintaan tidak valid.")
        try:
            conversation_id = str(uuid.UUID(str(body.get("conversation_id")))) if body.get("conversation_id") else str(uuid.uuid4())
        except ValueError as exc:
            raise AgentRequestError("invalid_conversation", "Percakapan tidak valid.") from exc
        active = store.active_provider()
        if not active or not active["model"]:
            raise AgentRequestError("agent_not_configured", "Pilih model dulu di Pengaturan model.", 409)
        run_id = store.start_run(conversation_id=conversation_id, prompt=prompt.strip(), actor=actor, request_key=key)
        runner.kick()
        return _ok(public_run(store.run(run_id)))

    @blueprint.post("/runs/<uuid:run_id>/stop")
    @write
    def stop(_actor, run_id: uuid.UUID):
        def change(run):
            run["status"] = "stopped"

        run = store.transition(str(run_id), allowed=("queued", "running"), change=change)
        runner.stop(run["id"])
        runner.live.pop(run["id"], None)
        return _ok(public_run(run))

    @blueprint.post("/runs/<uuid:run_id>/confirm")
    @write
    def confirm(actor, run_id: uuid.UUID):
        confirmation = _body({"confirmation"}).get("confirmation")

        def change(run):
            if run["plan"]["butuh_hapus"] and confirmation != "hapus":
                raise AgentRequestError("confirmation_required", "Ketik hapus untuk mengonfirmasi.")
            run["plan"]["status"] = "disimpan"
            run["actor"] = actor
            run["status"] = "executing"

        run = store.transition(str(run_id), allowed=("awaiting",), change=change)
        runner.kick()
        return _ok(public_run(run))

    @blueprint.post("/runs/<uuid:run_id>/cancel")
    @write
    def cancel(_actor, run_id: uuid.UUID):
        def change(run):
            run["plan"]["status"] = "dibatalkan"
            run["status"] = "done"
            run["state"]["messages"].append({
                "role": "tool", "tool_call_id": run["state"].pop("plan_call"),
                "content": "Admin membatalkan rencana ini. Tidak ada yang tersimpan.",
            })

        return _ok(public_run(store.transition(str(run_id), allowed=("awaiting",), change=change)))

    @blueprint.post("/runs/<uuid:run_id>/retry")
    @write
    def retry(_actor, run_id: uuid.UUID):
        def change(run):
            if run["status"] == "done" and not verification_blocked(run):
                raise AgentConflict(run["status"])
            # A half-saved plan resumes where it stopped; its keys prevent double saves.
            run["status"] = "executing" if (run["plan"] or {}).get("status") == "disimpan" else "queued"
            run["error"] = None
            run["state"].pop("empty", None)
            run["state"].pop("rechecked", None)
            run["state"]["calls"] = 0

        run = store.transition(str(run_id), allowed=("failed", "stopped", "done"), change=change)
        runner.kick()
        return _ok(public_run(run))

    @blueprint.post("/conversations/<uuid:conversation_id>/delete")
    @write
    def delete_conversation(_actor, conversation_id: uuid.UUID):
        store.delete_conversation(str(conversation_id))
        return _ok({"deleted": True})

    @blueprint.post("/memories/<uuid:memory_id>/delete")
    @write
    def delete_memory(_actor, memory_id: uuid.UUID):
        store.forget(str(memory_id))
        return _ok({"deleted": True})

    # ---- providers -----------------------------------------------------
    def _existing(body: Mapping[str, Any]) -> dict[str, Any] | None:
        if not body.get("id"):
            return None
        try:
            return store.provider(str(uuid.UUID(str(body["id"]))))
        except ValueError as exc:
            raise AgentRequestError("invalid_provider", "Provider tidak valid.") from exc

    def connection(body: Mapping[str, Any], existing: Mapping[str, Any] | None) -> tuple[Provider, str]:
        base_url = normalize_base_url(body.get("base_url"))
        api_type = body.get("api_type")
        if api_type not in API_TYPES:
            raise AgentRequestError("invalid_api_type", "Pilih API Type.")
        key = _line(body.get("api_key"), "API Key", 1000, required=False)
        if not key and existing and existing["api_key_cipher"]:
            if existing["base_url"] != base_url:
                # Never forward a stored key to an address it was not entered for.
                raise AgentRequestError("api_key_required", "Base URL berubah, jadi isi ulang API Key.")
            key = decrypt_key(existing["api_key_cipher"])
        if not key.isascii():
            raise AgentRequestError("field_invalid", "API Key tidak valid.")
        return Provider(base_url, key, api_type, _line(body.get("model"), "Model ID", 200, required=False)), key

    def check(provider: Provider) -> dict[str, Any]:
        """List models; without that endpoint, validate the typed model by chatting."""
        models: list[str] = []
        problem: LLMError | None = None
        try:
            models = llm.list_models(provider)
        except LLMError as exc:
            if exc.code in {"unauthorized", "host_not_found", "private_address", "unreachable", "tls_error", "timeout"}:
                raise
            problem = exc
        supports = None
        if provider.model:
            supports = llm.supports_tools(provider)
        elif not models:
            raise AgentRequestError(
                "model_required",
                "Provider ini tidak memberi daftar model. Isi Model ID supaya bisa dicek lewat chat.",
            ) from problem
        return {"models": models, "supports_tools": supports}

    @blueprint.post("/providers/check")
    @write
    def check_provider(_actor):
        body = _body({"id", "base_url", "api_type", "api_key", "model"})
        existing = _existing(body)
        provider, _key = connection(body, existing)
        return _ok(check(provider))

    @blueprint.post("/providers")
    @write
    def save_provider(_actor):
        body = _body({"id", "name", "prefix", "base_url", "api_type", "api_key", "model"})
        existing = _existing(body)
        name = _line(body.get("name"), "Name", 80)
        prefix = _line(body.get("prefix"), "Prefix", 40).casefold()
        if not _PREFIX.fullmatch(prefix):
            raise AgentRequestError("invalid_prefix", "Prefix hanya huruf kecil, angka, titik, dan tanda hubung, misalnya oc-prod.")
        provider, key = connection(body, existing)
        result = check(provider)
        model = provider.model or (existing["model"] if existing and existing["model"] in result["models"] else "")
        values = {
            "name": name, "prefix": prefix, "api_type": provider.api_type, "base_url": provider.base_url,
            "models": result["models"], "model": model or None,
            "supports_tools": result["supports_tools"] if provider.model else None,
        }
        if body.get("api_key"):
            values.update(api_key_cipher=encrypt_key(key), api_key_hint=f"…{key[-4:]}" if len(key) >= 12 else "tersimpan")
        provider_id = store.save_provider(existing["id"] if existing else None, values)
        active = store.active_provider()
        if model and result["supports_tools"] and (active is None or not active["model"]):
            store.activate_provider(provider_id)
            active = store.active_provider()
        return _ok(public_provider(store.provider(provider_id), active["id"] if active else None))

    @blueprint.post("/providers/<uuid:provider_id>/activate")
    @write
    def activate_provider(_actor, provider_id: uuid.UUID):
        model = _line(_body({"model"}).get("model"), "Model", 200)
        row = store.provider(str(provider_id))
        key = decrypt_key(row["api_key_cipher"]) if row["api_key_cipher"] else ""
        if not llm.supports_tools(Provider(row["base_url"], key, row["api_type"], model)):
            raise AgentRequestError(
                "tools_unsupported",
                "Model ini menjawab, tetapi tidak bisa memakai alat, jadi Agent tidak bisa membaca data. Pilih model lain.",
            )
        store.save_provider(row["id"], {"model": model, "supports_tools": True})
        store.activate_provider(row["id"])
        return _ok(public_provider(store.provider(row["id"]), row["id"]))

    @blueprint.post("/providers/<uuid:provider_id>/delete")
    @write
    def delete_provider(_actor, provider_id: uuid.UUID):
        store.delete_provider(str(provider_id))
        return _ok({"deleted": True})

    return blueprint
