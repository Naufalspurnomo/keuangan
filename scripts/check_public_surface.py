#!/usr/bin/env python3
"""Validate a public HTML surface with bounded retries and useful diagnostics."""

from __future__ import annotations

import argparse
import hashlib
import http.client
import ipaddress
import re
import socket
import ssl
import sys
import time
import urllib.parse
from pathlib import Path


def validate_target(url: str) -> urllib.parse.SplitResult:
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme == "https" and parsed.hostname:
        return parsed
    if parsed.scheme == "http" and parsed.hostname:
        try:
            address = ipaddress.ip_address(socket.gethostbyname(parsed.hostname))
        except (OSError, ValueError):
            address = None
        if address is not None and address.is_loopback:
            return parsed
    raise ValueError(f"unsupported URL scheme or host: {url}")


def cache_busted(url: str, attempt: int) -> str:
    parsed = validate_target(url)
    query = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
    query.append(("_smoke", f"{time.time_ns()}-{attempt}"))
    return urllib.parse.urlunsplit(parsed._replace(query=urllib.parse.urlencode(query)))


def fetch(url: str, timeout_seconds: float, redirects_left: int = 3, accept: str = "text/html") -> tuple[int, str, bytes]:
    parsed = validate_target(url)
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    connection: http.client.HTTPConnection
    if parsed.scheme == "https":
        connection = http.client.HTTPSConnection(parsed.hostname, port, timeout=timeout_seconds, context=ssl.create_default_context())
    else:
        connection = http.client.HTTPConnection(parsed.hostname, port, timeout=timeout_seconds)
    path = urllib.parse.urlunsplit(("", "", parsed.path or "/", parsed.query, ""))
    try:
        connection.request("GET", path, headers={
            "Accept": accept,
            "Cache-Control": "no-cache",
            "User-Agent": "HollawallProductionSmoke/1.0",
        })
        response = connection.getresponse()
        status = response.status
        content_type = response.getheader("Content-Type", "")
        body = response.read()
        location = response.getheader("Location")
    finally:
        connection.close()
    if status in {301, 302, 303, 307, 308} and location:
        if redirects_left < 1:
            raise RuntimeError("redirect limit exceeded")
        return fetch(urllib.parse.urljoin(url, location), timeout_seconds, redirects_left - 1, accept)
    return status, content_type, body


def check(*, url: str, marker: re.Pattern[bytes], output: Path, attempts: int, delay_seconds: float, timeout_seconds: float) -> bool:
    for attempt in range(1, attempts + 1):
        status = 0
        content_type = ""
        body = b""
        error = ""
        try:
            status, content_type, body = fetch(cache_busted(url, attempt), timeout_seconds)
        except (http.client.HTTPException, TimeoutError, OSError, RuntimeError, ValueError) as exc:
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
