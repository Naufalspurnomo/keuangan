"""Snapshot endpoint must not rebuild the payload on every poll.

Regression: canonical snapshot rebuild (one DB view plus aggregation) answered
every request in ~2-9s, so focus/visibility-triggered reloads and
post-mutation readbacks all paid the full rebuild cost. A 5s in-process
cache serves repeat polls without recomputing ETag/body, concurrent misses
share one rebuild, and any committed mutation clears it.
"""

from __future__ import annotations

import threading

from flask import Flask

from dashboard_api import register_dashboard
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

    third = client.get(
        "/api/dashboard/v1/snapshot",
        headers={"If-None-Match": first.headers["ETag"]},
    )
    assert third.status_code == 304
    assert calls["n"] == 1


def test_snapshot_cache_expires_and_clears() -> None:
    cache = _SnapshotCache(seconds=0)
    cache.rebuild(lambda: ('"e"', b"{}"))
    assert cache.get() == (None, None)

    cache2 = _SnapshotCache(seconds=60)
    etag, body = cache2.rebuild(lambda: ('"e1"', b'{"a":1}'))
    assert cache2.get() == (etag, body)
    cache2.clear()
    assert cache2.get() == (None, None)


def test_snapshot_cache_shares_one_rebuild_across_concurrent_callers() -> None:
    cache = _SnapshotCache(seconds=60)
    calls = {"n": 0}
    started = threading.Event()
    release = threading.Event()

    def slow_loader():
        calls["n"] += 1
        started.set()
        release.wait(timeout=10)
        return '"etag"', b"{}"

    results = []
    threads = [
        threading.Thread(target=lambda: results.append(cache.rebuild(slow_loader)))
        for _ in range(4)
    ]
    for thread in threads:
        thread.start()
    assert started.wait(timeout=5)
    release.set()
    for thread in threads:
        thread.join(timeout=10)

    assert calls["n"] == 1
    assert all(etag == '"etag"' for etag, _ in results)


def test_successful_mutation_clears_snapshot_cache() -> None:
    app = Flask(__name__)
    app.config.update(TESTING=True, SECRET_KEY="test-secret")
    register_dashboard(app, repository=_Repo())
    cache = app.extensions["snapshot_cache"]

    cache.rebuild(lambda: ('"etag"', b'{"a":1}'))
    assert cache.get() != (None, None)

    @app.post("/mutate")
    def mutate():
        return {"ok": True}

    @app.post("/reject")
    def reject():
        return {"error": "nope"}, 422

    client = app.test_client()
    assert client.post("/reject").status_code == 422
    assert cache.get() != (None, None)
    assert client.post("/mutate").status_code == 200
    assert cache.get() == (None, None)
