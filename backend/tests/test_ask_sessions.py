"""Per-chat Ask tool switches (ask_sessions table + the two HTTP routes)."""

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.db import ask_sessions
from app.main import app


@pytest.fixture(autouse=True)
def clean_sessions(monkeypatch, tmp_path):
    """Every test gets its own SQLite file on the Ask database."""
    monkeypatch.setattr(settings, "database_url", "")
    monkeypatch.setattr(settings, "runs_db", tmp_path / "runs.sqlite3")
    ask_sessions.initialize()
    yield


# ── Store ────────────────────────────────────────────────────────────────────

def test_unconfigured_chat_is_none_not_empty():
    """None means "never configured" (client keeps its defaults); [] is a
    deliberate "everything off" and must stick."""
    assert ask_sessions.get("alice", "chat-1") is None

    assert ask_sessions.save("alice", "chat-1", []) == []
    assert ask_sessions.get("alice", "chat-1") == []


def test_round_trip_and_normalisation():
    assert ask_sessions.save("alice", "chat-1", ["sentry", "gmail", "sentry"]) == [
        "gmail",
        "sentry",
    ]
    assert ask_sessions.get("alice", "chat-1") == ["gmail", "sentry"]

    # A second save replaces the row instead of appending to it.
    ask_sessions.save("alice", "chat-1", ["github"])
    assert ask_sessions.get("alice", "chat-1") == ["github"]


def test_sessions_are_owner_scoped():
    ask_sessions.save("alice", "shared-id", ["gmail"])

    # Another user cannot read it...
    assert ask_sessions.get("bob", "shared-id") is None
    # ...and writing the same session id does not overwrite Alice's row.
    ask_sessions.save("bob", "shared-id", ["github"])
    assert ask_sessions.get("alice", "shared-id") == ["gmail"]
    assert ask_sessions.get("bob", "shared-id") == ["github"]


# ── HTTP routes ──────────────────────────────────────────────────────────────

def test_get_before_put_returns_null():
    response = TestClient(app).get("/api/ask/chats/chat-9/tools")
    assert response.status_code == 200
    assert response.json() == {"session_id": "chat-9", "enabled_tools": None}


def test_put_then_get_round_trip():
    client = TestClient(app)

    saved = client.put(
        "/api/ask/chats/chat-9/tools",
        json={"enabled_tools": ["gmail", "github"]},
    )
    assert saved.status_code == 200
    assert saved.json() == {
        "session_id": "chat-9",
        "enabled_tools": ["github", "gmail"],
    }

    fetched = client.get("/api/ask/chats/chat-9/tools")
    assert fetched.json() == {
        "session_id": "chat-9",
        "enabled_tools": ["github", "gmail"],
    }

    # The route accepts an explicit all-off list and keeps it that way.
    cleared = client.put("/api/ask/chats/chat-9/tools", json={"enabled_tools": []})
    assert cleared.json()["enabled_tools"] == []
    assert client.get("/api/ask/chats/chat-9/tools").json()["enabled_tools"] == []


def test_unknown_group_is_rejected():
    response = TestClient(app).put(
        "/api/ask/chats/chat-9/tools",
        json={"enabled_tools": ["slack"]},
    )
    assert response.status_code == 422
    assert "slack" in response.text
    # A rejected write must not create a row.
    assert ask_sessions.get("local", "chat-9") is None


def test_saved_switches_never_override_the_request(monkeypatch):
    """The session row is a convenience, not authorization: /api/ask only
    trusts the list it is given, so a saved "gmail" cannot enable Gmail for a
    request that leaves it out."""
    import app.routes.ask as ask_module
    from app.ai.router import RouteDecision

    async def fake_route(question: str, enabled_groups=None):
        return RouteDecision(
            route="tool:gmail_search", via="rule", args={"query": "in:inbox"}
        )

    ask_sessions.save("local", "chat-9", ["gmail"])
    monkeypatch.setattr(ask_module, "route_question", fake_route)

    response = TestClient(app).post(
        "/api/ask",
        json={"question": "any mail?", "session_id": "chat-9"},
    )

    assert response.status_code == 200
    assert "tool_disabled" in response.text
    assert "event: tool" not in response.text
