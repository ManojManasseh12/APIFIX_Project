"""Ask history persistence (ask_turns table, SQLite path)."""

import json

from app.core.config import settings
from app.db import ask_chats
from app.db.ask_chats import _parse_citations


def test_parse_citations_accepts_list_json_string_and_garbage():
    """psycopg parses jsonb into a Python list already; SQLite stores text.
    The Supabase read path must not raise on the already-parsed shape."""
    citation = {"chunk_id": "mdn:422", "source_url": "https://x", "source_title": "MDN"}
    assert _parse_citations([citation]) == [citation]
    assert _parse_citations(json.dumps([citation])) == [citation]
    assert _parse_citations(None) == []
    assert _parse_citations("") == []
    assert _parse_citations("not json") == []


def test_ask_history_roundtrip(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "database_url", "")
    monkeypatch.setattr(settings, "runs_db", tmp_path / "runs.sqlite3")
    ask_chats.initialize()

    ask_chats.save(
        {
            "turn_id": "turn-one",
            "session_id": "sess-1",
            "question": "what is idempotency?",
            "answer": "Idempotent means safe to repeat [mdn:422].",
            "provider": "groq:model-a",
            "tool": None,
            "tool_label": None,
            "citations": [
                {"chunk_id": "mdn:422", "source_title": "MDN 422", "source_url": "https://developer.mozilla.org/422", "section": None, "page": None}
            ],
        }
    )
    ask_chats.save(
        {
            "turn_id": "turn-two",
            "session_id": "sess-1",
            "question": "what time is it in Tokyo?",
            "answer": "Tokyo — Friday, 2026-11-13 9:14 PM (Asia/Tokyo, UTC+09:00)",
            "provider": None,
            "tool": "time",
            "tool_label": "9:14 PM · Tokyo",
            "citations": [],
        }
    )

    turns = ask_chats.list_turns(limit=10)
    assert [turn["turn_id"] for turn in turns] == ["turn-two", "turn-one"]  # newest first
    assert turns[1]["citations"][0]["chunk_id"] == "mdn:422"
    # The Ask panel restores per-chat tool switches from this field.
    assert turns[0]["session_id"] == "sess-1"
    assert turns[0]["tool"] == "time"
    # ISO timestamps so the frontend can render relative time on both backends.
    assert "T" in turns[0]["created_at"]

    # Saving the same turn_id twice must not duplicate (upsert).
    ask_chats.save(
        {
            "turn_id": "turn-one",
            "session_id": "sess-1",
            "question": "what is idempotency?",
            "answer": "updated answer",
            "provider": None,
            "tool": None,
            "tool_label": None,
            "citations": [],
        }
    )
    turns = ask_chats.list_turns(limit=10)
    assert len([turn for turn in turns if turn["turn_id"] == "turn-one"]) == 1
    saved_one = next(turn for turn in turns if turn["turn_id"] == "turn-one")
    assert saved_one["answer"] == "updated answer"


def test_ask_history_title_rename_delete_and_user_scope(monkeypatch, tmp_path):
    """Titles default from the first question; mutations are owner-scoped."""
    monkeypatch.setattr(settings, "database_url", "")
    monkeypatch.setattr(settings, "runs_db", tmp_path / "runs.sqlite3")
    ask_chats.initialize()

    ask_chats.save(
        {
            "turn_id": "alice-turn",
            "user_id": "alice",
            "question": "  How do I make POST retries safe?  ",
            "answer": "Use an Idempotency-Key header.",
            "citations": [],
        }
    )
    ask_chats.save(
        {
            "turn_id": "bob-turn",
            "user_id": "bob",
            "question": "What is a 422?",
            "answer": "A validation error.",
            "citations": [],
        }
    )

    alice = ask_chats.list_turns(user_id="alice")
    assert alice[0]["title"] == "How do I make POST retries safe?"

    # A different user cannot rename or delete Alice's turn.
    assert ask_chats.rename_turn("alice-turn", "Stolen", user_id="bob") is False
    assert ask_chats.delete_turn("alice-turn", user_id="bob") is False
    assert ask_chats.list_turns(user_id="alice")[0]["title"] == (
        "How do I make POST retries safe?"
    )

    # The owner can rename it, and the change is persisted.
    assert ask_chats.rename_turn("alice-turn", "Safe retries", user_id="alice") is True
    assert ask_chats.list_turns(user_id="alice")[0]["title"] == "Safe retries"

    # The owner can delete it, removing the row from the store.
    assert ask_chats.delete_turn("alice-turn", user_id="alice") is True
    assert all(turn["turn_id"] != "alice-turn" for turn in ask_chats.list_turns())
    assert ask_chats.delete_turn("alice-turn", user_id="alice") is False


