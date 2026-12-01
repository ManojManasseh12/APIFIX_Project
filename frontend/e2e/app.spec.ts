import { expect, test, type Page, type Route } from "@playwright/test";

type SseEvent = [event: string, data: unknown];

function sse(events: SseEvent[]): string {
  return events
    .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    .join("");
}

const diagnosis = {
  request_id: "obs-1",
  status: 401,
  headers: { "content-type": "application/json" },
  body_preview: '{"error":"token_expired"}',
  latency_ms: 12,
  error_type: null,
  error_message: null,
  redirect_location: null,
  truncated: false,
};

// Default Sentry state for sidebar mocks: not configured, nothing invented.
const sentryOff = {
  configured: false,
  connected: false,
  account: null,
  org: null,
  project: null,
  source: "auth_token",
  error: null,
  tools: [],
};

const githubOff = {
  configured: false,
  connected: false,
  account: null,
  name: null,
  avatar_url: null,
  default_repo: null,
  source: "personal_access_token",
  error: null,
  tools: [],
};

const googleOff = {
  configured: false,
  connected: false,
  account: null,
  expires_at: null,
  error: null,
  tools: [],
  apps: ["calendar", "gmail"],
  scopes: [],
};

/** Every connector off, so the sidebar can be tested without a backend. */
async function mockNoConnections(page: Page) {
  await page.route("**/api/connections", (route) =>
    route.fulfill({
      status: 200,
      json: { github: githubOff, google: googleOff, sentry: sentryOff },
    })
  );
}

async function mockDiagnosis(page: Page, patch: Record<string, unknown>) {
  await page.route("**/api/diagnose", async (route: Route) => {
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      body: sse([
        ["observation", diagnosis],
        [
          "retrieval",
          {
            chunks: [
              {
                chunk_id: "KB-MDN-401",
                source_title: "401 Unauthorized (MDN)",
                source_url: "https://example.test/401",
                section: "Status 401",
                page: "",
              },
            ],
            insufficient: false,
          },
        ],
        ["provider", { name: "test:model" }],
        ["token", { text: "The access token has expired. " }],
        ["token", { text: "Refresh it and retry." }],
        [
          "done",
          {
            run_id: "run-1",
            diagnosis: "The access token has expired. Refresh it and retry.",
            citations: ["KB-MDN-401"],
            invalid_citations: [],
            patch,
            provider: "test:model",
          },
        ],
      ]),
    });
  });
}

test("loads the diagnose workspace and switches to Ask API", async ({ page }) => {
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();

  await page.getByRole("tab", { name: "Diagnose", exact: true }).click();
  await expect(page.getByRole("heading", { name: "AI diagnosis" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Run test" })).toBeVisible();

  await page.getByRole("tab", { name: "Ask API" }).click();
  await expect(page.getByRole("heading", { name: "API assistant" })).toBeVisible();
  await expect(page.getByText("Ask a question in plain English.")).toBeVisible();

  await page.getByRole("tab", { name: "Diagnose", exact: true }).click();
  await expect(page.getByRole("heading", { name: "AI diagnosis" })).toBeVisible();
});

test("header shows the real diagnose engine reported by health", async ({ page }) => {
  await page.route("**/api/health", (route) =>
    route.fulfill({
      json: {
        ok: true,
        retrieval_backend: "local",
        providers: ["groq"],
        diagnose_engine: "langgraph",
      },
    })
  );

  await page.goto("/");

  await expect(page.getByTitle(/LangGraph/)).toBeVisible();
  await expect(page.getByText("Engine:")).toBeVisible();
  await expect(page.getByText("LangGraph", { exact: true })).toBeVisible();
});

test("diagnose, fill redacted secret, and retest successfully", async ({ page }) => {
  await mockDiagnosis(page, {
    set_headers: { Authorization: "Bearer <REDACTED>" },
    remove_headers: [],
    set_body: null,
    set_url: null,
  });

  let retestBody: any = null;
  await page.route("**/api/retest", async (route) => {
    retestBody = route.request().postDataJSON();
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        patched_request: {},
        observation: {
          request_id: "retest-1",
          status: 200,
          headers: { "content-type": "application/json" },
          body_preview: '{"id":42,"name":"Test User"}',
          latency_ms: 9,
          error_type: null,
          error_message: null,
          redirect_location: null,
        },
        diff: {
          status_before: 401,
          status_after: 200,
          latency_before_ms: 12,
          latency_after_ms: 9,
          body_changed: true,
          verdict: "changed",
        },
      }),
    });
  });

  await page.goto("/");
  await page.getByRole("tab", { name: "Diagnose", exact: true }).click();
  await page.getByRole("button", { name: "Run test" }).click();

  await expect(
    page.getByText("The access token has expired. Refresh it and retry.")
  ).toBeVisible();
  await expect(page.getByText("This patch contains redacted secrets")).toBeVisible();

  const retest = page.getByRole("button", { name: "Apply fix and re-run" });
  await expect(retest).toBeDisabled();

  await page.getByPlaceholder("Paste the real token or secret").fill("test-token");
  await expect(retest).toBeEnabled();
  await retest.click();

  await expect(page.getByText(/Retest Verdict:\s*changed/)).toBeVisible();
  await expect(page.getByText(/Status:\s*401\s*→\s*200/)).toBeVisible();
  expect(retestBody?.patch?.set_headers?.Authorization).toBe("Bearer test-token");
});

