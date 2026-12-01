"""Shared psycopg connection pool.

Every Postgres-backed feature (run history, Ask history, profiles, pgvector
retrieval/ingestion) shares one lazily opened pool per DSN instead of opening a
TCP/TLS connection per query or holding a single long-lived connection that
dies when Supabase recycles it. ``psycopg_pool`` validates connections on
checkout, reconnects dead ones, and bounds concurrency.

SQLite deployments never import psycopg here: callers keep their existing
SQLite fallbacks and only touch this module when ``DATABASE_URL`` is set.
"""

import logging
import threading
from contextlib import contextmanager
from typing import Any, Iterator

from app.core.config import settings

logger = logging.getLogger(__name__)

_lock = threading.RLock()
_pools: dict[tuple[str, bool], Any] = {}


def _configure(connection: Any) -> None:
    """Session setup shared by every pooled connection."""


def _configure_vector(connection: Any) -> None:
    from pgvector.psycopg import register_vector

    register_vector(connection)


def _build(dsn: str, vector: bool) -> Any:
    from psycopg_pool import ConnectionPool

    return ConnectionPool(
        conninfo=dsn,
        min_size=1,
        max_size=5,
        max_idle=300,
        timeout=5,
        open=False,
        # Checkout validates the connection; a recycled socket is replaced
        # rather than surfacing "server closed the connection unexpectedly".
        check=ConnectionPool.check_connection,
        kwargs={"autocommit": True, "connect_timeout": 10},
        configure=_configure_vector if vector else _configure,
    )


def get_pool(dsn: str | None = None, *, vector: bool = False) -> Any:
    """Return the lazily opened pool for this DSN (creating it on first use)."""
    url = dsn or settings.database_url
    if not url:
        raise RuntimeError("DATABASE_URL is not configured")
    key = (url, vector)
    with _lock:
        pool = _pools.get(key)
        if pool is None:
            pool = _build(url, vector)
            _pools[key] = pool
    if pool.closed:
        pool.open()
    return pool


@contextmanager
def connection(dsn: str | None = None) -> Iterator[Any]:
    """Check out one autocommit connection from the shared pool."""
    with get_pool(dsn).connection() as conn:
        yield conn


@contextmanager
def vector_connection(dsn: str | None = None) -> Iterator[Any]:
    """Check out a connection with pgvector's adapters registered."""
    with get_pool(dsn, vector=True).connection() as conn:
        yield conn


def close() -> None:
    """Close every pool (called from the app lifespan on shutdown)."""
    with _lock:
        pools = list(_pools.values())
        _pools.clear()
    for pool in pools:
        try:
            pool.close()
        except Exception:
            logger.warning("Could not close a Postgres pool", exc_info=True)
