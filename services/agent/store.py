"""PostgreSQL persistence for the agent.

The tables are created on first use instead of through the canonical finance
migration ledger: that ledger refuses to start a release older than its newest
migration, so adding agent tables there would block a rollback of the dashboard.
"""

from __future__ import annotations

import json
import threading
import uuid
from collections.abc import Callable, Mapping
from typing import Any

ACTIVE = ("queued", "running", "executing")
LEASE_SECONDS = 200
RETENTION_DAYS = 180

_SCHEMA = """
CREATE TABLE IF NOT EXISTS agent_providers (
    id UUID PRIMARY KEY,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL UNIQUE,
    api_type TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_key_cipher TEXT,
    api_key_hint TEXT,
    model TEXT,
    models JSONB NOT NULL DEFAULT '[]'::jsonb,
    supports_tools BOOLEAN,
    checked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agent_settings (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    provider_id UUID REFERENCES agent_providers(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS agent_memories (
    id UUID PRIMARY KEY,
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agent_runs (
    id UUID PRIMARY KEY,
    conversation_id UUID NOT NULL,
    request_key TEXT NOT NULL UNIQUE,
    actor JSONB NOT NULL,
    prompt TEXT NOT NULL,
    status TEXT NOT NULL,
    state JSONB NOT NULL DEFAULT '{}'::jsonb,
    steps JSONB NOT NULL DEFAULT '[]'::jsonb,
    plan JSONB,
    files JSONB NOT NULL DEFAULT '[]'::jsonb,
    answer TEXT,
    error TEXT,
    model TEXT,
    lease_owner TEXT,
    lease_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_conversation ON agent_runs(conversation_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_runs_one_active
    ON agent_runs((TRUE)) WHERE status IN ('queued', 'running', 'executing');
CREATE TABLE IF NOT EXISTS agent_files (
    run_id UUID NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    content JSONB NOT NULL,
    PRIMARY KEY (run_id, position)
);
"""

_RUN_COLUMNS = (
    "id", "conversation_id", "actor", "prompt", "status", "state", "steps", "plan",
    "files", "answer", "error", "model", "created_at", "updated_at",
)
_RUN_SELECT = ", ".join(_RUN_COLUMNS)
_PROVIDER_COLUMNS = (
    "id", "name", "prefix", "api_type", "base_url", "api_key_cipher", "api_key_hint",
    "model", "models", "supports_tools", "checked_at",
)
_PROVIDER_SELECT = ", ".join(_PROVIDER_COLUMNS)


class AgentBusy(RuntimeError):
    """Another task is active; Koyeb Free runs one at a time."""


class AgentNotFound(LookupError):
    pass


class AgentConflict(RuntimeError):
    pass


def _dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)


def _row(columns: tuple[str, ...], row: Any) -> dict[str, Any]:
    result = dict(zip(columns, row))
    for key in ("id", "conversation_id"):
        if key in result:
            result[key] = str(result[key])
    for key in ("created_at", "updated_at", "checked_at"):
        if result.get(key) is not None:
            result[key] = result[key].isoformat()
    return result


