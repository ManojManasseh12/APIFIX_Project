"""Ask API chat history.

Every answered Ask turn (RAG or tool) is persisted here, mirroring how
diagnosis runs are stored in app/db/runs.py: Supabase Postgres when
DATABASE_URL is configured, with a local SQLite file (data/ask.sqlite3)
as the offline fallback. Both stores keep the same columns.
"""

import asyncio
import json
import logging
import sqlite3
import time
from typing import Any

from app.core.config import settings
from app.db import pg

logger = logging.getLogger(__name__)

_PG_TABLE = """
create table if not exists ask_turns (
    turn_id text primary key,
    created_at timestamptz not null default now(),
    user_id text,
    session_id text,
    question text,
    answer text,
    provider text,
    tool text,
    tool_label text,
    citations jsonb not null default '[]'::jsonb,
    title text
)
"""

_SQLITE_TABLE = """
create table if not exists ask_turns (
    turn_id text primary key,
    created_at real,
    user_id text,
    session_id text,
    question text,
    answer text,
    provider text,
    tool text,
    tool_label text,
    citations text,
    title text
)
"""

# Titles are the first question, trimmed to a size that fits a sidebar row.
_TITLE_MAX = 80


def default_title(question: str | None) -> str:
    """A readable default chat title from the first question."""
    text = " ".join((question or "").split())
    if len(text) <= _TITLE_MAX:
        return text
    return text[: _TITLE_MAX - 1].rstrip() + "…"

_pg_ready = False


def uses_supabase() -> bool:
    """True when Ask history is (or will be) stored in Supabase Postgres."""
    return settings.database_url_configured


def _get_sqlite_connection() -> sqlite3.Connection:
    settings.runs_db.parent.mkdir(parents=True, exist_ok=True)
    sqlite_path = settings.runs_db.parent / "ask.sqlite3"
    return sqlite3.connect(sqlite_path)


def _ensure_pg_table() -> None:
    global _pg_ready
    if _pg_ready:
        return

    with pg.connection() as connection:
        connection.execute(_PG_TABLE)
        # Tables created before authentication keep working: they gain the
        # column here, existing rows stay NULL (= legacy/pre-auth data).
        connection.execute(
            "alter table ask_turns add column if not exists user_id text"
        )
        connection.execute("alter table ask_turns add column if not exists title text")
        # Older deployments predate per-chat grouping; add the column instead
        # of failing every insert/select that now names it.
        connection.execute(
            "alter table ask_turns add column if not exists session_id text"
        )
    _pg_ready = True


def _ensure_sqlite_columns() -> None:
    with _get_sqlite_connection() as connection:
        connection.execute(_SQLITE_TABLE)
        names = {
            row[1]
            for row in connection.execute("pragma table_info(ask_turns)").fetchall()
        }
        if "user_id" not in names:
            connection.execute("alter table ask_turns add column user_id text")
        if "title" not in names:
            connection.execute("alter table ask_turns add column title text")
        if "session_id" not in names:
            connection.execute("alter table ask_turns add column session_id text")


def _user_filter(user_id: str | None) -> str:
    """WHERE fragment scoping turns to one user (strict, no NULL leak)."""
    return "where user_id = ?" if user_id else ""


def _backfill_legacy_owner() -> None:
    """Assign pre-auth turns (user_id NULL) to the configured owner, once."""
    owner = settings.legacy_owner_id.strip()
    if not owner:
        return
    try:
        if uses_supabase():
            with pg.connection() as conn:
                conn.execute(
                    "update ask_turns set user_id = %s where user_id is null",
                    (owner,),
                )
        else:
            _ensure_sqlite_columns()
            with _get_sqlite_connection() as conn:
                conn.execute(
                    "update ask_turns set user_id = ? where user_id is null",
                    (owner,),
                )
    except Exception:
        logger.warning("Could not backfill legacy Ask owner", exc_info=True)