test("a failed retest is reported instead of a fake pass", async ({ page }) => {
  await mockDiagnosis(page, {
    set_headers: { Accept: "application/json" },
    remove_headers: [],
    set_body: null,
    set_url: null,
  });

  await page.route("**/api/retest", async (route) => {
    await route.fulfill({ status: 500, body: "boom" });
  });

  await page.goto("/");
  await page.getByRole("tab", { name: "Diagnose", exact: true }).click();
  await page.getByRole("button", { name: "Run test" }).click();
  await expect(page.getByText("The access token has expired. Refresh it and retry.")).toBeVisible();

  await page.getByRole("button", { name: "Apply fix and re-run" }).click();

  await expect(page.getByText(/Retest failed: Error: Retest request failed: HTTP 500/)).toBeVisible();
  await expect(page.getByText("Verified ✓")).toHaveCount(0);
});

test("Ask API streams an answer with a citation", async ({ page }) => {
  await page.route("**/api/ask", async (route) => {
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      body: sse([
        [
          "retrieval",
          {
            chunks: [
              {
                chunk_id: "KB-IDEMP",
                source_title: "Idempotency keys",
                source_url: "https://example.test/idempotency",
                section: "Idempotency",
                page: "",
              },
            ],
            insufficient: false,
          },
        ],
        ["provider", { name: "test:model" }],
        ["token", { text: "Use an Idempotency-Key header. " }],
        ["token", { text: "It prevents duplicate side effects." }],
        [
          "done",
          {
            answer: "Use an Idempotency-Key header. It prevents duplicate side effects.",
            citations: ["KB-IDEMP"],
            invalid_citations: [],
            provider: "test:model",
            insufficient: false,
          },
        ],
      ]),
    });
  });

  await page.goto("/");
  await page.getByRole("tab", { name: "Ask API" }).click();
  await page
    .getByPlaceholder(/Ask any API question/)
    .fill("How do I make POST retries safe?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();

  await expect(
    page.getByText("Use an Idempotency-Key header. It prevents duplicate side effects.")
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "KB-IDEMP" }).first()).toBeVisible();
  await expect(page.getByText("test:model")).toBeVisible();

  await page.getByRole("button", { name: "New chat" }).click();
  await expect(page.getByText("Ask a question in plain English.")).toBeVisible();
});

test("an answer can be copied and regenerated at most twice", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);

  await page.route("**/api/ask", async (route) => {
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      body: sse([
        ["provider", { name: "test:model" }],
        ["token", { text: "Use an Idempotency-Key header." }],
        [
          "done",
          {
            answer: "Use an Idempotency-Key header.",
            citations: [],
            invalid_citations: [],
            provider: "test:model",
            insufficient: false,
          },
        ],
      ]),
    });
  });

  await page.goto("/");
  await page.getByRole("tab", { name: "Ask API" }).click();
  await page
    .getByPlaceholder(/Ask any API question/)
    .fill("How do I make POST retries safe?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();

  const answer = page.getByText("Use an Idempotency-Key header.");
  await expect(answer).toBeVisible();

  // Copy writes the answer to the clipboard and confirms it.
  await page.getByRole("button", { name: "Copy answer" }).click();
  await expect(page.getByText("Copied")).toBeVisible();
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard).toBe("Use an Idempotency-Key header.");

  // Regenerate re-asks the same question in place, twice at most.
  const regenerate = page.getByRole("button", { name: "Regenerate answer" });
  await expect(regenerate).toBeEnabled();
  await regenerate.click();
  await expect(page.getByText("1/2")).toBeVisible();
  await expect(answer).toBeVisible();

  await regenerate.click();
  await expect(page.getByText("2/2")).toBeVisible();
  await expect(regenerate).toBeDisabled();
  await expect(page.getByText("Use an Idempotency-Key header.")).toBeVisible();
});