def test_legacy_null_rows_are_private_until_backfilled(monkeypatch, tmp_path):
    """Rows saved before auth must not leak to every signed-in user."""
    monkeypatch.setattr(settings, "database_url", "")
    monkeypatch.setattr(settings, "runs_db", tmp_path / "runs.sqlite3")
    monkeypatch.setattr(settings, "legacy_owner_id", "")
    ask_chats.initialize()

    ask_chats.save(
        {
            "turn_id": "legacy-turn",
            "user_id": None,
            "question": "pre-auth question",
            "answer": "pre-auth answer",
            "citations": [],
        }
    )
    ask_chats.save(
        {
            "turn_id": "alice-turn",
            "user_id": "alice",
            "question": "alice question",
            "answer": "alice answer",
            "citations": [],
        }
    )

    assert [t["turn_id"] for t in ask_chats.list_turns(user_id="alice")] == [
        "alice-turn"
    ]

    # The documented one-time backfill hands legacy rows to the owner only.
    monkeypatch.setattr(settings, "legacy_owner_id", "alice")
    ask_chats.initialize()
    ids = {t["turn_id"] for t in ask_chats.list_turns(user_id="alice")}
    assert ids == {"alice-turn", "legacy-turn"}
    assert ask_chats.list_turns(user_id="bob") == []


def test_default_title_trims_whitespace_and_long_questions():
    assert ask_chats.default_title("  a   b  ") == "a b"
    long = "x" * 200
    title = ask_chats.default_title(long)
    assert len(title) <= 80
    assert title.endswith("…")


def test_legacy_table_gains_session_id_column(monkeypatch, tmp_path):
    """A database created before per-chat sessions must migrate in place.

    ``create table if not exists`` does nothing to an existing table, so the
    startup path has to ALTER it before inserts/selects name session_id.
    """
    import sqlite3

    monkeypatch.setattr(settings, "database_url", "")
    monkeypatch.setattr(settings, "runs_db", tmp_path / "runs.sqlite3")

    legacy = sqlite3.connect(tmp_path / "ask.sqlite3")
    legacy.execute(
        """
        create table ask_turns (
            turn_id text primary key,
            created_at real,
            question text,
            answer text,
            provider text,
            tool text,
            tool_label text,
            citations text
        )
        """
    )
    legacy.commit()
    legacy.close()

    ask_chats.initialize()
    ask_chats.save(
        {
            "turn_id": "old-db-turn",
            "session_id": "sess-migrated",
            "question": "still works?",
            "answer": "yes",
            "citations": [],
        }
    )

    turns = ask_chats.list_turns()
    assert turns[0]["session_id"] == "sess-migrated"
    assert turns[0]["title"] == "still works?"


def test_ask_history_never_raises_on_backend_failure(monkeypatch):
    def broken():
        raise RuntimeError("backend down")

    monkeypatch.setattr(ask_chats, "uses_supabase", broken)
    ask_chats.save({"turn_id": "x", "question": "q", "answer": "a"})
    # returning is the whole point — no exception escaped
