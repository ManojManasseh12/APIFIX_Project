"""In-process sliding-window rate limiting for expensive endpoints.

This is a deliberately small guard so a single backend process cannot be
drained of LLM/embedding quota by one client. It is per process: deployments
with several workers should also set limits at the edge (Cloudflare/Render).

Identity is the Authorization header (hashed, so raw tokens never sit in
memory) or the client IP when unauthenticated. Only the endpoints that call an
LLM, ingest files, or make outbound requests are limited.

Implemented as pure ASGI middleware (not ``BaseHTTPMiddleware``) so SSE
streams from /api/ask and /api/diagnose keep flowing without buffering.
"""

import hashlib
import threading
import time
from collections import deque
from typing import Any

from starlette.datastructures import Headers
from starlette.responses import JSONResponse

from app.core.config import settings

LIMITED_PATHS = frozenset(
    {
        "/api/ask",
        "/api/diagnose",
        "/api/ingest",
        "/api/test",
        # Retest makes a real outbound request to the target API, and search
        # spends embedding quota in dense/hybrid mode. Both are reachable
        # without going through the UI, so they get the same per-identity cap.
        "/api/retest",
        "/api/search",
    }
)


class SlidingWindowLimiter:
    """Count requests per (path, identity) inside a rolling window."""

    def __init__(self, window_s: float = 60.0, clock=time.monotonic):
        self.window_s = window_s
        self._clock = clock
        self._lock = threading.Lock()
        self._buckets: dict[tuple[str, str], deque[float]] = {}

    def allow(self, key: str, path: str, limit: int) -> bool:
        if limit <= 0:
            return True
        now = self._clock()
        cutoff = now - self.window_s
        with self._lock:
            bucket = self._buckets.setdefault((path, key), deque())
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= limit:
                return False
            bucket.append(now)
            return True

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()


limiter = SlidingWindowLimiter()


def _identity(scope: dict[str, Any]) -> str:
    authorization = Headers(scope=scope).get("authorization", "")
    if authorization:
        digest = hashlib.sha256(authorization.encode("utf-8")).hexdigest()
        return f"token:{digest[:32]}"
    client = scope.get("client")
    host = client[0] if client else "unknown"
    return f"ip:{host}"


class RateLimitMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        if scope.get("method") == "OPTIONS" or path not in LIMITED_PATHS:
            await self.app(scope, receive, send)
            return

        if not limiter.allow(
            _identity(scope), path, settings.rate_limit_per_minute
        ):
            response = JSONResponse(
                status_code=429,
                content={
                    "detail": "Too many requests. Wait a minute and try again."
                },
                headers={"Retry-After": "60"},
            )
            await response(scope, receive, send)
            return

        await self.app(scope, receive, send)