test("a sent question can be copied and edited", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);

  await page.route("**/api/ask", async (route) => {
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      body: sse([
        ["provider", { name: "test:model" }],
        ["token", { text: "Use an Idempotency-Key header." }],
        [
          "done",
          {
            answer: "Use an Idempotency-Key header.",
            citations: [],
            invalid_citations: [],
            provider: "test:model",
            insufficient: false,
          },
        ],
      ]),
    });
  });

  await page.goto("/");
  await page.getByRole("tab", { name: "Ask API" }).click();
  await page
    .getByPlaceholder(/Ask any API question/)
    .fill("What is idempotency?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.getByText("Use an Idempotency-Key header.")).toBeVisible();

  // Copy the sent question itself.
  await page.getByRole("button", { name: "Copy message" }).click();
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard).toBe("What is idempotency?");

  // Pencil opens an inline editor; saving drops the old turn and re-asks.
  await page.getByRole("button", { name: "Edit message" }).click();
  const editor = page.getByLabel("Edit question");
  await expect(editor).toBeVisible();
  await expect(editor).toHaveValue("What is idempotency?");
  await editor.fill("What is a PUT request?");
  await page.getByRole("button", { name: "Save & resend" }).click();

  await expect(page.getByText("What is a PUT request?")).toBeVisible();
  await expect(page.getByText("What is idempotency?")).toHaveCount(0);
  await expect(page.getByText("Use an Idempotency-Key header.")).toBeVisible();
});

test("connections sidebar lists MCP apps and stays honest about preview", async ({
  page,
}) => {
  await mockNoConnections(page);

  await page.goto("/");
  await page.getByRole("tab", { name: "Ask API" }).click();

  // The left column is the Chats sidebar, with Tools & plugins at the bottom.
  await expect(page.getByRole("heading", { name: "Chats" })).toBeVisible();
  await expect(page.getByText("Tools & plugins")).toBeVisible();
  await expect(page.getByText("GitHub", { exact: true })).toBeVisible();
  await expect(page.getByText("Google Calendar", { exact: true })).toBeVisible();
  await expect(page.getByText("Sentry", { exact: true })).toBeVisible();

  // Nothing claims to be switchable before it is really connected.
  await expect(page.getByRole("switch")).toHaveCount(0);
  await expect(page.getByText("Preview").first()).toBeVisible();

  // Collapse → chats hidden, expand → back (state is real, not cosmetic).
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.getByRole("heading", { name: "Chats" })).toBeHidden();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(page.getByRole("heading", { name: "Chats" })).toBeVisible();

  // Manage opens the full catalog.
  await page.getByRole("button", { name: "Manage" }).click();
  await expect(page.getByRole("heading", { name: "Tools & plugins" })).toBeVisible();
  await expect(page.getByText(/No apps connected yet/)).toBeVisible();

  // App detail: real tool list, write tools flagged, Connect disabled.
  await page.getByRole("button", { name: /GitHub/ }).click();
  await expect(page.getByText("search_issues")).toBeVisible();
  await expect(page.getByText("create_issue")).toBeVisible();
  await expect(page.getByText("⚠ needs approval").first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Connect", exact: true })
  ).toBeDisabled();
  await expect(
    page.getByText(/Add GITHUB_PAT to the backend \.env/)
  ).toBeVisible();

  // Back returns to the list.
  await page.getByRole("button", { name: "← All apps" }).click();
  await expect(page.getByRole("button", { name: /Google Calendar/ })).toBeVisible();

  // Sentry without credentials is honest: a disabled "Needs setup" button.
  await page.getByRole("button", { name: /Sentry/ }).click();
  await expect(
    page.getByRole("button", { name: "Needs setup", exact: true })
  ).toBeDisabled();
  await expect(
    page.getByText(/Add SENTRY_AUTH_TOKEN, SENTRY_ORG and SENTRY_PROJECT/)
  ).toBeVisible();
});

