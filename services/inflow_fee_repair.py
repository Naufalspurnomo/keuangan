"""One-time, append-only repair for two legacy inflow fee posting chains.

The legacy writer added ``admin_fee`` to cash.  The canonical rule deducts it.
Repair never mutates immutable rows: it reverses the exact historical postings
and creates one canonical replacement.  Stable idempotency keys make startup
retries and a crash between the two writes safe.
"""

from __future__ import annotations

import json
import os
import re
from collections.abc import Mapping
from typing import Any

from services.canonical_finance import CanonicalFinanceService
from services.financial_transaction_repository import PostgresFinancialTransactionRepository

REPAIR_VERSION = "v1"
REPAIR_REASON = "Repair legacy inflow posting that added instead of deducted admin fee"
REPAIR_LOCK_ID = 5_281_955_647_608_003_921
_RELEASE_SHA_PATTERN = re.compile(r"^[0-9a-f]{40}$")
_TRUE_VALUES = frozenset({"1", "true", "yes", "on"})

TARGETS: tuple[dict[str, Any], ...] = (
    {
        "chain_id": "534c9326-577e-457b-8873-90b4d586f4dc",
        "project_id": "3f81c5bc-80d3-4e0b-8c86-2a7665f19532",
        "project_name": "PIM Jakarta",
        "amount": 7_000_000,
        "admin_fee": 175_000,
    },
    {
        "chain_id": "0aedad15-06b4-449c-a9c6-670c6750dc04",
        "project_id": "15b533c3-03ac-4956-a987-fba31d57b203",
        "project_name": "Jogja City Mall",
        "amount": 7_000_000,
        "admin_fee": 140_000,
    },
)


def _enabled(name: str) -> bool:
    return str(os.getenv(name) or "").strip().casefold() in _TRUE_VALUES


def _dsn() -> str:
    return str(os.getenv("STATE_DATABASE_URL") or os.getenv("DATABASE_URL") or "").strip()


def _cash_total(record: Mapping[str, Any]) -> int:
    return sum(
        int(posting["signed_amount"])
        for posting in record.get("postings") or []
        if posting.get("account_class") == "cash"
    )


def _posting_total(record: Mapping[str, Any]) -> int:
    return sum(int(posting["signed_amount"]) for posting in record.get("postings") or [])


def _wallet_identity(record: Mapping[str, Any]) -> tuple[str, str]:
    cash = [
        posting
        for posting in record.get("postings") or []
        if posting.get("account_class") == "cash"
    ]
    wallets = {str(posting["wallet_id"]) for posting in cash if posting.get("wallet_id")}
    units = {
        str(posting["business_unit_id"])
        for posting in cash
        if posting.get("business_unit_id")
    }
    if len(wallets) != 1 or len(units) != 1:
        raise RuntimeError("legacy inflow fee repair requires one cash wallet and business unit")
    return next(iter(wallets)), next(iter(units))


def _validate_identity(record: Mapping[str, Any], target: Mapping[str, Any]) -> None:
    expected = {
        "project_id": str(target["project_id"]),
        "amount": int(target["amount"]),
        "admin_fee": int(target["admin_fee"]),
    }
    actual = {
        "project_id": str(record.get("project_id") or ""),
        "amount": int(record.get("amount") or 0),
        "admin_fee": int(record.get("admin_fee") or 0),
    }
    if actual != expected:
        raise RuntimeError(
            f"legacy inflow fee repair identity mismatch for {target['chain_id']}"
        )
    if record.get("scope") != "project" or record.get("transaction_type") != "inflow":
        raise RuntimeError("legacy inflow fee repair target is not a project inflow")
    if record.get("flow_class") != "external":
        raise RuntimeError("legacy inflow fee repair target is not an external flow")


def _replacement_payload(
    record: Mapping[str, Any], *, chain_id: str, reversal_id: str
) -> dict[str, Any]:
    wallet_id, business_unit_id = _wallet_identity(record)
    evidence = dict(record.get("evidence") or {})
    evidence.pop("reversal_reason", None)
    evidence.update(
        {
            "repair": "inflow_fee_cash_sign",
            "repair_version": REPAIR_VERSION,
            "reversed_transaction_id": chain_id,
            "reversal_id": reversal_id,
            "repair_reason": REPAIR_REASON,
        }
    )
    return {
        "idempotency_key": f"repair-inflow-fee:{REPAIR_VERSION}:repost:{chain_id}",
        "scope": "project",
        "project_id": str(record["project_id"]),
        "wallet_id": wallet_id,
        "business_unit_id": business_unit_id,
        "transaction_type": "inflow",
        "amount": int(record["amount"]),
        "admin_fee": int(record.get("admin_fee") or 0),
        "currency": "IDR",
        "category": record.get("category"),
        "description": record["description"],
        "occurred_at": record["occurred_at"],
        "source": record["source"],
        "source_reference": record.get("source_reference"),
        "evidence": evidence,
    }


