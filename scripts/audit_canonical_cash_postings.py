#!/usr/bin/env python3
"""Count effective cash postings that do not match amount and admin fee.

Supply a read-only-capable DSN using HOLLAWALL_AUDIT_DATABASE_URL. No records,
amounts, account names, or connection details are emitted.
"""
from __future__ import annotations

import json
import os
import sys

QUERY = """
WITH effective AS (
    SELECT t.id, t.transaction_type, t.amount, t.admin_fee
    FROM financial_transactions t
    WHERE t.status <> 'reversal'
      AND NOT EXISTS (
        SELECT 1 FROM financial_transactions next
        WHERE next.revision_of_id = t.id OR next.reversal_of_id = t.id
      )
), cash AS (
    SELECT e.id, e.transaction_type, e.amount, e.admin_fee,
           COUNT(p.id) AS cash_entries,
           COALESCE(SUM(p.signed_amount), 0) AS cash_effect
    FROM effective e
    LEFT JOIN financial_postings p ON p.transaction_id = e.id AND p.account_class = 'cash'
    GROUP BY e.id, e.transaction_type, e.amount, e.admin_fee
)
SELECT (SELECT authority FROM finance_authority_state WHERE singleton = TRUE),
       COUNT(*),
       COUNT(*) FILTER (WHERE cash_entries = 0),
       COUNT(*) FILTER (WHERE cash_entries > 0 AND transaction_type = 'inflow'
                        AND cash_effect <> amount - admin_fee),
       COUNT(*) FILTER (WHERE cash_entries > 0 AND transaction_type = 'outflow'
                        AND cash_effect <> -amount - admin_fee)
FROM cash
"""


def audit(connection):
    with connection.cursor() as cursor:
        cursor.execute(QUERY)
        authority, total, missing, inflow, outflow = cursor.fetchone()
    if authority not in {"postgresql", "google_sheets"}:
        raise ValueError("finance authority unavailable")
    return {
        "finance_authority": authority,
        "scope": "canonical_transactions_only",
        "effective_transactions": int(total),
        "missing_cash_postings": int(missing),
        "inflow_cash_mismatches": int(inflow),
        "outflow_cash_mismatches": int(outflow),
    }


def main() -> int:
    dsn = os.environ.get("HOLLAWALL_AUDIT_DATABASE_URL", "").strip()
    if not dsn:
        print(json.dumps({"error": "audit_database_url_not_configured"}))
        return 2
    try:
        import psycopg

        with psycopg.connect(dsn, connect_timeout=10) as connection:
            connection.read_only = True
            print(json.dumps(audit(connection), sort_keys=True))
    except Exception as exc:
        print(json.dumps({"error": "audit_database_unavailable", "exception_type": type(exc).__name__}))
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