class AgentStore:
    def __init__(self, dsn: str, *, connection_factory: Callable[..., Any] | None = None) -> None:
        self._dsn = dsn
        self._factory = connection_factory
        self._ready = False
        self._lock = threading.Lock()

    def _open(self):
        if self._factory is not None:
            return self._factory(self._dsn)
        import psycopg

        return psycopg.connect(self._dsn)

    def _connect(self):
        if not self._ready:
            with self._lock:
                if not self._ready:
                    with self._open() as connection, connection.cursor() as cursor:
                        # Two instances overlap during a deploy; serialize the DDL.
                        cursor.execute("SELECT pg_advisory_xact_lock(%s)", (0x484F4C4C4147,))
                        cursor.execute("SELECT to_regclass('agent_files') IS NOT NULL")
                        if not cursor.fetchone()[0]:
                            cursor.execute(_SCHEMA)
                    self._ready = True
        return self._open()

    # ---- providers -----------------------------------------------------
    def providers(self) -> list[dict[str, Any]]:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(f"SELECT {_PROVIDER_SELECT} FROM agent_providers ORDER BY created_at")  # nosec B608
            return [_row(_PROVIDER_COLUMNS, row) for row in cursor.fetchall()]

    def provider(self, provider_id: str) -> dict[str, Any]:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(f"SELECT {_PROVIDER_SELECT} FROM agent_providers WHERE id = %s", (provider_id,))  # nosec B608
            row = cursor.fetchone()
        if row is None:
            raise AgentNotFound("provider")
        return _row(_PROVIDER_COLUMNS, row)

    def active_provider(self) -> dict[str, Any] | None:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(
                f"SELECT {_PROVIDER_SELECT} FROM agent_providers "  # nosec B608
                "WHERE id = (SELECT provider_id FROM agent_settings)"
            )
            row = cursor.fetchone()
        return _row(_PROVIDER_COLUMNS, row) if row else None

    def save_provider(self, provider_id: str | None, values: Mapping[str, Any]) -> str:
        import psycopg

        fields = dict(values)
        for key in ("models",):
            if key in fields:
                fields[key] = _dump(fields[key])
        identity = provider_id or str(uuid.uuid4())
        try:
            with self._connect() as connection, connection.cursor() as cursor:
                if provider_id:
                    assignments = ", ".join(f"{key} = %s" for key in fields)
                    cursor.execute(
                        f"UPDATE agent_providers SET {assignments}, updated_at = now() WHERE id = %s",  # nosec B608
                        (*fields.values(), provider_id),
                    )
                    if cursor.rowcount != 1:
                        raise AgentNotFound("provider")
                else:
                    names = ", ".join(("id", *fields))
                    marks = ", ".join(["%s"] * (len(fields) + 1))
                    cursor.execute(
                        f"INSERT INTO agent_providers ({names}) VALUES ({marks})",  # nosec B608
                        (identity, *fields.values()),
                    )
        except psycopg.errors.UniqueViolation as exc:
            raise AgentConflict("prefix") from exc
        return identity

    def delete_provider(self, provider_id: str) -> None:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute("DELETE FROM agent_providers WHERE id = %s", (provider_id,))

    def activate_provider(self, provider_id: str) -> None:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO agent_settings(singleton, provider_id) VALUES (TRUE, %s) "
                "ON CONFLICT (singleton) DO UPDATE SET provider_id = EXCLUDED.provider_id",
                (provider_id,),
            )

    # ---- memories ------------------------------------------------------
    def memories(self) -> list[dict[str, Any]]:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute("SELECT id, content, created_at FROM agent_memories ORDER BY created_at LIMIT 100")
            return [_row(("id", "content", "created_at"), row) for row in cursor.fetchall()]

    def remember(self, content: str) -> str:
        identity = str(uuid.uuid4())
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute("SELECT count(*) FROM agent_memories")
            if cursor.fetchone()[0] >= 100:
                raise AgentConflict("memories")
            cursor.execute("INSERT INTO agent_memories(id, content) VALUES (%s, %s)", (identity, content))
        return identity

    def forget(self, memory_id: str) -> bool:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute("DELETE FROM agent_memories WHERE id = %s", (memory_id,))
            return cursor.rowcount == 1

    # ---- conversations and runs ---------------------------------------
    def conversations(self, limit: int = 40) -> list[dict[str, Any]]:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(
                """
                SELECT conversation_id, (array_agg(left(prompt, 90) ORDER BY created_at))[1],
                       max(updated_at)
                FROM agent_runs GROUP BY conversation_id ORDER BY max(updated_at) DESC LIMIT %s
                """,
                (limit,),
            )
            return [
                {"id": str(row[0]), "title": row[1], "updated_at": row[2].isoformat()}
                for row in cursor.fetchall()
            ]

    def delete_conversation(self, conversation_id: str) -> None:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT 1 FROM agent_runs WHERE conversation_id = %s AND status = ANY(%s)",
                (conversation_id, list(ACTIVE)),
            )
            if cursor.fetchone():
                raise AgentBusy("active")
            cursor.execute("DELETE FROM agent_runs WHERE conversation_id = %s", (conversation_id,))

    def runs(self, conversation_id: str, limit: int = 60) -> list[dict[str, Any]]:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(
                f"SELECT {_RUN_SELECT} FROM agent_runs WHERE conversation_id = %s "  # nosec B608
                "ORDER BY created_at DESC LIMIT %s",
                (conversation_id, limit),
            )
            return [_row(_RUN_COLUMNS, row) for row in reversed(cursor.fetchall())]

    def run(self, run_id: str) -> dict[str, Any]:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(f"SELECT {_RUN_SELECT} FROM agent_runs WHERE id = %s", (run_id,))  # nosec B608
            row = cursor.fetchone()
        if row is None:
            raise AgentNotFound("run")
        return _row(_RUN_COLUMNS, row)

    def active_run(self) -> dict[str, Any] | None:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT id, conversation_id, lease_until IS NULL OR lease_until < now() "
                "FROM agent_runs WHERE status = ANY(%s)",
                (list(ACTIVE),),
            )
            row = cursor.fetchone()
        return {"id": str(row[0]), "conversation_id": str(row[1]), "stale": bool(row[2])} if row else None

    def start_run(self, *, conversation_id: str, prompt: str, actor: Mapping[str, Any], request_key: str) -> str:
        """Queue one run. An unanswered plan in the same conversation is replaced."""
        import psycopg

        run_id = str(uuid.uuid4())
        try:
            with self._connect() as connection, connection.cursor() as cursor:
                cursor.execute("SELECT id FROM agent_runs WHERE request_key = %s", (request_key,))
                existing = cursor.fetchone()
                if existing:
                    return str(existing[0])
                cursor.execute(
                    """
                    UPDATE agent_runs SET status = 'done', updated_at = now(),
                           plan = jsonb_set(plan, '{status}', '"diganti"')
                    WHERE conversation_id = %s AND status = 'awaiting'
                    """,
                    (conversation_id,),
                )
                cursor.execute(
                    "DELETE FROM agent_runs WHERE updated_at < now() - make_interval(days => %s) "
                    "AND NOT status = ANY(%s)",
                    (RETENTION_DAYS, list(ACTIVE)),
                )
                cursor.execute(
                    "INSERT INTO agent_runs(id, conversation_id, request_key, actor, prompt, status) "
                    "VALUES (%s, %s, %s, %s, %s, 'queued')",
                    (run_id, conversation_id, request_key, _dump(actor), prompt),
                )
        except psycopg.errors.UniqueViolation as exc:
            if "request_key" in str(exc.diag.constraint_name):
                return self.start_run(
                    conversation_id=conversation_id, prompt=prompt, actor=actor, request_key=request_key
                )
            raise AgentBusy("active") from exc
        return run_id

    def claim(self, owner: str) -> dict[str, Any] | None:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(
                f"""
                UPDATE agent_runs SET lease_owner = %s, updated_at = now(),
                       lease_until = now() + make_interval(secs => %s)
                WHERE status = ANY(%s)
                  AND (lease_owner = %s OR lease_until IS NULL OR lease_until < now())
                RETURNING {_RUN_SELECT}
                """,  # nosec B608
                (owner, LEASE_SECONDS, list(ACTIVE), owner),
            )
            row = cursor.fetchone()
        return _row(_RUN_COLUMNS, row) if row else None

    def save(self, run: Mapping[str, Any], owner: str, *, expected: str) -> bool:
        """Persist one step. False means the run was stopped or taken over meanwhile."""
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(
                """
                UPDATE agent_runs SET status = %s, state = %s, steps = %s, plan = %s, files = %s,
                       answer = %s, error = %s, model = %s, updated_at = now(),
                       lease_until = CASE WHEN %s THEN now() + make_interval(secs => %s) END,
                       lease_owner = CASE WHEN %s THEN lease_owner END
                WHERE id = %s AND lease_owner = %s AND status = %s
                """,
                (
                    run["status"], _dump(run["state"]), _dump(run["steps"]),
                    _dump(run["plan"]) if run["plan"] is not None else None,
                    _dump(run["files"]), run["answer"], run["error"], run["model"],
                    run["status"] in ACTIVE, LEASE_SECONDS, run["status"] in ACTIVE,
                    run["id"], owner, expected,
                ),
            )
            return cursor.rowcount == 1

    def transition(self, run_id: str, *, allowed: tuple[str, ...], change: Callable[[dict[str, Any]], None]) -> dict[str, Any]:
        """Apply an admin decision (confirm, cancel, stop, retry) under a row lock."""
        import psycopg

        try:
            with self._connect() as connection, connection.cursor() as cursor:
                cursor.execute(f"SELECT {_RUN_SELECT} FROM agent_runs WHERE id = %s FOR UPDATE", (run_id,))  # nosec B608
                row = cursor.fetchone()
                if row is None:
                    raise AgentNotFound("run")
                run = _row(_RUN_COLUMNS, row)
                if run["status"] not in allowed:
                    raise AgentConflict(run["status"])
                change(run)
                cursor.execute(
                    "UPDATE agent_runs SET status = %s, state = %s, plan = %s, answer = %s, error = %s, "
                    "actor = %s, lease_owner = CASE WHEN %s THEN lease_owner END, "
                    "lease_until = CASE WHEN %s THEN lease_until END, updated_at = now() WHERE id = %s",
                    (
                        run["status"], _dump(run["state"]),
                        _dump(run["plan"]) if run["plan"] is not None else None,
                        run["answer"], run["error"], _dump(run["actor"]),
                        run["status"] == "executing", run["status"] == "executing", run_id,
                    ),
                )
        except psycopg.errors.UniqueViolation as exc:
            raise AgentBusy("active") from exc
        return run

    # ---- files ---------------------------------------------------------
    def save_file(self, run_id: str, position: int, content: Mapping[str, Any]) -> None:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(
                "INSERT INTO agent_files(run_id, position, content) VALUES (%s, %s, %s) "
                "ON CONFLICT (run_id, position) DO UPDATE SET content = EXCLUDED.content",
                (run_id, position, _dump(content)),
            )

    def file(self, run_id: str, position: int) -> dict[str, Any]:
        with self._connect() as connection, connection.cursor() as cursor:
            cursor.execute(
                "SELECT content FROM agent_files WHERE run_id = %s AND position = %s", (run_id, position)
            )
            row = cursor.fetchone()
        if row is None:
            raise AgentNotFound("file")
        return row[0]
