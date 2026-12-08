#!/usr/bin/env python3
"""Detect and repair legacy inflow transactions whose cash posting added the admin fee.

Canonical rule (services/canonical_finance.py `_postings` and
services/canonical_dashboard_snapshot.py): for every effective transaction the cash
posting must equal

    inflow : amount - admin_fee        (fee/potongan mengurangi kas masuk)
    outflow: -(amount + admin_fee)     (fee menambah kas keluar)

A small set of historical revisions (created before the fee rule was finalised)
posted `amount + admin_fee` for inflow. Those rows keep the project cash-detail gate
red because the posting audit can never reconcile.

financial_postings is immutable (trigger `reject_financial_immutable_mutation`), and
`correct_transaction` refuses payloads that do not change a business field, so the
only lawful repair is reverse + re-post through CanonicalFinanceService.

Usage:
    # 1. detect only, from the live dashboard snapshot (no database needed)
    python3 scripts/repair_inflow_fee_cash_postings.py \
        --snapshot-url https://<host>/api/dashboard/v1/snapshot \
        --proxy-token-file /path/to/token

    # 2. detect against the database (no writes)
    STATE_DATABASE_URL=postgresql://... python3 scripts/repair_inflow_fee_cash_postings.py

    # 3. apply (reverse + re-post), requires explicit confirmation flag
    STATE_DATABASE_URL=postgresql://... python3 scripts/repair_inflow_fee_cash_postings.py \
        --apply --yes --actor naufal --reason "koreksi tanda biaya admin pada kas masuk"
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.parse
import urllib.request
import uuid
from typing import Any, Iterable

INFLOW_LABEL = "Pemasukan"

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)


def _dsn() -> str:
    return str(os.getenv("STATE_DATABASE_URL") or os.getenv("DATABASE_URL") or "").strip()


def _load_snapshot(url: str, token: str) -> dict[str, Any]:
    scheme = urllib.parse.urlsplit(url).scheme.lower()
    if scheme != "https":
        raise SystemExit(f"snapshot-url must be https, got {scheme or 'none'}")
    request = urllib.request.Request(url, headers={"X-Hollawall-Proxy-Token": token})
    with urllib.request.urlopen(request, timeout=120) as response:  # nosec B310 -- https enforced above
        return json.load(response)


def detect_from_snapshot(snapshot: dict[str, Any]) -> list[dict[str, Any]]:
    """Return inflow rows whose cash posting equals amount + admin_fee."""
    projects = {str(p["project_id"]): p for p in snapshot.get("project_summaries") or []}
    findings: list[dict[str, Any]] = []
    for row in snapshot.get("transactions") or []:
        if row.get("transaction_type") != INFLOW_LABEL:
            continue
        fee = int(row.get("admin_fee") or 0)
        if fee <= 0:
            continue
        amount = int(row.get("amount") or 0)
        project = projects.get(str(row.get("project_id")), {})
        finding = {
            "project_id": row.get("project_id"),
            "project_name": project.get("name"),
            "transaction_id": row.get("canonical_transaction_id"),
            "transaction_version": row.get("transaction_version"),
            "amount": amount,
            "admin_fee": fee,
            "posted_cash_expected": amount - fee,
            "posted_cash_legacy": amount + fee,
            "drift": 2 * fee,
            "reconciled": bool(project.get("cash_postings_reconciled")),
        }
        findings.append(finding)
    return findings


def detect_from_database(dsn: str) -> list[dict[str, Any]]:
    """Return effective inflow records whose stored cash posting is amount + admin_fee."""
    import psycopg

    query = """
        WITH latest AS (
            SELECT DISTINCT ON (COALESCE(reversal_of_id, revision_of_id, id))
                   COALESCE(reversal_of_id, revision_of_id, id) AS chain_id,
                   id, version, status
              FROM financial_transactions
             ORDER BY COALESCE(reversal_of_id, revision_of_id, id), version DESC
        ), effective AS (
            SELECT l.chain_id, t.id, t.project_id, t.transaction_type, t.amount, t.admin_fee,
                   t.category, t.description, t.occurred_at, t.source, t.source_reference,
                   t.evidence, t.version, t.status
              FROM latest l JOIN financial_transactions t ON t.id = l.id
             WHERE l.status IN ('posted', 'correction')
        )
        SELECT e.chain_id, e.id, e.project_id, p.name, e.amount, e.admin_fee,
               (ARRAY_AGG(DISTINCT pst.wallet_id) FILTER (WHERE pst.account_class = 'cash'))[1] AS wallet_id,
               (ARRAY_AGG(DISTINCT pst.business_unit_id) FILTER (WHERE pst.account_class = 'cash'))[1] AS business_unit_id,
               e.category, e.description,
               e.occurred_at, e.source, e.source_reference, e.evidence, e.version,
               COALESCE(SUM(pst.signed_amount) FILTER (WHERE pst.account_class = 'cash'), 0)
          FROM effective e
          LEFT JOIN projects p ON p.id = e.project_id
          LEFT JOIN financial_postings pst ON pst.transaction_id = e.id
         WHERE e.transaction_type = 'inflow' AND e.admin_fee > 0
         GROUP BY e.chain_id, e.id, e.project_id, p.name, e.amount, e.admin_fee,
                  e.category, e.description,
                  e.occurred_at, e.source, e.source_reference, e.evidence, e.version
        HAVING COALESCE(SUM(pst.signed_amount) FILTER (WHERE pst.account_class = 'cash'), 0)
               = e.amount + e.admin_fee
    """
    findings: list[dict[str, Any]] = []
    with psycopg.connect(dsn) as connection, connection.cursor() as cursor:
        cursor.execute(query)
        columns = [column.name for column in cursor.description]
        for raw in cursor.fetchall():
            record = dict(zip(columns, raw))
            findings.append(
                {
                    "project_id": str(record["project_id"]) if record["project_id"] else None,
                    "project_name": record["name"],
                    "transaction_id": str(record["chain_id"]),
                    "record_id": str(record["id"]),
                    "transaction_version": int(record["version"]),
                    "amount": int(record["amount"]),
                    "admin_fee": int(record["admin_fee"]),
                    "posted_cash_expected": int(record["amount"]) - int(record["admin_fee"]),
                    "posted_cash_legacy": int(record["amount"]) + int(record["admin_fee"]),
                    "drift": 2 * int(record["admin_fee"]),
                    "business_fields": {
                        "scope": "project",
                        "project_id": str(record["project_id"]),
                        "wallet_id": str(record["wallet_id"]),
                        "business_unit_id": str(record["business_unit_id"]),
                        "transaction_type": "inflow",
                        "amount": int(record["amount"]),
                        "admin_fee": int(record["admin_fee"]),
                        "currency": "IDR",
                        "category": record["category"],
                        "description": record["description"],
                        "occurred_at": record["occurred_at"].isoformat(),
                        "source": record["source"],
                        "source_reference": record["source_reference"],
                        "evidence": record["evidence"] or {},
                    },
                }
            )
    return findings


def _actor(name: str) -> dict[str, Any]:
    return {"id": f"repair:{name}", "role": "boss", "channel": "maintenance"}


def apply_repairs(
    dsn: str, findings: Iterable[dict[str, Any]], *, actor_name: str, reason: str
) -> list[dict[str, Any]]:
    from services.canonical_finance import CanonicalFinanceService
    from services.financial_transaction_repository import (
        PostgresFinancialTransactionRepository,
    )

    service = CanonicalFinanceService(PostgresFinancialTransactionRepository(dsn))
    actor = _actor(actor_name)
    results: list[dict[str, Any]] = []
    for finding in findings:
        chain = finding["transaction_id"]
        reversal = service.reverse_transaction(
            chain,
            {
                "idempotency_key": f"repair-inflow-fee-reverse:{chain}",
                "expected_version": finding["transaction_version"],
                "reason": reason,
            },
            actor=actor,
        )
        reversal_record = reversal.get("transaction") if isinstance(reversal.get("transaction"), dict) else reversal
        payload = dict(finding["business_fields"])
        payload["idempotency_key"] = f"repair-inflow-fee-repost:{chain}"
        payload["evidence"] = {
            **payload.get("evidence", {}),
            "repair": "inflow_fee_cash_sign",
            "reversed_transaction_id": chain,
            "reversal_id": reversal_record["id"],
            "repair_reason": reason,
        }
        created = service.create_transaction(payload, actor=actor)
        reposted = created.get("transaction") if isinstance(created.get("transaction"), dict) else created
        results.append(
            {
                "chain_id": chain,
                "reversal_id": reversal_record["id"],
                "reposted_id": reposted["id"],
                "reposted_cash": sum(
                    posting["signed_amount"]
                    for posting in reposted["postings"]
                    if posting["account_class"] == "cash"
                ),
            }
        )
    return results


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot-url", help="dashboard snapshot endpoint for detect-only mode")
    parser.add_argument("--proxy-token-file", help="file holding X-Hollawall-Proxy-Token")
    parser.add_argument("--apply", action="store_true", help="perform reverse + re-post")
    parser.add_argument("--yes", action="store_true", help="required together with --apply")
    parser.add_argument("--actor", default="maintenance", help="actor label for ledger records")
    parser.add_argument(
        "--reason", default="koreksi tanda biaya admin pada kas masuk", help="ledger reason"
    )
    args = parser.parse_args(argv)

    dsn = _dsn()
    if args.snapshot_url:
        token = ""
        if args.proxy_token_file:
            with open(args.proxy_token_file, encoding="utf-8") as handle:
                token = handle.read().strip()
        findings = detect_from_snapshot(_load_snapshot(args.snapshot_url, token))
        source = "snapshot"
    else:
        if not dsn:
            print("STATE_DATABASE_URL (or DATABASE_URL) is required", file=sys.stderr)
            return 2
        findings = detect_from_database(dsn)
        source = "database"

    print(json.dumps({"source": source, "count": len(findings), "findings": findings}, indent=2))

    if not args.apply:
        return 0
    if not args.yes:
        print("--apply requires --yes", file=sys.stderr)
        return 2
    if source != "database":
        print("--apply requires database mode (omit --snapshot-url)", file=sys.stderr)
        return 2
    if not findings:
        return 0
    results = apply_repairs(dsn, findings, actor_name=args.actor, reason=args.reason)
    print(json.dumps({"repaired": results}, indent=2))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main(sys.argv[1:]))