test("connections sidebar shows a verified GitHub connection", async ({ page }) => {
  await page.route("**/api/connections", (route) =>
    route.fulfill({
      status: 200,
      json: {
        github: {
          configured: true,
          connected: true,
          account: "test-user",
          name: "Test User",
          avatar_url: null,
          default_repo: "octocat/Hello-World",
          source: "personal_access_token",
          error: null,
          tools: [
            {
              name: "list_issues",
              description: "List issues in a repository",
              write: false,
              available: true,
            },
            {
              name: "create_issue",
              description: "Open a new issue",
              write: true,
              available: false,
            },
          ],
        },
        sentry: sentryOff,
      },
    })
  );

  await page.goto("/");
  await page.getByRole("tab", { name: "Ask API" }).click();

  // A verified connector gets a real switch, on by default for GitHub.
  const githubSwitch = page.getByRole("switch", { name: "Enable GitHub" });
  await expect(githubSwitch).toBeVisible();
  await expect(githubSwitch).toHaveAttribute("aria-checked", "true");

  await page.getByRole("button", { name: "Manage" }).click();
  await page.getByRole("button", { name: /GitHub/ }).click();

  // Real state, but the personal handle is masked until revealed.
  await expect(page.getByText("@t••••").first()).toBeVisible();
  await expect(page.getByText("@test-user")).toHaveCount(0);
  await expect(page.getByText("Connected").first()).toBeVisible();

  await expect(page.getByRole("button", { name: /✓ Connected/ })).toBeDisabled();
  await page.getByRole("button", { name: "Reveal account" }).first().click();
  await expect(page.getByText("@test-user").first()).toBeVisible();
  await expect(page.getByText("list_issues")).toBeVisible();
  await expect(page.getByText("live").first()).toBeVisible();
  await expect(page.getByText("create_issue")).toBeVisible();
  await expect(page.getByText("⚠ needs approval").first()).toBeVisible();
  await expect(page.getByText("Default repo:")).toBeVisible();
  await expect(page.getByText("octocat/Hello-World")).toBeVisible();
});

test("connections sidebar shows a connected Google account", async ({ page }) => {
  await page.route("**/api/connections", (route) =>
    route.fulfill({
      status: 200,
      json: {
        github: githubOff,
        google: {
          configured: true,
          connected: true,
          account: "me@example.com",
          expires_at: "2026-11-20T12:00:00+00:00",
          error: null,
          apps: ["calendar", "gmail"],
          scopes: [],
          tools: [
            {
              app: "calendar",
              name: "list_events",
              description: "List events in a date range",
              write: false,
              available: true,
            },
            {
              app: "calendar",
              name: "create_event",
              description: "Schedule a new event",
              write: true,
              available: false,
            },
            {
              app: "gmail",
              name: "search_threads",
              description: "Search mail with Gmail query syntax",
              write: false,
              available: true,
            },
            {
              app: "gmail",
              name: "create_draft",
              description: "Create a draft email",
              write: true,
              available: false,
            },
          ],
        },
        sentry: sentryOff,
      },
    })
  );

  await page.goto("/");
  await page.getByRole("tab", { name: "Ask API" }).click();

  // Calendar and Gmail are switchable, but off by default for new users.
  const calendarSwitch = page.getByRole("switch", { name: "Enable Google Calendar" });
  const gmailSwitch = page.getByRole("switch", { name: "Enable Gmail" });
  await expect(calendarSwitch).toHaveAttribute("aria-checked", "false");
  await expect(gmailSwitch).toHaveAttribute("aria-checked", "false");

  // The privacy note explains what leaves the app when they are switched on.
  await expect(
    page.getByText(/sent to the configured LLM provider/)
  ).toBeVisible();

  await calendarSwitch.click();
  await expect(calendarSwitch).toHaveAttribute("aria-checked", "true");

  // Both Google apps share the one OAuth grant, so both read Connected.
  // The email is masked until the reader reveals it.
  await page.getByRole("button", { name: "Manage" }).click();
  await page.getByRole("button", { name: /Google Calendar/ }).click();
  await expect(page.getByText("m••••@example.com").first()).toBeVisible();
  await expect(page.getByText("me@example.com")).toHaveCount(0);
  await expect(page.getByText("Connected").first()).toBeVisible();

  // Calendar detail: only calendar tools, live badge, real disconnect button.
  await expect(page.getByRole("button", { name: /✓ Connected/ })).toBeDisabled();
  await page.getByRole("button", { name: "Reveal account" }).first().click();
  await expect(page.getByText("me@example.com").first()).toBeVisible();
  await expect(page.getByText("list_events")).toBeVisible();
  await expect(page.getByText("live").first()).toBeVisible();
  await expect(page.getByText("create_event")).toBeVisible();
  await expect(page.getByText("⚠ needs approval").first()).toBeVisible();
  await expect(page.getByText("search_threads")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Disconnect Google" })
  ).toBeVisible();

  // Gmail detail: its own tools only.
  await page.getByRole("button", { name: "← All apps" }).click();
  await page.getByRole("button", { name: /Gmail/ }).click();
  await expect(page.getByText("search_threads")).toBeVisible();
  await expect(page.getByText("list_events")).toHaveCount(0);
  await expect(page.getByText("create_draft")).toBeVisible();
});

