"""Pure validation contract for dashboard transaction write requests.

No route bindings, I/O, network access, or production mutation belong here.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import date, datetime
import re
from typing import Any, NoReturn
from zoneinfo import ZoneInfo

from config.constants import OPERATIONAL_CATEGORIES
from config.wallets import DOMPET_COMPANIES

MAX_SAFE_INTEGER = 9_007_199_254_740_991
DASHBOARD_TIMEZONE = ZoneInfo("Asia/Jakarta")
DIRECTIONS = frozenset({"Pemasukan", "Pengeluaran"})
SCOPES = frozenset({"project", "office"})
FORMULA_PREFIXES = ("=", "+", "-", "@")

# These values come from the runtime Sheets configuration rather than a second
# dashboard-specific catalog.
WALLET_COMPANY_PAIRS = frozenset(
    (wallet, company)
    for wallet, companies in DOMPET_COMPANIES.items()
    for company in companies
)
PROJECT_EXPENSE_CATEGORIES = frozenset({"Operasional Project", "Bahan Alat", "Gaji", "Administrasi dan Pengiriman", "Lain-lain", "Bahan", "Konsumsi", "Bonus", "Akomodasi", "Alat"})
PROJECT_INCOME_CATEGORIES = frozenset({"DP", "DP 1", "DP 2", "Pelunasan"})
OFFICE_CATEGORIES = frozenset(OPERATIONAL_CATEGORIES)

REQUIRED_FIELDS = frozenset(
    {
        "idempotency_key",
        "date",
        "scope",
        "direction",
        "amount",
        "description",
        "wallet",
        "company",
        "category",
    }
)
OPTIONAL_FIELDS = frozenset({"project", "admin_fee", "purchased_by"})
TEXT_LIMITS = {
    "description": 200,
    "wallet": 100,
    "company": 100,
    "category": 100,
    "project": 100,
    "purchased_by": 100,
}


class TransactionValidationError(ValueError):
    """A request cannot be represented safely by the current ledger writers."""


@dataclass(frozen=True, slots=True)
class TransactionRequest:
    """Canonical immutable request accepted by the dashboard write boundary."""

    idempotency_key: str
    date: date
    scope: str
    direction: str
    amount: int
    description: str
    wallet: str
    company: str
    category: str
    project: str | None
    admin_fee: int = 0
    purchased_by: str | None = None


ProjectExists = Callable[[str], bool]


def _fail(field: str, reason: str) -> NoReturn:
    raise TransactionValidationError(f"{field}: {reason}")


def _validate_text(
    payload: Mapping[str, Any],
    field: str,
    *,
    limit: int | None = None,
) -> str:
    value = payload[field]
    if not isinstance(value, str):
        _fail(field, "must be a string")
    if value != value.strip():
        _fail(field, "must not have leading or trailing whitespace")
    maximum = limit if limit is not None else TEXT_LIMITS[field]
    if not 1 <= len(value) <= maximum:
        _fail(field, f"length must be 1..{maximum}")
    if field == "description" and value != " ".join(value.split()):
        _fail(field, "must use single spaces to preserve exact Sheet readback")
    if value.startswith(FORMULA_PREFIXES):
        _fail(field, "must not start with =, +, -, or @")
    if any(ord(character) < 32 or ord(character) == 127 for character in value):
        _fail(field, "must not contain control characters")
    return value


def _today_jakarta() -> date:
    return datetime.now(DASHBOARD_TIMEZONE).date()


def _validate_idempotency_key(value: Any) -> str:
    if not isinstance(value, str):
        _fail("idempotency_key", "must be a string")
    if not 16 <= len(value) <= 128:
        _fail("idempotency_key", "length must be 16..128")
    if value != value.strip() or any(character.isspace() for character in value):
        _fail("idempotency_key", "must be opaque printable text without whitespace")
    if not value.isprintable():
        _fail("idempotency_key", "must be opaque printable text without whitespace")
    return value


def _validate_date(value: Any, current_date: date) -> date:
    if not isinstance(value, str):
        _fail("date", "must be an ISO date string")
    try:
        request_date = date.fromisoformat(value)
    except ValueError:
        _fail("date", "must be a valid ISO date in YYYY-MM-DD format")
    if value != request_date.isoformat():
        _fail("date", "must use canonical ISO format YYYY-MM-DD")
    return request_date


def validate_transaction_request(
    payload: Mapping[str, Any],
    *,
    project_exists: ProjectExists,
    today: Callable[[], date] = _today_jakarta,
) -> TransactionRequest:
    """Validate one dashboard transaction request without performing any I/O.

    ``project_exists`` receives the canonical project string so callers can
    inject a preloaded catalog. It must not perform network I/O inside this
    validator.
    """

    if not isinstance(payload, Mapping):
        raise TransactionValidationError("request: must be an object")

    keys = frozenset(payload)
    unknown = sorted(keys - REQUIRED_FIELDS - OPTIONAL_FIELDS)
    if unknown:
        raise TransactionValidationError(f"unknown field(s): {', '.join(unknown)}")
    missing = sorted(REQUIRED_FIELDS - keys)
    if missing:
        raise TransactionValidationError(f"missing field(s): {', '.join(missing)}")

    idempotency_key = _validate_idempotency_key(payload["idempotency_key"])

    current_date = today()
    if not isinstance(current_date, date) or isinstance(current_date, datetime):
        raise TypeError("today must return datetime.date")
    request_date = _validate_date(payload["date"], current_date)

    scope = payload["scope"]
    if not isinstance(scope, str) or scope not in SCOPES:
        _fail("scope", "must be project or office")

    direction = payload["direction"]
    if not isinstance(direction, str) or direction not in DIRECTIONS:
        _fail("direction", "must be Pemasukan or Pengeluaran")
    if scope == "office" and direction != "Pengeluaran":
        _fail("direction", "office transactions must be Pengeluaran")

    amount = payload["amount"]
    if isinstance(amount, bool) or not isinstance(amount, int):
        _fail("amount", "must be an exact integer; booleans and decimals are not allowed")
    if not 1 <= amount <= MAX_SAFE_INTEGER:
        _fail("amount", f"must be between 1 and {MAX_SAFE_INTEGER}")

    admin_fee = payload.get("admin_fee", 0)
    if isinstance(admin_fee, bool) or not isinstance(admin_fee, int):
        _fail("admin_fee", "must be an exact integer; booleans and decimals are not allowed")
    if not 0 <= admin_fee <= MAX_SAFE_INTEGER:
        _fail("admin_fee", f"must be between 0 and {MAX_SAFE_INTEGER}")

    description = _validate_text(
        payload,
        "description",
        limit=150 if scope == "office" else TEXT_LIMITS["description"],
    )
    wallet = _validate_text(payload, "wallet")
    company = _validate_text(payload, "company")
    category = _validate_text(payload, "category")
    if (wallet, company) not in WALLET_COMPANY_PAIRS:
        _fail("wallet", "unknown wallet/company combination")

    project: str | None = None
    if scope == "project":
        if "project" not in payload:
            _fail("project", "is required for project scope")
        project = _validate_text(payload, "project")
        try:
            exists = project_exists(project)
        except Exception as exc:
            raise TransactionValidationError("project: existence validation failed") from exc
        if not isinstance(exists, bool):
            raise TypeError("project_exists must return bool")
        if not exists:
            _fail("project", "does not exist for wallet/company")
        allowed_categories = (
            PROJECT_INCOME_CATEGORIES
            if direction == "Pemasukan"
            else PROJECT_EXPENSE_CATEGORIES
        )
        is_tendon = direction == "Pemasukan" and re.fullmatch(r"Tendon [1-9][0-9]{0,2}", category) is not None
        if category not in allowed_categories and not is_tendon:
            _fail("category", "is not valid for this project transaction direction")
    else:
        if "project" in payload:
            _fail("project", "must be omitted for office scope")
        if category not in OFFICE_CATEGORIES:
            _fail("category", "is not an operational office expense category")

    purchased_by = None
    if "purchased_by" in payload:
        if scope != "project" or direction != "Pengeluaran" or category != "Bahan":
            _fail("purchased_by", "is only valid for Bahan project expenses")
        purchased_by = _validate_text(payload, "purchased_by")

    return TransactionRequest(
        idempotency_key=idempotency_key,
        date=request_date,
        scope=scope,
        direction=direction,
        amount=amount,
        admin_fee=admin_fee,
        description=description,
        wallet=wallet,
        company=company,
        category=category,
        project=project,
        purchased_by=purchased_by,
    )
