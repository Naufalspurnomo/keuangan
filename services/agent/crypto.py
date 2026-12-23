"""Encrypt provider API keys at rest. The clear key never leaves this process."""

from __future__ import annotations

import base64
import os

_INFO = b"hollawall-agent-provider-key-v1"


class AgentSecretUnavailable(RuntimeError):
    """No server secret is configured, or a stored key cannot be read with it."""


def _secret() -> bytes:
    value = str(
        os.getenv("AGENT_ENCRYPTION_SECRET")
        or os.getenv("DASHBOARD_ACTOR_ASSERTION_SECRET")
        or ""
    ).strip()
    if len(value.encode("utf-8")) < 32:
        raise AgentSecretUnavailable("server secret for provider keys is not configured")
    return value.encode("utf-8")


def _cipher():
    from cryptography.fernet import Fernet
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=_INFO).derive(_secret())
    return Fernet(base64.urlsafe_b64encode(key))


def encrypt_key(value: str) -> str:
    return _cipher().encrypt(value.encode("utf-8")).decode("ascii")


def decrypt_key(value: str) -> str:
    from cryptography.fernet import InvalidToken

    try:
        return _cipher().decrypt(value.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError) as exc:
        raise AgentSecretUnavailable("stored provider key cannot be read") from exc