test("connections sidebar shows a connected Sentry project", async ({ page }) => {
  await page.route("**/api/connections", (route) =>
    route.fulfill({
      status: 200,
      json: {
        github: githubOff,
        google: googleOff,
        sentry: {
          configured: true,
          connected: true,
          account: "acme",
          org: "acme",
          project: "checkout-api",
          source: "auth_token",
          error: null,
          tools: [
            {
              name: "list_issues",
              description: "Unresolved issues in the project, newest first",
              write: false,
              available: true,
            },
            {
              name: "get_issue_event",
              description: "Latest event for one issue",
              write: false,
              available: true,
            },
            {
              name: "search_events",
              description: "Events matching an endpoint URL",
              write: false,
              available: true,
            },
          ],
        },
      },
    })
  );

  await page.goto("/");
  await page.getByRole("tab", { name: "Ask API" }).click();

  await page.getByRole("button", { name: "Manage" }).click();
  // The real org/project from the token, not a hardcoded label.
  await expect(page.getByText("acme/checkout-api").first()).toBeVisible();

  await page.getByRole("button", { name: /Sentry/ }).click();
  await expect(page.getByText("Project:")).toBeVisible();
  await expect(page.getByText("acme/checkout-api").first()).toBeVisible();
  await expect(page.getByText("list_issues")).toBeVisible();
  await expect(page.getByText("search_events")).toBeVisible();
  // Read-only: no write tool and no approval badge.
  await expect(page.getByText("⚠ needs approval")).toHaveCount(0);
  await expect(
    page.getByText(/Using the server-side SENTRY_AUTH_TOKEN/)
  ).toBeVisible();
});

const MARKDOWN_ANSWER = [
  "**Short answer**",
  "",
  "Send an `Idempotency-Key` header on every retry. [KB-IDEMP]",
  "",
  "1. Generate a unique key per operation",
  "2. Reuse the same key when retrying",
  "",
  "```bash",
  "curl -H 'Idempotency-Key: abc123' https://api.example.test/pay",
  "```",
].join("\n");

/** Mock /api/ask with a single Markdown answer and one retrievable source. */
async function mockMarkdownAsk(page: Page, answer: string) {
  await page.route("**/api/ask", async (route) => {
    await route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      body: sse([
        [
          "retrieval",
          {
            chunks: [
              {
                chunk_id: "KB-IDEMP",
                source_title: "Idempotency keys",
                source_url: "https://example.test/idempotency",
                section: "Idempotency",
                page: "",
              },
            ],
            insufficient: false,
          },
        ],
        ["provider", { name: "test:model" }],
        ["token", { text: answer }],
        [
          "done",
          {
            answer,
            citations: ["KB-IDEMP"],
            invalid_citations: [],
            provider: "test:model",
            insufficient: false,
          },
        ],
      ]),
    });
  });
}

async function askQuestion(page: Page, question: string) {
  await page.getByRole("tab", { name: "Ask API" }).click();
  await page.getByPlaceholder(/Ask any API question/).fill(question);
  await page.getByRole("button", { name: "Ask", exact: true }).click();
}

