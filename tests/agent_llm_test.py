"""The provider client over real HTTP, including the odd answers proxies give."""

from __future__ import annotations

import http.server
import json
import threading

import pytest

from services.agent.llm import LLMClient, LLMError, Provider

TOOLS = [{"name": "cari", "description": "Cari", "parameters": {"type": "object", "properties": {}}}]
ASK = [{"role": "user", "content": "halo"}]


@pytest.fixture()
def server(monkeypatch):
    monkeypatch.setenv("AGENT_ALLOW_PRIVATE_PROVIDER", "1")

    class Handler(http.server.BaseHTTPRequestHandler):
        def _go(self):
            raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            box["seen"].append((self.command, self.path, self.headers.get("Authorization"), json.loads(raw) if raw else None))
            status, kind, body, extra = box["reply"]
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            for name, value in extra.items():
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(body)

        do_GET = do_POST = _go

        def log_message(self, *_args):
            pass

    box = {"seen": [], "reply": None}
    instance = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=instance.serve_forever, daemon=True).start()
    box["provider"] = Provider(f"http://127.0.0.1:{instance.server_port}/v1", "sk-uji", "chat_completions", "model-a")

    def reply(body, status=200, kind="application/json", **extra):
        box["reply"] = (status, kind, body.encode() if isinstance(body, str) else json.dumps(body).encode(), extra)

    box["set"] = reply
    yield box
    instance.shutdown()


def sse(*events):
    return "".join(f"data: {json.dumps(event)}\n\n" for event in events) + "data: [DONE]\n\n"


def test_streamed_text_and_split_tool_calls_are_joined(server):
    server["set"](sse(
        {"choices": [{"delta": {"content": "<think>rahasia</think>Sebentar"}}]},
        {"choices": [{"delta": {"content": ", kucek."}}]},
        {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "c1", "function": {"name": "cari", "arguments": '{"ka'}}]}}]},
        {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": 'ta":"cat"}'}}]}}]},
        {"choices": [], "usage": {"total_tokens": 3}},
    ), kind="text/event-stream")
    parts = []
    result = LLMClient().complete(server["provider"], ASK, TOOLS, on_text=parts.append)
    assert result.text == "Sebentar, kucek."
    assert [(call["name"], json.loads(call["arguments"])) for call in result.tool_calls] == [("cari", {"kata": "cat"})]
    method, path, key, body = server["seen"][0]
    assert (method, path, key) == ("POST", "/v1/chat/completions", "Bearer sk-uji")
    assert body["model"] == "model-a" and body["tools"][0]["function"]["name"] == "cari"
    assert parts and "rahasia" not in "".join(parts)


def test_a_provider_that_ignores_streaming_still_works(server):
    server["set"]({"choices": [{"message": {"content": "Hai", "tool_calls": None}}]})
    assert LLMClient().complete(server["provider"], ASK, TOOLS).text == "Hai"


def test_models_are_listed_and_a_missing_list_is_reported(server):
    server["set"]({"data": [{"id": "b"}, {"id": "a"}, {"id": "a"}]})
    assert sorted(LLMClient().list_models(server["provider"])) == ["a", "b"]
    server["set"]({"error": "none"}, status=404)
    with pytest.raises(LLMError):
        LLMClient().list_models(server["provider"])


def test_provider_errors_are_explained_without_leaking_the_key(server):
    server["set"]({"error": {"message": "bad key sk-uji"}}, status=401)
    with pytest.raises(LLMError) as caught:
        LLMClient().complete(server["provider"], ASK)
    assert caught.value.code == "unauthorized" and "sk-uji" not in caught.value.public_message
    server["set"]("busy", status=503, kind="text/plain")
    with pytest.raises(LLMError) as caught:
        LLMClient().complete(server["provider"], ASK)
    assert caught.value.retryable


def test_redirects_and_private_addresses_never_receive_the_key(server, monkeypatch):
    server["set"]("", status=302, Location=f"{server['provider'].base_url}/lain")
    with pytest.raises(LLMError):
        LLMClient().list_models(server["provider"])
    assert len(server["seen"]) == 1
    monkeypatch.delenv("AGENT_ALLOW_PRIVATE_PROVIDER")
    with pytest.raises(LLMError) as caught:
        LLMClient().list_models(server["provider"])
    assert caught.value.code == "private_address" and len(server["seen"]) == 1
