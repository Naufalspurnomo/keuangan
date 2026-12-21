#!/usr/bin/env python3
"""Validate a public release manifest against one exact revision with bounded retries."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import time
from pathlib import Path

from check_public_surface import cache_busted, fetch

REVISION_KEYS = ("artifact_revision", "implementation_head_sha", "release_sha")


def check(
    *,
    url: str,
    expected_revision: str,
    output: Path,
    attempts: int,
    delay_seconds: float,
    timeout_seconds: float,
) -> bool:
    for attempt in range(1, attempts + 1):
        status = 0
        content_type = ""
        body = b""
        observed = ""
        error = ""
        try:
            status, content_type, body = fetch(cache_busted(url, attempt), timeout_seconds)
            payload = json.loads(body)
            if not isinstance(payload, dict):
                raise ValueError("manifest root must be an object")
            observed = next((str(payload.get(key, "")) for key in REVISION_KEYS if payload.get(key)), "")
        except (OSError, RuntimeError, ValueError, json.JSONDecodeError) as exc:
            error = f"{type(exc).__name__}:{exc}"
        matched = observed == expected_revision
        digest = hashlib.sha256(body).hexdigest()
        print(
            f"attempt={attempt} status={status} bytes={len(body)} sha256={digest} "
            f"content_type={content_type!r} observed={observed!r} "
            f"revision_match={'yes' if matched else 'no'} error={error!r}",
            flush=True,
        )
        if status == 200 and body and matched:
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(body)
            return True
        if attempt < attempts:
            time.sleep(delay_seconds)
    return False


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True)
    parser.add_argument("--expected-revision", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--attempts", type=int, default=5)
    parser.add_argument("--delay-seconds", type=float, default=3.0)
    parser.add_argument("--timeout-seconds", type=float, default=20.0)
    args = parser.parse_args()
    if args.attempts < 1:
        parser.error("--attempts must be at least 1")
    if not re.fullmatch(r"[0-9a-f]{40}", args.expected_revision):
        parser.error("--expected-revision must be an exact lowercase 40-hex commit")
    return 0 if check(
        url=args.url,
        expected_revision=args.expected_revision,
        output=args.output,
        attempts=args.attempts,
        delay_seconds=args.delay_seconds,
        timeout_seconds=args.timeout_seconds,
    ) else 1


if __name__ == "__main__":
    sys.exit(main())
