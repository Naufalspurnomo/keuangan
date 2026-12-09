"""Snapshot endpoint must not rebuild the payload on every poll.

Regression: canonical snapshot rebuild (4 DB connections + aggregation)
answered every request in ~2-9s, so focus/visibility-triggered reloads
and post-mutation readbacks all paid the full rebuild cost. A 5s
in-process cache serves repeat polls without recomputing ETag/body.
"""

from __future__ import annotations

import pytest
from flask import Flask

from dashboard_api.routes import _SnapshotCache, create_dashboard_blueprint


class _Repo:
    def fetch_filter_options(self):
        return {"wallets": [], "companies": [], "projects": []}

    def fetch_freshness(self):
        return {"last_updated_at": None, "row_count": 0, "invalid_count": 0}

    def fetch_metric_rows(self, filters):
        return []

    def fetch_transactions(self, filters, *, limit=50, cursor=None, include_invalid=False):
        from dashboard_api.repository import Page

        return Page(items=[], next_cursor=None)


def _payload(marker: str) -> dict:
    return {
        "version": "dashboard.snapshot.v1",
        "meta": {"source": "test", "freshness": "fresh", "marker": marker},
        "overview": {"metrics": {}},
        "wallets": [],
        "transactions": [],
        "debts": [],
        "cash_trend": [],
        "project_summaries": [],
    }


def _client(loader):
    app = Flask(__name__)
    app.config.update(TESTING=True, SECRET_KEY="test-secret")
    app.register_blueprint(
        create_dashboard_blueprint(_Repo(), project_uuid_exists=lambda *_a: False, snapshot_loader=loader)
    )
    client = app.test_client()
    with client.session_transaction() as session:
        session["dashboard_user"] = "owner@example.com"
        session["dashboard_role"] = "owner"
    return client


def test_snapshot_cache_serves_repeat_poll_without_rebuilding() -> None:
    calls = {"n": 0}

    def loader():
        calls["n"] += 1
        return _payload(f"v{calls['n']}")

    client = _client(loader)
    first = client.get("/api/dashboard/v1/snapshot")
    assert first.status_code == 200
    assert first.get_json()["meta"]["marker"] == "v1"

    second = client.get("/api/dashboard/v1/snapshot")
    assert second.status_code == 200
    assert second.get_json()["meta"]["marker"] == "v1"
    assert calls["n"] == 1

    # ETag conditional request also served from cache, still no rebuild.
    third = client.get(
        "/api/dashboard/v1/snapshot",
        headers={"If-None-Match": first.headers["ETag"]},
    )
    assert third.status_code == 304
    assert calls["n"] == 1


def test_snapshot_cache_expires_and_rebuilds() -> None:
    cache = _SnapshotCache(seconds=0)
    cache.put(_payload("v1"), '"etag"', b"{}")
    etag, body = cache.get()
    assert (etag, body) == (None, None)

    cache2 = _SnapshotCache(seconds=60)
    cache2.put(_payload("v1"), '"etag1"', b'{"a":1}')
    assert cache2.get() == ('"etag1"', b'{"a":1}')
    cache2.clear()
    assert cache2.get() == (None, None)


def test_snapshot_cache_isolates_caller_mutation() -> None:
    cache = _SnapshotCache(seconds=60)
    payload = _payload("v1")
    cache.put(payload, '"e"', b"{}")
    payload["meta"]["marker"] = "mutated"
    etag, body = cache.get()
    assert etag == '"e"'
    assert body == b"{}"