test("Ask API renders safe Markdown with bold, lists, code and citation chips", async ({
  page,
}) => {
  // Raw HTML must never become DOM, even though it is part of the answer.
  await mockMarkdownAsk(
    page,
    `${MARKDOWN_ANSWER}\n\n<img src=x onerror="window.__xss=1">`
  );

  await page.goto("/");
  await askQuestion(page, "How do I make POST retries safe?");

  const thread = page.getByTestId("ask-messages");

  // Bold heading and ordered list.
  await expect(thread.locator("strong", { hasText: "Short answer" })).toBeVisible();
  await expect(thread.locator("ol li")).toHaveCount(2);
  await expect(thread.locator("ol li").first()).toHaveText(
    "Generate a unique key per operation"
  );

  // Fenced code block: dark panel, language label, Copy button.
  const codeBlock = thread.locator(".md-code");
  await expect(codeBlock).toBeVisible();
  await expect(codeBlock.locator(".md-code-head span")).toHaveText("bash");
  await expect(codeBlock.getByRole("button", { name: "Copy code" })).toBeVisible();
  await expect(codeBlock.locator("code")).toContainText(
    "Idempotency-Key: abc123"
  );

  // Inline code stays a pill, not a block.
  await expect(thread.locator("p code", { hasText: "Idempotency-Key" })).toBeVisible();

  // Citation marker becomes a chip that links to the retrieved source.
  const citation = thread.getByRole("link", { name: "KB-IDEMP" }).first();
  await expect(citation).toBeVisible();
  await expect(citation).toHaveAttribute(
    "href",
    "https://example.test/idempotency"
  );

  // No raw HTML was injected or executed.
  await expect(thread.locator("img, script")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
});

test("Ask API copies a fenced code block", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await mockMarkdownAsk(page, MARKDOWN_ANSWER);

  await page.goto("/");
  await askQuestion(page, "How do I make POST retries safe?");

  const codeBlock = page.getByTestId("ask-messages").locator(".md-code");
  const copy = codeBlock.getByRole("button", { name: "Copy code" });
  await copy.click();
  await expect(copy).toHaveText("Copied");

  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard).toBe(
    "curl -H 'Idempotency-Key: abc123' https://api.example.test/pay"
  );
});

test("Ask API keeps the composer visible with a long answer", async ({ page }) => {
  const longAnswer = [
    "**Long answer**",
    "",
    ...Array.from(
      { length: 40 },
      (_, index) => `${index + 1}. Step ${index + 1}: keep retries idempotent.`
    ),
  ].join("\n");
  await mockMarkdownAsk(page, longAnswer);

  await page.goto("/");
  await askQuestion(page, "How do I make POST retries safe?");
  await expect(page.getByText("Long answer", { exact: true })).toBeVisible();

  const composer = page.getByPlaceholder(/Ask any API question/);
  const askButton = page.getByRole("button", { name: "Ask", exact: true });
  await expect(composer).toBeVisible();
  await expect(askButton).toBeVisible();

  // The composer sits inside the viewport, not pushed below it by the answer.
  const viewport = page.viewportSize()!;
  const box = await composer.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);

  // The thread scrolls internally instead of growing the page.
  const metrics = await page.getByTestId("ask-messages").evaluate((node) => ({
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
  }));
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
});

test("Ask API legend badges are compact pills aligned with their text", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "Ask API" }).click();

  const legend = page.locator("section").filter({
    has: page.getByRole("heading", { name: "How to read an answer" }),
  });
  await expect(legend).toBeVisible();

  const badges = [
    legend.getByText("⚡ Live tool", { exact: true }),
    legend.getByText("📖 From the docs", { exact: true }),
    legend.getByText("⚠ Partial", { exact: true }),
  ];

  for (const badge of badges) {
    await expect(badge).toBeVisible();
    const box = await badge.boundingBox();
    expect(box).not.toBeNull();
    // Fixed ~24px pill height: never stretched to the description height.
    expect(box!.height).toBeLessThanOrEqual(28);
  }

  // Every description starts at the same left edge (grid columns align).
  const descriptions = legend.locator("div.grid > p");
  await expect(descriptions).toHaveCount(3);
  const lefts = await descriptions.evaluateAll((nodes) =>
    nodes.map((node) => Math.round(node.getBoundingClientRect().left))
  );
  expect(new Set(lefts).size).toBe(1);
});

// ── Chats sidebar: grouped history, search, restore, rename, delete, drawer ──

