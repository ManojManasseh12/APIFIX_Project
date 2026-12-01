import os

import pytest

# Tests must not talk to a real retrieval database. Force the local store even
# when the developer's .env points at Supabase, so the suite is deterministic
# and cannot read or delete production rows.
os.environ["RETRIEVAL_BACKEND"] = "local"
os.environ["DATABASE_URL"] = ""

# Same for authentication: tests run with auth off (like local dev), even
# when the developer's .env points at a real Supabase project.
os.environ["SUPABASE_AUTH_URL"] = ""
os.environ["SUPABASE_AUTH_JWKS_URL"] = ""

# And for the GitHub connector: tests must never call GitHub with a real
# token. Individual tests set a fake token and mock the HTTP transport.
os.environ["GITHUB_PAT"] = ""
os.environ["GITHUB_DEFAULT_REPO"] = ""

# Google Workspace MCP: same rule. Tests that exercise the connector set
# these on the settings object and mock the network.
os.environ["GOOGLE_CLIENT_ID"] = ""
os.environ["GOOGLE_CLIENT_SECRET"] = ""
os.environ["MCP_TOKEN_ENCRYPTION_KEY"] = ""

# LangSmith: tests must never send traces to a real project. The app treats
# tracing as off unless both the flag and a key are set.
os.environ["LANGSMITH_TRACING"] = "false"
os.environ["LANGSMITH_API_KEY"] = ""

# The local .env may enable the opt-in LangGraph diagnose flow for demos.
# Tests must stay on the legacy path by default; graph tests monkeypatch the
# flag explicitly where they need it.
os.environ["USE_LANGGRAPH_DIAGNOSE"] = "false"

# Never move the developer's real uploads/Chroma directory while running tests.
os.environ["MIGRATE_DATA_PATHS"] = "false"

# Provider keys in a developer's .env must never turn a unit test into a real
# network call. The env above cannot override BaseSettings reading .env, so an
# autouse fixture blanks the loaded settings fields as well.
@pytest.fixture(autouse=True)
def _no_real_provider_keys(monkeypatch):
    from app.core.config import settings

    for field in (
        "gemini_api_key",
        "gemini_api_keys",
        "groq_api_key",
        "groq_api_keys",
        "mistral_api_key",
        "mistral_api_keys",
        "nvidia_api_key",
        "nvidia_api_keys",
    ):
        if hasattr(settings, field):
            monkeypatch.setattr(settings, field, "")