def repair_target(
    service: CanonicalFinanceService,
    target: Mapping[str, Any],
    *,
    actor: Mapping[str, Any],
) -> dict[str, Any]:
    chain_id = str(target["chain_id"])
    state = service.get_transaction(chain_id)
    history = state["history"]
    if not history:
        raise RuntimeError(f"legacy inflow fee repair chain is empty: {chain_id}")
    latest = history[-1]
    _validate_identity(latest, target)

    canonical_cash = int(target["amount"]) - int(target["admin_fee"])
    legacy_cash = int(target["amount"]) + int(target["admin_fee"])
    status = str(latest["status"])

    if status == "reversal":
        if (latest.get("evidence") or {}).get("reversal_reason") != REPAIR_REASON:
            raise RuntimeError(f"finance chain was reversed for another reason: {chain_id}")
        reversal_record = latest
        action = "resumed"
    else:
        current_cash = _cash_total(latest)
        if current_cash == canonical_cash:
            return {
                "chain_id": chain_id,
                "project_name": target["project_name"],
                "action": "already_canonical",
                "cash": current_cash,
            }
        if current_cash != legacy_cash or _posting_total(latest) != 0:
            raise RuntimeError(f"unexpected legacy posting shape: {chain_id}")
        reversed_result = service.reverse_transaction(
            chain_id,
            {
                "idempotency_key": f"repair-inflow-fee:{REPAIR_VERSION}:reverse:{chain_id}",
                "expected_version": int(latest["version"]),
                "reason": REPAIR_REASON,
            },
            actor=actor,
        )
        reversal_record = reversed_result["transaction"]
        action = "repaired"

    created = service.create_transaction(
        _replacement_payload(
            reversal_record,
            chain_id=chain_id,
            reversal_id=str(reversal_record["id"]),
        ),
        actor=actor,
    )
    replacement = created["transaction"]
    if _cash_total(replacement) != canonical_cash or _posting_total(replacement) != 0:
        raise RuntimeError(f"canonical replacement verification failed: {chain_id}")
    if len(replacement.get("postings") or []) != 4:
        raise RuntimeError(f"canonical replacement posting count failed: {chain_id}")

    readback = service.get_transaction(chain_id)
    if not readback["reversed"] or readback["effective"] is not None:
        raise RuntimeError(f"legacy chain reversal readback failed: {chain_id}")

    return {
        "chain_id": chain_id,
        "project_name": target["project_name"],
        "action": action,
        "duplicate": bool(created.get("duplicate")),
        "reversal_id": str(reversal_record["id"]),
        "replacement_id": str(replacement["id"]),
        "cash": canonical_cash,
    }


def run_database_repair(dsn: str) -> dict[str, Any]:
    import psycopg

    actor = {
        "id": "repair:legacy-inflow-fee-v1",
        "role": "boss",
        "channel": "maintenance",
        "email": "naufalspurnomo@gmail.com",
    }
    lock_connection = psycopg.connect(dsn, autocommit=True)
    try:
        with lock_connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_lock(%s)", (REPAIR_LOCK_ID,))
            cursor.execute(
                "SELECT id::text, name FROM projects WHERE id = ANY(%s::uuid[])",
                ([target["project_id"] for target in TARGETS],),
            )
            projects = {str(row[0]): str(row[1]) for row in cursor.fetchall()}
        expected_projects = {
            str(target["project_id"]): str(target["project_name"])
            for target in TARGETS
        }
        if projects != expected_projects:
            raise RuntimeError("legacy inflow fee repair project allowlist mismatch")

        service = CanonicalFinanceService(PostgresFinancialTransactionRepository(dsn))
        results = [repair_target(service, target, actor=actor) for target in TARGETS]
        return {
            "status": "ok",
            "repair": "inflow_fee_cash_sign",
            "version": REPAIR_VERSION,
            "results": results,
        }
    finally:
        try:
            with lock_connection.cursor() as cursor:
                cursor.execute("SELECT pg_advisory_unlock(%s)", (REPAIR_LOCK_ID,))
        finally:
            lock_connection.close()


def run_if_enabled() -> dict[str, Any]:
    if not _enabled("FINANCE_REPAIR_INFLOW_FEE_AUTORUN"):
        return {"status": "disabled", "repair": "inflow_fee_cash_sign"}
    # The image is also exercised against disposable CI databases. Koyeb injects
    # KOYEB_GIT_SHA; its absence makes the one-time production repair a no-op.
    if not str(os.getenv("KOYEB_GIT_SHA") or "").strip():
        return {"status": "non_koyeb_noop", "repair": "inflow_fee_cash_sign"}
    dsn = _dsn()
    if not dsn:
        raise RuntimeError("inflow fee repair requires a database DSN")
    release = str(os.getenv("KOYEB_GIT_SHA") or os.getenv("RELEASE_SHA") or "").strip()
    if _RELEASE_SHA_PATTERN.fullmatch(release) is None:
        raise RuntimeError("inflow fee repair requires a 40-character lowercase release SHA")
    result = run_database_repair(dsn)
    print(json.dumps(result, sort_keys=True, separators=(",", ":")), flush=True)
    return result