type HistoryTurn = {
  turn_id: string;
  created_at: string;
  question: string;
  title: string;
  answer: string;
  provider: string | null;
  tool: string | null;
  tool_label: string | null;
  citations: unknown[];
};

function daysAgo(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(12, 0, 0, 0);
  return date.toISOString();
}

function savedChats(): HistoryTurn[] {
  return [
    {
      turn_id: "turn-today",
      created_at: daysAgo(0),
      question: "How do I make POST retries safe?",
      title: "Idempotent retries",
      answer: "Use an Idempotency-Key header.",
      provider: "test:model",
      tool: null,
      tool_label: null,
      citations: [],
    },
    {
      turn_id: "turn-yesterday",
      created_at: daysAgo(1),
      question: "When is my next calendar event?",
      title: "Calendar sync",
      answer: "Your next event is at 3pm.",
      provider: "test:model",
      tool: "gcal_events",
      tool_label: "calendar · next week",
      citations: [],
    },
    {
      turn_id: "turn-week",
      created_at: daysAgo(3),
      question: "What does this DNS record resolve to?",
      title: "DNS lookup",
      answer: "It resolves to 93.184.216.34.",
      provider: "test:model",
      tool: "dns",
      tool_label: "dns · example.test",
      citations: [],
    },
    {
      turn_id: "turn-old",
      created_at: daysAgo(30),
      question: "Explain cursor pagination",
      title: "Old pagination question",
      answer: "Use an opaque cursor.",
      provider: "test:model",
      tool: null,
      tool_label: null,
      citations: [],
    },
  ];
}

/**
 * Mock the saved-chat endpoints, including the real PATCH/DELETE mutations.
 * Returns the log of mutations the UI made, e.g. "DELETE turn-today".
 */
async function mockChatHistory(page: Page, turns: HistoryTurn[] = savedChats()) {
  let current = turns;
  const requests: string[] = [];

  await page.route("**/api/ask/history", (route) =>
    route.fulfill({ status: 200, json: { turns: current } })
  );

  await page.route("**/api/ask/history/*", async (route) => {
    const request = route.request();
    const id = new URL(request.url()).pathname.split("/").pop() ?? "";
    if (request.method() === "PATCH") {
      const body = request.postDataJSON() as { title: string };
      requests.push(`PATCH ${id} ${body.title}`);
      current = current.map((turn) =>
        turn.turn_id === id ? { ...turn, title: body.title } : turn
      );
      await route.fulfill({
        status: 200,
        json: { renamed: true, turn_id: id, title: body.title },
      });
      return;
    }
    if (request.method() === "DELETE") {
      requests.push(`DELETE ${id}`);
      current = current.filter((turn) => turn.turn_id !== id);
      await route.fulfill({ status: 200, json: { deleted: true, turn_id: id } });
      return;
    }
    await route.fulfill({ status: 405, json: {} });
  });

  return requests;
}

test("Ask sidebar groups saved chats and filters them with search", async ({
  page,
}) => {
  await mockNoConnections(page);
  await mockChatHistory(page);

  await page.goto("/");
  await page.getByRole("tab", { name: "Ask API" }).click();

  const sidebar = page.getByRole("complementary", { name: "Chats and tools" });
  await expect(page.getByRole("heading", { name: "Chats" })).toBeVisible();

  // Grouped by local calendar day, newest first.
  for (const group of ["Today", "Yesterday", "Previous 7 days", "Older"]) {
    await expect(sidebar.getByText(group, { exact: true })).toBeVisible();
  }

  const docsRow = sidebar.getByRole("button", {
    name: "Idempotent retries",
    exact: true,
  });
  const toolRow = sidebar.getByRole("button", {
    name: "Calendar sync",
    exact: true,
  });
  await expect(docsRow).toBeVisible();
  await expect(toolRow).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: "Old pagination question", exact: true })
  ).toBeVisible();

  // Teal dot = docs, purple dot = live tool.
  await expect(docsRow.locator("span.bg-teal-500")).toHaveCount(1);
  await expect(toolRow.locator("span.bg-violet-500")).toHaveCount(1);
  await expect(sidebar.getByText("From the docs", { exact: true })).toBeVisible();
  await expect(sidebar.getByText("Live tool", { exact: true })).toBeVisible();

  // Search filters client-side and drops empty groups.
  const search = page.getByLabel("Search chats");
  await search.fill("calendar");
  await expect(toolRow).toBeVisible();
  await expect(docsRow).toHaveCount(0);
  await expect(sidebar.getByText("Today", { exact: true })).toHaveCount(0);

  await search.fill("nothing matches this");
  await expect(sidebar.getByText(/No chats match/)).toBeVisible();

  await search.fill("");
  await expect(docsRow).toBeVisible();
});

