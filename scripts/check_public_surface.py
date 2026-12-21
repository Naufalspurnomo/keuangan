#!/usr/bin/env python3
"""Validate a public HTML surface with bounded retries and useful diagnostics."""

from __future__ import annotations

import argparse
import hashlib
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


def cache_busted(url: str, attempt: int) -> str:
    parsed = urllib.parse.urlsplit(url)
    query = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
    query.append(("_smoke", f"{time.time_ns()}-{attempt}"))
    return urllib.parse.urlunsplit(parsed._replace(query=urllib.parse.urlencode(query)))


def check(*, url: str, marker: re.Pattern[bytes], output: Path, attempts: int, delay_seconds: float, timeout_seconds: float) -> bool:
    for attempt in range(1, attempts + 1):
        status = 0
        content_type = ""
        body = b""
        error = ""
        try:
            request = urllib.request.Request(
                cache_busted(url, attempt),
                headers={"Accept": "text/html", "Cache-Control": "no-cache", "User-Agent": "HollawallProductionSmoke/1.0"},
            )
            with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
                status = response.status
                content_type = response.headers.get("Content-Type", "")
                body = response.read()
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            error = f"{type(exc).__name__}:{exc}"
        marker_found = bool(marker.search(body))
        digest = hashlib.sha256(body).hexdigest()
        print(
            f"attempt={attempt} status={status} bytes={len(body)} sha256={digest} "
            f"content_type={content_type!r} marker={'yes' if marker_found else 'no'} error={error!r}",
            flush=True,
        )
        if status == 200 and body and content_type.lower().startswith("text/html") and marker_found:
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(body)
            return True
        if attempt < attempts:
            time.sleep(delay_seconds)
    return False


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True)
    parser.add_argument("--marker", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--attempts", type=int, default=5)
    parser.add_argument("--delay-seconds", type=float, default=3.0)
    parser.add_argument("--timeout-seconds", type=float, default=20.0)
    args = parser.parse_args()
    if args.attempts < 1:
        parser.error("--attempts must be at least 1")
    marker = re.compile(args.marker.encode(), re.IGNORECASE)
    return 0 if check(
        url=args.url,
        marker=marker,
        output=args.output,
        attempts=args.attempts,
        delay_seconds=args.delay_seconds,
        timeout_seconds=args.timeout_seconds,
    ) else 1


if __name__ == "__main__":
    sys.exit(main())
