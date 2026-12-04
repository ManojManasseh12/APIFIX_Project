from pathlib import Path

from dotenv import load_dotenv
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]
# One root for every runtime artifact (uploads, Chroma, SQLite history, seed
# KB) so deployment volumes and backups only need to mount/copy one path.
DATA_DIR = BACKEND_DIR.parent / "data"

# Frontends that may call the API no matter what FRONTEND_ORIGIN says:
# the Vite dev server and the deployed Cloudflare Pages site.
DEFAULT_FRONTEND_ORIGINS = ("http://localhost:5173", "https://apifix-project.pages.dev")

# BaseSettings reads .env for typed settings, but provider adapters read
# os.environ directly. Load the same file into the process environment too,
# otherwise keys added to .env are invisible to the LLM providers.
load_dotenv()


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    chroma_dir: Path = DATA_DIR / "chroma"
    runs_db: Path = DATA_DIR / "runs.sqlite3"
    upload_dir: Path = DATA_DIR / "uploads"
    seed_kb: bool = True
    seed_kb_file: Path = DATA_DIR / "kb_chunks.jsonl"
    # Move artifacts from the pre-DATA_DIR locations on startup (one time).
    migrate_data_paths: bool = True
    # Gemini embedding model (same family as cloud_llm). The local tokenizer
    # below is used only for chunk sizing, never for embedding.
    embed_model: str = "gemini-embedding-001"
    embed_dim: int = Field(default=768, ge=1)
    chunk_tokenizer_model: str = "sentence-transformers/all-MiniLM-L6-v2"
    max_upload_mb: int = Field(default=20, ge=1)

    # Ingestion batching (same defaults as cloud_llm).
    batch_file_size: int = Field(default=10, ge=1)
    batch_max_concurrency: int = Field(default=4, ge=1)
    embed_max_chunks_per_request: int = Field(default=64, ge=1)
    embed_max_tokens_per_request: int = Field(default=8000, ge=1)
    embed_requests_per_minute: int = Field(default=60, ge=1)
    embed_tokens_per_minute: int = Field(default=100_000, ge=1)
    embed_max_retries: int = Field(default=3, ge=0)
    embed_retry_base_delay_s: float = Field(default=1.0, ge=0)
    embed_retry_max_delay_s: float = Field(default=8.0, ge=0)

    gemini_api_key: str = ""
    groq_api_key: str = ""
    mistral_api_key: str = ""
    gemini_api_keys: str = ""
    groq_api_keys: str = ""
    mistral_api_keys: str = ""
    gemini_model: str = ""
    groq_model: str = ""
    mistral_model: str = ""
    # NOTE: PROVIDER_ORDER is read from the environment directly in
    # app/ai/llm.py (get_providers), so it is intentionally not a field here.
    llm_first_token_timeout_s: float = 20.0
    llm_timeout_s: float = 120.0
    # Retry the same model/key with exponential backoff before moving on.
    llm_max_attempts_per_provider: int = Field(default=3, ge=1)
    llm_retry_base_delay_s: float = Field(default=1.0, ge=0)
    llm_retry_max_delay_s: float = Field(default=8.0, ge=0)

    database_url: str = ""
    # One-time owner for rows saved before authentication (user_id NULL).
    # Set this to the signed-in user's UUID once, run the app, then unset it:
    # history reads are strictly scoped to the signed-in user.
    legacy_owner_id: str = ""
    # Per-identity requests per minute for /api/ask, /api/diagnose,
    # /api/ingest and /api/test. 0 disables the in-process limiter.
    rate_limit_per_minute: int = Field(default=60, ge=0)

    # Supabase Auth (separate auth project). The auth project issues JWTs;
    # this backend only verifies them against the project's public JWKS.
    # Empty values keep authentication disabled (local/dev mode).
    supabase_auth_url: str = ""
    supabase_auth_anon_key: str = ""
    supabase_auth_jwks_url: str = ""

    # Hybrid retrieval: weighted Reciprocal Rank Fusion. Dense results are the
    # stronger ranker on this corpus, so keyword contributes a small bonus and
    # the top dense_anchor results keep their order.
    rrf_k: int = Field(default=60, ge=1)
    rrf_dense_weight: float = Field(default=1.0, ge=0)
    rrf_keyword_weight: float = Field(default=0.05, ge=0)
    rrf_dense_anchor: int = Field(default=2, ge=0)

    retrieval_backend: str = "local"
    allowed_hosts: str = "localhost:8001"
    frontend_origin: str = (
        "http://localhost:5173,https://apifix-project.pages.dev"
    )

    # LangSmith tracing/evaluation (optional). Off by default: a trace sends
    # request/response data to a third party, so it must be opt-in.
    langsmith_tracing: bool = False
    langsmith_api_key: str = ""
    langsmith_project: str = "apifix-ai"
    langsmith_endpoint: str = ""
    langsmith_sample_rate: float = Field(default=1.0, ge=0, le=1)
    # Salt for hashing user ids before they appear in trace metadata.
    langsmith_user_salt: str = "apifix"

    # LangGraph orchestration. The legacy /api/diagnose path stays the
    # default until the graph reaches parity; flip the flag to compare.
    use_langgraph_diagnose: bool = False
    langgraph_recursion_limit: int = Field(default=12, ge=4, le=50)

    # GitHub connector (Ask tab). The token stays server-side; the browser
    # only ever sees connection status. Empty GITHUB_PAT = not connected.
    github_pat: str = ""
    github_default_repo: str = ""
    github_api_url: str = "https://api.github.com"

    # Sentry connector (Ask tab): what is failing in real traffic, not just in
    # the request the user tested. Server-side token, read-only.
    sentry_auth_token: str = ""
    sentry_org: str = ""
    sentry_project: str = ""
    sentry_api_url: str = "https://sentry.io/api/0"

    # Google Workspace MCP (Ask tab): Calendar + Gmail through Google's
    # official remote MCP servers. OAuth 2.0 per user; the refresh tokens
    # are encrypted with MCP_TOKEN_ENCRYPTION_KEY before storage.
    google_client_id: str = ""
    google_client_secret: str = ""
    google_redirect_uri: str = (
        "http://localhost:8000/api/connections/google/callback"
    )
    google_oauth_auth_url: str = "https://accounts.google.com/o/oauth2/v2/auth"
    google_oauth_token_url: str = "https://oauth2.googleapis.com/token"
    google_oauth_revoke_url: str = "https://oauth2.googleapis.com/revoke"
    google_calendar_mcp_url: str = "https://calendarmcp.googleapis.com/mcp/v1"
    google_gmail_mcp_url: str = "https://gmailmcp.googleapis.com/mcp/v1"
    # How the Calendar/Gmail tools reach Google:
    #   "rest" → the public Calendar + Gmail REST APIs (works without any
    #            preview access; read-only scopes are enough);
    #   "mcp"  → Google's remote MCP servers, which require the Google Cloud
    #            project to be enrolled in the Workspace Developer Preview
    #            Program (otherwise Google answers 403 for every tool).
    google_connector_mode: str = "rest"
    mcp_token_encryption_key: str = ""

    @property
    def cors_origins(self) -> list[str]:
        """Origins the API allows browser calls from.

        ``FRONTEND_ORIGIN`` is additive, not overriding: the documented
        local and production origins are always included. A partial env
        (for example only ``localhost`` copied to Render) must never
        silently block the Cloudflare Pages frontend.
        """
        configured = {
            origin.strip().rstrip("/")
            for origin in self.frontend_origin.split(",")
            if origin.strip()
        }
        return sorted(configured | set(DEFAULT_FRONTEND_ORIGINS))

    @property
    def auth_enabled(self) -> bool:
        """True when the Supabase Auth project is configured.

        Only the JWKS URL is required to *verify* tokens. The backend
        never uses the anon key itself — it is read here only so the
        .env.example template is consistent; the browser uses its own
        VITE_SUPABASE_AUTH_ANON_KEY. Template values from .env.example
        must not switch authentication on accidentally.
        """
        url = self.supabase_auth_jwks_url.strip()
        if not url:
            return False
        placeholders = ("<ref>", "<project-ref>", "YOUR-", "[YOUR-")
        return not any(marker in url for marker in placeholders)

    @property
    def auth_issuer(self) -> str:
        """Expected `iss` claim of Supabase Auth access tokens."""
        return f"{self.supabase_auth_url.rstrip('/')}/auth/v1"

    @property
    def langsmith_enabled(self) -> bool:
        """True only when tracing is explicitly on and a key is configured."""
        return bool(self.langsmith_tracing and self.langsmith_api_key.strip())

    @property
    def database_url_configured(self) -> bool:
        """True only when DATABASE_URL is set to something real.

        Template values from .env.example (``<ref>``, ``<password>``, ...) must
        not trigger a connection attempt or a startup warning.
        """
        url = self.database_url.strip()
        if not url:
            return False
        placeholders = ("<ref>", "<password>", "<region>", "YOUR-", "[YOUR-")
        return not any(marker in url for marker in placeholders)

    @property
    def allowed_host_set(self) -> set[str]:
        return {h.strip().lower() for h in self.allowed_hosts.split(",") if h.strip()}


settings = Settings()


def migrate_legacy_data_paths() -> None:
    """Move artifacts written by older releases under ``DATA_DIR``.

    Only runs when the new location does not exist yet, so a deploy that has
    already switched never touches current data. Best effort: a failure logs a
    warning and leaves the old path in place.
    """
    import logging
    import shutil

    logger = logging.getLogger(__name__)
    for legacy, target in (
        (BACKEND_DIR / "uploads", DATA_DIR / "uploads"),
        (BACKEND_DIR / "data" / "chroma", DATA_DIR / "chroma"),
    ):
        try:
            if legacy.exists() and not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(legacy), str(target))
                logger.info("Moved legacy data path %s -> %s", legacy, target)
        except Exception:
            logger.warning(
                "Could not migrate legacy data path %s", legacy, exc_info=True
            )
