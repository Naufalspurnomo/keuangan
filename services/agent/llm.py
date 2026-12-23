"""Small OpenAI-compatible client (Chat Completions and Responses)."""

from __future__ import annotations

import ipaddress
import json
import os
import re
import socket
import time
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

API_TYPES = ("chat_completions", "responses")
CONNECT_TIMEOUT = 10
READ_TIMEOUT = 90
TOTAL_TIMEOUT = 170
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
# An unclosed tag is still being streamed, so hide everything after it.
_THINK = re.compile(r"<think>.*?(?:</think>|\Z)", re.S | re.I)


class LLMError(RuntimeError):
    """A provider failure whose message is safe to show to an admin."""

    def __init__(self, code: str, message: str, *, retryable: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.public_message = message
        self.retryable = retryable


@dataclass(frozen=True, slots=True)
class Provider:
    base_url: str
    api_key: str
    api_type: str
    model: str


@dataclass(frozen=True, slots=True)
class Completion:
    text: str
    tool_calls: list[dict[str, str]]


def _private_hosts_allowed() -> bool:
    return os.getenv("AGENT_ALLOW_PRIVATE_PROVIDER", "").strip().casefold() in {"1", "true"}


def normalize_base_url(value: Any) -> str:
    url = str(value or "").strip().rstrip("/")
    for suffix in ("/chat/completions", "/responses", "/models"):
        if url.endswith(suffix):
            url = url[: -len(suffix)]
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError as exc:
        raise LLMError("invalid_base_url", "Base URL tidak valid.") from exc
    if (
        parts.scheme not in {"http", "https"}
        or not parts.hostname
        or parts.username
        or parts.password
        or parts.query
        or parts.fragment
        or port == 0
        or len(url) > 500
        or any(character.isspace() for character in url)
    ):
        raise LLMError(
            "invalid_base_url",
            "Base URL harus berupa alamat http(s) lengkap, biasanya berakhiran /v1.",
        )
    return url


def assert_public_host(base_url: str) -> None:
    """Refuse addresses inside the server's own network (SSRF guard)."""
    if _private_hosts_allowed():
        return
    parts = urlsplit(base_url)
    try:
        found = socket.getaddrinfo(
            parts.hostname, parts.port or (443 if parts.scheme == "https" else 80), type=socket.SOCK_STREAM
        )
    except OSError as exc:
        raise LLMError(
            "host_not_found", "Alamat provider tidak ditemukan. Periksa Base URL.", retryable=True
        ) from exc
    for item in found:
        if not ipaddress.ip_address(str(item[4][0]).split("%")[0]).is_global:
            raise LLMError(
                "private_address",
                "Base URL mengarah ke alamat lokal. Pakai alamat yang bisa dibuka dari internet.",
            )


def _error_for_status(status: int, detail: str) -> LLMError:
    if status in {401, 403}:
        return LLMError("unauthorized", "API key ditolak provider. Periksa API key di Pengaturan model.")
    if status == 404:
        return LLMError("not_found", "Model atau alamat API tidak ditemukan di provider.")
    if status == 429:
        return LLMError("rate_limited", "Provider sedang membatasi pemakaian (kuota atau limit).", retryable=True)
    if 300 <= status < 400:
        return LLMError("redirected", "Provider mengalihkan alamat. Pakai Base URL tujuan akhirnya.")
    if status >= 500:
        return LLMError("provider_error", f"Provider sedang bermasalah (HTTP {status}).", retryable=True)
    suffix = f" Pesan provider: {detail}" if detail else ""
    return LLMError("rejected", f"Provider menolak permintaan (HTTP {status}).{suffix}")


def _detail(raw: bytes, api_key: str) -> str:
    try:
        body = json.loads(raw)
        error = body.get("error", body) if isinstance(body, dict) else ""
        text = error.get("message") if isinstance(error, dict) else error
    except (ValueError, AttributeError):
        return ""
    cleaned = " ".join(str(text or "").split())
    if api_key:
        cleaned = cleaned.replace(api_key, "***")
    return cleaned[:200]


def _request(
    provider: Provider,
    method: str,
    path: str,
    body: Any = None,
    *,
    read_timeout: float = READ_TIMEOUT,
    total_timeout: float = TOTAL_TIMEOUT,
    on_event: Callable[[dict[str, Any]], None] | None = None,
) -> bytes | None:
    """Return the raw body, or None after feeding server-sent events to ``on_event``.

    Streaming keeps bytes flowing while a slow model thinks, so the idle timeout
    does not cut a healthy answer; the total deadline still bounds the step.
    """
    import requests

    assert_public_host(provider.base_url)
    headers = {"Accept": "application/json, text/event-stream", "User-Agent": "hollawall-agent/1"}
    if provider.api_key:
        headers["Authorization"] = f"Bearer {provider.api_key}"
    deadline = time.monotonic() + total_timeout
    raw = bytearray()
    pending = bytearray()
    received = 0
    streamed = False
    try:
        with requests.request(
            method,
            provider.base_url + path,
            json=body,
            headers=headers,
            timeout=(CONNECT_TIMEOUT, read_timeout),
            allow_redirects=False,
            stream=True,
        ) as response:
            status = response.status_code
            content_type = str(response.headers.get("Content-Type") or "").casefold()
            streamed = status == 200 and on_event is not None and "event-stream" in content_type
            # chunk_size=None yields data as it arrives instead of waiting for a full block.
            for chunk in response.iter_content(None):
                received += len(chunk)
                if received > MAX_RESPONSE_BYTES:
                    raise LLMError("response_too_large", "Jawaban provider terlalu besar.")
                if time.monotonic() > deadline:
                    raise LLMError("timeout", "Provider terlalu lama menjawab.", retryable=True)
                if not streamed:
                    raw += chunk
                    continue
                pending += chunk
                *lines, rest = pending.split(b"\n")
                pending = bytearray(rest)
                for line in lines:
                    _feed(line, on_event)
            if streamed:
                _feed(pending, on_event)
    except requests.exceptions.SSLError as exc:
        raise LLMError("tls_error", "Sertifikat HTTPS provider tidak valid.") from exc
    except requests.exceptions.Timeout as exc:
        raise LLMError("timeout", "Provider terlalu lama menjawab.", retryable=True) from exc
    except requests.exceptions.RequestException as exc:
        raise LLMError("unreachable", "Provider tidak bisa dihubungi dari server.", retryable=True) from exc
    if status != 200:
        raise _error_for_status(status, _detail(bytes(raw), provider.api_key))
    if streamed:
        return None
    if on_event is not None and raw.lstrip().startswith((b"data:", b"event:")):
        for line in raw.split(b"\n"):
            _feed(line, on_event)
        return None
    return bytes(raw)


def _feed(line: bytes | bytearray, on_event: Callable[[dict[str, Any]], None]) -> None:
    line = bytes(line).strip()
    if not line.startswith(b"data:"):
        return
    data = line[5:].strip()
    if not data or data == b"[DONE]":
        return
    try:
        event = json.loads(data)
    except ValueError:
        return
    if not isinstance(event, dict):
        return
    if event.get("error"):
        error = event["error"]
        detail = error.get("message") if isinstance(error, dict) else error
        raise LLMError(
            "provider_error",
            "Provider menghentikan jawaban: " + " ".join(str(detail or "").split())[:200],
            retryable=True,
        )
    on_event(event)


def _json(raw: bytes) -> dict[str, Any]:
    try:
        value = json.loads(raw)
    except ValueError as exc:
        raise LLMError("invalid_response", "Jawaban provider bukan JSON. Periksa Base URL.", retryable=True) from exc
    if not isinstance(value, dict):
        raise LLMError("invalid_response", "Jawaban provider tidak dikenali.")
    return value


class _ChatStream:
    """Fold Chat Completions chunks into one message."""

    def __init__(self, on_text: Callable[[str], None] | None) -> None:
        self.text = ""
        self.calls: dict[int, dict[str, str]] = {}
        self._on_text = on_text

    def feed(self, chunk: Mapping[str, Any]) -> None:
        for choice in (chunk.get("choices") or [])[:1]:
            delta = choice.get("delta") or choice.get("message") or {}
            if isinstance(delta.get("content"), str) and delta["content"]:
                self.text += delta["content"]
                if self._on_text:
                    self._on_text(_text(self.text))
            for position, item in enumerate(delta.get("tool_calls") or []):
                index = item.get("index")
                call = self.calls.setdefault(
                    index if isinstance(index, int) else position,
                    {"id": "", "name": "", "arguments": ""},
                )
                function = item.get("function") or {}
                call["id"] = item.get("id") or call["id"]
                call["name"] = function.get("name") or call["name"]
                arguments = function.get("arguments") or ""
                call["arguments"] += arguments if isinstance(arguments, str) else json.dumps(arguments)

    def message(self) -> dict[str, Any]:
        return {
            "content": self.text,
            "tool_calls": [
                {"id": call["id"], "function": {"name": call["name"], "arguments": call["arguments"]}}
                for _, call in sorted(self.calls.items())
            ],
        }


def _call(identifier: Any, name: Any, arguments: Any) -> dict[str, str]:
    if isinstance(arguments, Mapping):
        arguments = json.dumps(arguments, ensure_ascii=False)
    return {
        "id": str(identifier or f"call_{uuid.uuid4().hex[:16]}"),
        "name": str(name or ""),
        "arguments": str(arguments or "{}"),
    }


def _text(content: Any) -> str:
    if isinstance(content, list):
        content = "".join(
            str(part.get("text") or "") for part in content if isinstance(part, Mapping)
        )
    return _THINK.sub("", str(content or "")).strip()


def _responses_input(messages: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for message in messages:
        role = message["role"]
        if role == "tool":
            items.append({
                "type": "function_call_output",
                "call_id": message["tool_call_id"],
                "output": message["content"],
            })
            continue
        if message.get("content"):
            items.append({"role": role, "content": message["content"]})
        for call in message.get("tool_calls") or []:
            items.append({
                "type": "function_call",
                "call_id": call["id"],
                "name": call["function"]["name"],
                "arguments": call["function"]["arguments"],
            })
    return items


class LLMClient:
    def list_models(self, provider: Provider) -> list[str]:
        raw = _request(provider, "GET", "/models", read_timeout=15, total_timeout=20) or b""
        rows = _json(raw).get("data")
        if not isinstance(rows, list):
            raise LLMError("no_models", "Provider tidak menyediakan daftar model. Isi Model ID.")
        names = {
            str(row.get("id")).strip() for row in rows if isinstance(row, Mapping) and row.get("id")
        }
        return sorted(name for name in names if 0 < len(name) <= 200)[:500]

    def complete(
        self,
        provider: Provider,
        messages: Sequence[Mapping[str, Any]],
        tools: Sequence[Mapping[str, Any]] = (),
        *,
        read_timeout: float = READ_TIMEOUT,
        total_timeout: float = TOTAL_TIMEOUT,
        on_text: Callable[[str], None] | None = None,
    ) -> Completion:
        timeouts = {"read_timeout": read_timeout, "total_timeout": total_timeout}
        if provider.api_type == "responses":
            return self._responses(provider, messages, tools, timeouts, on_text)
        body: dict[str, Any] = {"model": provider.model, "messages": list(messages), "stream": True}
        if tools:
            body["tools"] = [{"type": "function", "function": dict(tool)} for tool in tools]
            body["tool_choice"] = "auto"
        stream = _ChatStream(on_text)
        raw = _request(
            provider, "POST", "/chat/completions", body, on_event=stream.feed, **timeouts
        )
        if raw is None:
            message: Any = stream.message()
        else:
            choices = _json(raw).get("choices")
            message = choices[0].get("message") if isinstance(choices, list) and choices else None
        if not isinstance(message, Mapping):
            raise LLMError("invalid_response", "Provider tidak mengirim jawaban.", retryable=True)
        calls = [
            _call(item.get("id"), (item.get("function") or {}).get("name"), (item.get("function") or {}).get("arguments"))
            for item in message.get("tool_calls") or []
            if isinstance(item, Mapping)
        ]
        return Completion(_text(message.get("content")), calls)

    def _responses(self, provider, messages, tools, timeouts, on_text) -> Completion:
        body: dict[str, Any] = {
            "model": provider.model,
            "input": _responses_input(messages),
            "stream": True,
            "store": False,
        }
        if tools:
            body["tools"] = [{"type": "function", "strict": False, **tool} for tool in tools]
        partial: list[str] = []
        final: dict[str, Any] = {}

        def feed(event: Mapping[str, Any]) -> None:
            kind = event.get("type")
            if kind == "response.output_text.delta":
                partial.append(str(event.get("delta") or ""))
                if on_text:
                    on_text(_text("".join(partial)))
            elif kind in {"response.completed", "response.incomplete", "response.failed"}:
                final.update(event.get("response") or {})

        raw = _request(provider, "POST", "/responses", body, on_event=feed, **timeouts)
        value = final if raw is None else _json(raw)
        text: list[str] = []
        calls: list[dict[str, str]] = []
        for item in value.get("output") or []:
            if not isinstance(item, Mapping):
                continue
            if item.get("type") == "message":
                text.append(_text(item.get("content")))
            elif item.get("type") == "function_call":
                calls.append(_call(item.get("call_id") or item.get("id"), item.get("name"), item.get("arguments")))
        return Completion("\n".join(text).strip(), calls)

    def supports_tools(self, provider: Provider) -> bool:
        """Ask for one harmless tool call; the agent cannot work without this."""
        result = self.complete(
            provider,
            [{"role": "user", "content": "Panggil alat cek_koneksi dengan kode 7. Jangan menjawab dengan teks."}],
            [{
                "name": "cek_koneksi",
                "description": "Memastikan pemanggilan alat berfungsi.",
                "parameters": {
                    "type": "object",
                    "properties": {"kode": {"type": "integer"}},
                    "required": ["kode"],
                },
            }],
            read_timeout=35,
            total_timeout=40,
        )
        return any(call["name"] == "cek_koneksi" for call in result.tool_calls)
