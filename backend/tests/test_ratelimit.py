"""In-process rate limiting for the expensive API paths."""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core import ratelimit
from app.core.config import settings
from app.core.ratelimit import RateLimitMiddleware, SlidingWindowLimiter


@pytest.fixture(autouse=True)
def _clean_limiter():
    ratelimit.limiter.reset()
    yield
    ratelimit.limiter.reset()


def test_sliding_window_allows_then_resets():
    now = [100.0]
    limiter = SlidingWindowLimiter(window_s=60.0, clock=lambda: now[0])

    assert limiter.allow("client", "/api/ask", 2) is True
    assert limiter.allow("client", "/api/ask", 2) is True
    assert limiter.allow("client", "/api/ask", 2) is False

    now[0] += 61
    assert limiter.allow("client", "/api/ask", 2) is True


def _client() -> TestClient:
    app = FastAPI()
    app.add_middleware(RateLimitMiddleware)

    @app.post("/api/ask")
    def ask() -> dict:
        return {"ok": True}

    @app.post("/api/retest")
    def retest() -> dict:
        return {"ok": True}

    @app.post("/api/search")
    def search() -> dict:
        return {"ok": True}

    @app.get("/api/health")
    def health() -> dict:
        return {"ok": True}

    return TestClient(app)


def test_middleware_limits_expensive_path_per_identity(monkeypatch):
    monkeypatch.setattr(settings, "rate_limit_per_minute", 2)
    client = _client()
    alice = {"Authorization": "Bearer alice"}
    bob = {"Authorization": "Bearer bob"}

    assert client.post("/api/ask", headers=alice).status_code == 200
    assert client.post("/api/ask", headers=alice).status_code == 200

    blocked = client.post("/api/ask", headers=alice)
    assert blocked.status_code == 429
    assert blocked.headers["retry-after"] == "60"

    # A different identity has its own bucket.
    assert client.post("/api/ask", headers=bob).status_code == 200

    # Retest (outbound request) and search (embedding quota) are guarded too.
    assert client.post("/api/retest", headers=alice).status_code == 200
    assert client.post("/api/retest", headers=alice).status_code == 200
    assert client.post("/api/retest", headers=alice).status_code == 429
    assert client.post("/api/search", headers=alice).status_code == 200
    assert client.post("/api/search", headers=alice).status_code == 200
    assert client.post("/api/search", headers=alice).status_code == 429

    # Cheap endpoints are never limited.
    for _ in range(5):
        assert client.get("/api/health").status_code == 200


def test_zero_limit_disables_the_guard(monkeypatch):
    monkeypatch.setattr(settings, "rate_limit_per_minute", 0)
    client = _client()
    for _ in range(5):
        assert client.post("/api/ask").status_code == 200
