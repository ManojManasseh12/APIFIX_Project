"""Per-chat Ask settings: which connector groups are switched on.

The Ask panel used to keep this in the browser only, which meant a chat
restored on another device silently fell back to the defaults. This store
makes the choice follow the conversation:

    user_id, session_id, enabled_tools, created_at, updated_at

``enabled_tools`` is a JSON array of connector group ids. Only the groups the
backend knows about are ever stored (the route validates them), and the same
list is still re-checked on every ``/api/ask`` call — this table is a
convenience, not a security boundary.
"""

from __future__ import annotations

import asyncio
import json
import logging
import sqlite3

from app.core.config import settings
from app.db import pg

logger = logging.getLogger(__name__)

_PG_TABLE = """
create table if not exists ask_sessions (
    user_id text not null,
    session_id text not null,
    enabled_tools jsonb not null default '[]'::jsonb,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    primary key (user_id, session_id)
)
"""

_SQLITE_TABLE = """
create table if not exists ask_sessions (
    user_id text not null,
    session_id text not null,
    enabled_tools text not null,
    created_at real,
    updated_at real,
    primary key (user_id, session_id)
)
"""

_pg_ready = False


def uses_supabase() -> bool:
    """Same backend choice as the Ask history, so both live together."""
    return settings.database_url_configured


def _sqlite() -> sqlite3.Connection:
    settings.runs_db.parent.mkdir(parents=True, exist_ok=True)
    # One file for Ask data: turns and their per-chat settings.
    return sqlite3.connect(settings.runs_db.parent / "ask.sqlite3")


def _ensure_pg() -> None:
    global _pg_ready
    if _pg_ready:
        return
    with pg.connection() as connection:
        connection.execute(_PG_TABLE)
    _pg_ready = True


def _ensure_sqlite() -> None:
    with _sqlite() as connection:
        connection.execute(_SQLITE_TABLE)


def initialize() -> None:
    """Create the table on the configured backend (idempotent)."""
    if uses_supabase():
        _ensure_pg()
    else:
        _ensure_sqlite()


async def initialize_async() -> None:
    await asyncio.to_thread(initialize)


def _clean(tools: list[str] | None) -> list[str]:
    """Stable, de-duplicated list (the API order must not wobble)."""
    return sorted({str(tool) for tool in tools or () if tool})


def get(user_id: str, session_id: str) -> list[str] | None:
    """This chat's switches, or None when nothing has been saved yet.

    ``None`` is distinct from ``[]``: the client keeps its local defaults for
    a chat it has never configured, but an explicit "everything off" sticks.
    """
    if uses_supabase():
        _ensure_pg()
        with pg.connection() as conn:
            row = conn.execute(
                "select enabled_tools from ask_sessions "
                "where user_id = %s and session_id = %s",
                (user_id, session_id),
            ).fetchone()
        if not row:
            return None
        # jsonb arrives already parsed; tolerate older text values too.
        value = row[0]
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except ValueError:
                return []
        return _clean(value if isinstance(value, list) else [])

    _ensure_sqlite()
    with _sqlite() as conn:
        row = conn.execute(
            "select enabled_tools from ask_sessions "
            "where user_id = ? and session_id = ?",
            (user_id, session_id),
        ).fetchone()
    if not row:
        return None
    try:
        value = json.loads(row[0] or "[]")
    except ValueError:
        return []
    return _clean(value if isinstance(value, list) else [])


def save(user_id: str, session_id: str, tools: list[str]) -> list[str]:
    """Upsert this chat's switches and return the normalised list."""
    cleaned = _clean(tools)

    if uses_supabase():
        _ensure_pg()
        with pg.connection() as conn:
            conn.execute(
                """
                insert into ask_sessions (
                    user_id, session_id, enabled_tools, created_at, updated_at
                ) values (%s, %s, %s::jsonb, now(), now())
                on conflict (user_id, session_id) do update set
                    enabled_tools = excluded.enabled_tools,
                    updated_at = now()
                """,
                (user_id, session_id, json.dumps(cleaned)),
            )
        return cleaned

    _ensure_sqlite()
    with _sqlite() as conn:
        conn.execute(
            """
            insert into ask_sessions (
                user_id, session_id, enabled_tools, created_at, updated_at
            ) values (?, ?, ?, strftime('%s','now'), strftime('%s','now'))
            on conflict (user_id, session_id) do update set
                enabled_tools = excluded.enabled_tools,
                updated_at = strftime('%s','now')
            """,
            (user_id, session_id, json.dumps(cleaned)),
        )
    return cleaned