test("Ask sidebar restores a saved chat and marks it current", async ({ page }) => {
  await mockNoConnections(page);
  await mockChatHistory(page);

  await page.goto("/");
  await page.getByRole("tab", { name: "Ask API" }).click();

  const row = page.getByRole("complementary", { name: "Chats and tools" }).getByRole(
    "button",
    { name: "Idempotent retries", exact: true }
  );
  await row.click();

  const thread = page.getByTestId("ask-messages");
  await expect(thread.getByText("How do I make POST retries safe?")).toBeVisible();
  await expect(thread.getByText("Use an Idempotency-Key header.")).toBeVisible();
  await expect(row).toHaveAttribute("aria-current", "page");
});

test("Ask sidebar renames and deletes a saved chat", async ({ page }) => {
  await mockNoConnections(page);
  const requests = await mockChatHistory(page);

  await page.goto("/");
  await page.getByRole("tab", { name: "Ask API" }).click();

  const sidebar = page.getByRole("complementary", { name: "Chats and tools" });
  await sidebar
    .getByRole("button", { name: "Chat options: Idempotent retries" })
    .click();
  await page.getByRole("menuitem", { name: "Rename" }).click();

  const input = page.getByLabel("Chat title");
  await expect(input).toHaveValue("Idempotent retries");
  await input.fill("Retry playbook");
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect(
    sidebar.getByRole("button", { name: "Retry playbook", exact: true })
  ).toBeVisible();
  expect(requests).toContain("PATCH turn-today Retry playbook");

  // Delete asks for confirmation, then removes the row and calls the API.
  await sidebar
    .getByRole("button", { name: "Chat options: Retry playbook" })
    .click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByText(/removes it from the database/)).toBeVisible();
  await page.getByRole("button", { name: "Delete chat" }).click();

  await expect(
    sidebar.getByRole("button", { name: "Retry playbook", exact: true })
  ).toHaveCount(0);
  expect(requests).toContain("DELETE turn-today");
});

test("Ask sidebar collapse state persists after a reload", async ({ page }) => {
  await mockNoConnections(page);

  await page.goto("/");
  await page.getByRole("tab", { name: "Ask API" }).click();
  await expect(page.getByRole("heading", { name: "Chats" })).toBeVisible();

  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.getByRole("heading", { name: "Chats" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();

  // The choice is remembered in localStorage, so it survives a reload.
  await page.reload();
  await page.getByRole("tab", { name: "Ask API" }).click();
  await expect(page.getByRole("heading", { name: "Chats" })).toBeHidden();

  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(page.getByRole("heading", { name: "Chats" })).toBeVisible();
});

test("Ask sidebar is a focus-trapped drawer on narrow screens", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await mockNoConnections(page);
  await mockChatHistory(page);

  await page.goto("/");
  await page.getByRole("tab", { name: "Ask API" }).click();

  // Closed by default on a phone-sized viewport: off-screen and inert.
  const drawer = page.locator("#ask-chat-sidebar");
  const content = page.getByTestId("ask-sidebar-content");
  await expect.poll(async () => (await drawer.boundingBox())?.x ?? 0).toBeLessThan(0);
  await expect(content).toHaveAttribute("inert", "");

  await page.getByRole("button", { name: "Open chat sidebar" }).click();
  await expect(page.getByRole("heading", { name: "Chats" })).toBeVisible();
  await expect(content).not.toHaveAttribute("inert", "");

  await expect(drawer).toBeVisible();
  const box = await drawer.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeLessThan(60);
  expect(box!.width).toBeLessThanOrEqual(320);

  // Focus moves into the drawer (focus trap starts here).
  await expect
    .poll(() =>
      page.evaluate(() => {
        const panel = document.querySelector("#ask-chat-sidebar");
        return Boolean(panel && panel.contains(document.activeElement));
      })
    )
    .toBe(true);

  await page.keyboard.press("Escape");
  await expect.poll(async () => (await drawer.boundingBox())?.x ?? 0).toBeLessThan(0);
  await expect(content).toHaveAttribute("inert", "");
});
