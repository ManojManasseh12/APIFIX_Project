from typing import Any, Literal

from pydantic import BaseModel, Field, HttpUrl


class RequestSpec(BaseModel):
    method: Literal["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]
    url: HttpUrl
    headers: dict[str, str] = Field(default_factory=dict)
    body: Any | None = None
    # Bounded so a client cannot pin a worker with timeout_s=1e9; the
    # tester maps this to httpx.Timeout.
    timeout_s: float = Field(default=10.0, gt=0, le=300)
    expected_status: int | None = None
    question: str = ""
    approved: bool = False


class Observation(BaseModel):
    request_id: str
    status: int | None = None
    headers: dict[str, str] = Field(default_factory=dict)
    body_preview: str = ""
    latency_ms: int = 0
    error_type: str | None = None
    error_message: str | None = None
    redirect_location: str | None = None
    truncated: bool = False


class Patch(BaseModel):
    set_headers: dict[str, str] = Field(default_factory=dict)
    remove_headers: list[str] = Field(default_factory=list)
    set_body: Any | None = None
    set_url: str | None = None


class Diagnosis(BaseModel):
    run_id: str
    text: str
    citations: list[str] = Field(default_factory=list)
    invalid_citations: list[str] = Field(default_factory=list)
    patch: Patch | None = None
    provider: str | None = None
    confidence: str | None = None


class AskMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=4000)


class AskRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    history: list[AskMessage] = Field(default_factory=list, max_length=8)
    # Browser-side chat-session id; lets persisted turns be grouped per chat.
    session_id: str | None = Field(default=None, max_length=64)
    # Connector groups the user switched on in Tools & plugins. None means
    # "not supplied" (older clients keep the previous all-enabled behaviour).
    enabled_tools: list[str] | None = Field(default=None, max_length=32)


class AskRenameRequest(BaseModel):
    title: str = Field(min_length=1, max_length=120)


class Chunk(BaseModel):
    id: str
    title: str
    content: str
    metadata: dict[str, Any] = Field(default_factory=dict)


class SearchHit(BaseModel):
    chunk_id: str
    content: str
    metadata: dict[str, Any] = Field(default_factory=dict)
    score: float