def _save_sqlite(turn: dict[str, Any]) -> None:
    _ensure_sqlite_columns()
    with _get_sqlite_connection() as connection:
        connection.execute(
            """
            insert or replace into ask_turns (
                turn_id, created_at, user_id, session_id, question, answer,
                provider, tool, tool_label, citations, title
            ) values (?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                turn["turn_id"],
                time.time(),
                turn.get("user_id"),
                turn.get("session_id"),
                turn.get("question"),
                turn.get("answer"),
                turn.get("provider"),
                turn.get("tool"),
                turn.get("tool_label"),
                json.dumps(turn.get("citations", [])),
                turn.get("title") or default_title(turn.get("question")),
            ),
        )


def _save_supabase(turn: dict[str, Any]) -> None:
    _ensure_pg_table()
    with pg.connection() as connection:
        connection.execute(
            """
            insert into ask_turns (
                turn_id, user_id, session_id, question, answer,
                provider, tool, tool_label, citations, title
            ) values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            on conflict (turn_id) do update set
                user_id = excluded.user_id,
                session_id = excluded.session_id,
                question = excluded.question,
                answer = excluded.answer,
                provider = excluded.provider,
                tool = excluded.tool,
                tool_label = excluded.tool_label,
                citations = excluded.citations,
                title = excluded.title
            """,
            (
                turn["turn_id"],
                turn.get("user_id"),
                turn.get("session_id"),
                turn.get("question"),
                turn.get("answer"),
                turn.get("provider"),
                turn.get("tool"),
                turn.get("tool_label"),
                json.dumps(turn.get("citations", [])),
                turn.get("title") or default_title(turn.get("question")),
            ),
        )


def save(turn: dict[str, Any]) -> None:
    """Persist one Ask turn. Never raises: a history failure must not
    break an already-streamed answer."""
    try:
        backend = "supabase" if uses_supabase() else "sqlite"
        if backend == "supabase":
            _save_supabase(turn)
        else:
            _save_sqlite(turn)
    except Exception:
        logger.warning(
            "Could not save Ask history; continuing without it", exc_info=True
        )


def _parse_citations(raw: Any) -> list[dict[str, Any]]:
    """Citations out of the stored column.

    psycopg parses ``jsonb`` into a Python list already; SQLite stores a
    JSON string. Accept both so the Supabase read path cannot raise
    ``TypeError: the JSON object must be str`` (which previously made
    /api/ask/history silently return [] on the cloud backend).
    """
    if not raw:
        return []
    if isinstance(raw, (list, tuple)):
        return list(raw)
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, list) else []
    except (TypeError, ValueError):
        return []


def list_turns(limit: int = 10, user_id: str | None = None) -> list[dict[str, Any]]:
    """Recent Ask turns (newest first) for the Ask history panel.

    ``user_id`` scopes the list to one authenticated user; None returns
    everything (used when authentication is disabled).
    """
    try:
        if uses_supabase():
            where = "where user_id = %s" if user_id else ""
            with pg.connection() as conn:
                rows = conn.execute(
                    f"""
                    select turn_id, created_at, question, answer, provider, tool, tool_label, citations, title, session_id
                    from ask_turns {where} order by created_at desc limit %s
                    """,
                    ((user_id, limit) if user_id else (limit,)),
                ).fetchall()
            created_ats = [row[1].isoformat() for row in rows]
        else:
            from datetime import datetime, timezone

            _ensure_sqlite_columns()
            with _get_sqlite_connection() as conn:
                rows = conn.execute(
                    f"""
                    select turn_id, created_at, question, answer, provider, tool, tool_label, citations, title, session_id
                    from ask_turns {_user_filter(user_id)} order by created_at desc limit ?
                    """,
                    ((user_id, limit) if user_id else (limit,)),
                ).fetchall()
            # SQLite keeps seconds-since-epoch; normalise to ISO like Postgres.
            created_ats = [
                datetime.fromtimestamp(row[1], tz=timezone.utc).isoformat()
                if isinstance(row[1], (int, float))
                else str(row[1])
                for row in rows
            ]

        return [
            {
                "turn_id": row[0],
                "created_at": created_ats[index],
                "question": row[2],
                "answer": row[3],
                "provider": row[4],
                "tool": row[5],
                "tool_label": row[6],
                "citations": _parse_citations(row[7]),
                "title": row[8] or default_title(row[2]),
                # Lets the Ask panel keep per-chat tool settings across reloads.
                "session_id": row[9],
            }
            for index, row in enumerate(rows)
        ]
    except Exception:
        logger.warning("Could not read Ask history", exc_info=True)
        return []


def _owner_clause(user_id: str | None, placeholder: str) -> tuple[str, tuple]:
    """WHERE suffix + params that scope a mutation to its owner.

    With auth on, only the signed-in user's own turns can be changed; legacy
    rows with a NULL user_id are not mutable by everyone.
    """
    if user_id:
        return f" and user_id = {placeholder}", (user_id,)
    return "", ()


def rename_turn(turn_id: str, title: str, user_id: str | None = None) -> bool:
    """Rename one saved turn. Returns False when it does not exist for this user."""
    title = default_title(title)
    try:
        if uses_supabase():
            _ensure_pg_table()
            suffix, owner_params = _owner_clause(user_id, "%s")
            with pg.connection() as conn:
                result = conn.execute(
                    f"update ask_turns set title = %s where turn_id = %s{suffix}",
                    (title, turn_id, *owner_params),
                )
                return result.rowcount > 0

        _ensure_sqlite_columns()
        suffix, owner_params = _owner_clause(user_id, "?")
        with _get_sqlite_connection() as conn:
            cursor = conn.execute(
                f"update ask_turns set title = ? where turn_id = ?{suffix}",
                (title, turn_id, *owner_params),
            )
            return cursor.rowcount > 0
    except Exception:
        logger.warning("Could not rename Ask history turn", exc_info=True)
        return False


def delete_turn(turn_id: str, user_id: str | None = None) -> bool:
    """Delete one saved turn from the database. Scoped to its owner."""
    try:
        if uses_supabase():
            _ensure_pg_table()
            suffix, owner_params = _owner_clause(user_id, "%s")
            with pg.connection() as conn:
                result = conn.execute(
                    f"delete from ask_turns where turn_id = %s{suffix}",
                    (turn_id, *owner_params),
                )
                return result.rowcount > 0

        _ensure_sqlite_columns()
        suffix, owner_params = _owner_clause(user_id, "?")
        with _get_sqlite_connection() as conn:
            cursor = conn.execute(
                f"delete from ask_turns where turn_id = ?{suffix}",
                (turn_id, *owner_params),
            )
            return cursor.rowcount > 0
    except Exception:
        logger.warning("Could not delete Ask history turn", exc_info=True)
        return False


def initialize() -> None:
    """Create the Ask history table on the configured backend (idempotent)."""
    if uses_supabase():
        _ensure_pg_table()
    else:
        _ensure_sqlite_columns()
    _backfill_legacy_owner()


async def initialize_async() -> None:
    await asyncio.to_thread(initialize)
