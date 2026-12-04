import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.core.auth import get_current_user
from app.core.config import settings, migrate_legacy_data_paths
from app.core.ratelimit import RateLimitMiddleware
from app.ai.rag.embedding import embedding
from app.ai.rag.retriever import close_retriever
from app.connectors import github, sentry
from app.db import ask_chats, ask_sessions, pg, runs
from app.mcp import store as mcp_store
from app.observability import shutdown_tracing
from app.routes import (
    ask,
    policy,
    connections,
    diagnose,
    health,
    ingest,
    retest,
    runs as runs_routes,
    search,
    test,
    upload,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)

logger = logging.getLogger("uvicorn.error")


@asynccontextmanager
async def lifespan(app: FastAPI):
    if settings.migrate_data_paths:
        migrate_legacy_data_paths()
    backend = "Supabase" if runs.uses_supabase() else "SQLite"
    logger.info("Initializing run history (%s backend)...", backend)
    await runs.initialize_async()
    logger.info("Initializing Ask history (%s backend)...", backend)
    await ask_chats.initialize_async()
    logger.info("Initializing per-chat Ask settings (%s backend)...", backend)
    await ask_sessions.initialize_async()
    # MCP connections are optional: a table-creation failure must not stop
    # the app from starting (Google would simply report not configured).
    try:
        await asyncio.to_thread(mcp_store.initialize)
    except Exception:
        logger.warning("Could not initialize mcp_connections table", exc_info=True)
    yield
    logger.info("App shutdown")
    # Cleanup order: release external resources first, then flush the trace
    # queue so shutdown-time failures are still visible in LangSmith.
    try:
        close_retriever()
    except Exception:
        logger.warning("Could not close the retriever", exc_info=True)
    try:
        pg.close()
    except Exception:
        logger.warning("Could not close the Postgres pool", exc_info=True)
    try:
        embedding.close()
    except Exception:
        logger.warning("Could not close the embedding client", exc_info=True)
    github.reset_status_cache()
    sentry.reset_status_cache()
    shutdown_tracing()


app = FastAPI(title="APIFix AI", version="0.1.0", lifespan=lifespan)

frontend_origins = settings.cors_origins

# Added before CORS so CORS stays the outermost middleware: a 429 response
# still carries the headers the browser needs to read it.
app.add_middleware(RateLimitMiddleware)

app.add_middleware(
    CORSMiddleware,
    allow_origins=frontend_origins,
    # Cloudflare Pages serves every deploy under <hash>.apifix-project.pages.dev;
    # allow those preview origins too (still scoped to this project's domain).
    allow_origin_regex=r"https://[a-z0-9-]+\.apifix-project\.pages\.dev",
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["*"],
)


@app.get("/", tags=["health"])
def landing_page():
    return {"message": "APIFix AI backend", "docs": "/docs"}


# Every router except health requires a verified Supabase Auth token when
# SUPABASE_AUTH_JWKS_URL is configured (see app/core/auth.py); with the env
# var unset the dependency passes through so local development keeps working.
protected = [Depends(get_current_user)]

app.include_router(health.router, prefix="/api")
app.include_router(test.router, prefix="/api", dependencies=protected)
app.include_router(diagnose.router, prefix="/api", dependencies=protected)
app.include_router(ask.router, prefix="/api", dependencies=protected)
app.include_router(retest.router, prefix="/api", dependencies=protected)
app.include_router(runs_routes.router, prefix="/api", dependencies=protected)
app.include_router(policy.router, prefix="/api", dependencies=protected)
app.include_router(upload.router, prefix="/api", dependencies=protected)
app.include_router(ingest.router, prefix="/api", dependencies=protected)
app.include_router(search.router, prefix="/api", dependencies=protected)
app.include_router(connections.router, prefix="/api", dependencies=protected)
# The OAuth callback is reached by Google's browser redirect, not by our
# frontend, so it is registered without the auth dependency; its signed
# state parameter carries (and proves) the user identity.
app.include_router(connections.public_router, prefix="/api")
