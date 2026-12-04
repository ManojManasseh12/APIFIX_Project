import { useEffect, useRef, useState } from "react";
import { apiUrl } from "../lib/api";
import { ProfileSidebar } from "./ProfileSidebar";

export type WorkspaceTab = "dashboard" | "diagnose" | "ask";

type HealthInfo = {
  ok?: boolean;
  service?: string;
  runner?: string;
  retrieval_backend?: string;
  providers?: string[];
  diagnose_engine?: "langgraph" | "legacy";
  database?: string;
};

type Tone = "ok" | "warn" | "bad" | "unknown";

type StatusRow = {
  key: string;
  label: string;
  value: string;
  detail: string;
  tone: Tone;
};

const TABS: { id: WorkspaceTab; label: string; icon: string }[] = [
  { id: "dashboard", label: "Dashboard", icon: "M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" },
  { id: "diagnose", label: "Diagnose", icon: "M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" },
  { id: "ask", label: "Ask API", icon: "M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" },
];

const TONE_DOT: Record<Tone, string> = {
  ok: "bg-emerald-500",
  warn: "bg-amber-500",
  bad: "bg-rose-500",
  unknown: "bg-slate-400",
};

// Chips stay light-on-light in light mode and become tinted in dark mode.
const STATUS_BUTTON: Record<Tone, string> = {
  ok: "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/20",
  warn: "border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 dark:border-amber-400/30 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/20",
  bad: "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-300 dark:hover:bg-rose-500/20",
  unknown:
    "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:text-slate-300",
};

const SUMMARY_TONE: Record<Tone, string> = {
  ok: "text-emerald-600 dark:text-emerald-400",
  warn: "text-amber-600 dark:text-amber-400",
  bad: "text-rose-600 dark:text-rose-400",
  unknown: "text-slate-500",
};

function relativeCheck(ms: number): string {
  if (ms < 60_000) return "just now";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ago`;
}

function capitalise(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function Header({
  activeTab,
  onTabChange,
  userEmail = null,
  onSignOut,
}: {
  activeTab: WorkspaceTab;
  onTabChange: (tab: WorkspaceTab) => void;
  userEmail?: string | null;
  onSignOut?: () => void;
}) {
  // Everything in the status popover comes from the real /api/health.
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [healthError, setHealthError] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const [statusOpen, setStatusOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const statusRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  async function loadHealth() {
    try {
      const response = await fetch(apiUrl("/api/health"), { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as HealthInfo;
      setHealth(data);
      setHealthError(false);
    } catch {
      setHealth(null);
      setHealthError(true);
    } finally {
      const checked = Date.now();
      setCheckedAt(checked);
      setNow(checked);
    }
  }

  // Check once on load and keep the popover fresh while the tab is open.
  useEffect(() => {
    void loadHealth();
    const timer = window.setInterval(() => void loadHealth(), 60_000);
    return () => window.clearInterval(timer);
    // loadHealth only touches stable setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep "Checked just now" honest without refetching.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Close whichever popover is open on an outside click or Escape.
  useEffect(() => {
    if (!statusOpen && !menuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (statusOpen && !statusRef.current?.contains(target)) setStatusOpen(false);
      if (menuOpen && !menuRef.current?.contains(target)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setStatusOpen(false);
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [statusOpen, menuOpen]);

  const loaded = checkedAt !== null;
  const loadFailed = healthError;

  function toneFor(known: boolean): Tone {
    if (loadFailed) return "bad";
    if (!loaded) return "unknown";
    return known ? "ok" : "warn";
  }

  const displayValue = (value: string) =>
    loadFailed ? "Unavailable" : !loaded ? "Checking…" : value;
  const displayDetail = (detail: string) =>
    loadFailed
      ? "the backend did not answer /api/health"
      : !loaded
        ? "contacting /api/health"
        : detail;

  const runnerValue =
    health?.runner === "httpx"
      ? "HTTPX async"
      : health?.runner
        ? health.runner
        : "Unknown";
  const runnerDetail =
    health?.runner === "httpx"
      ? "sends the real API requests"
      : health?.runner
        ? "reported by /api/health"
        : "not reported by /api/health";

  const searchValue =
    health?.retrieval_backend === "supabase"
      ? "PostgreSQL full-text + pgvector"
      : health?.retrieval_backend === "local"
        ? "Chroma + BM25 (local)"
        : "Unknown";
  const searchDetail =
    health?.retrieval_backend === "supabase"
      ? "Supabase, hybrid retrieval"
      : health?.retrieval_backend === "local"
        ? "local hybrid retrieval"
        : "not reported by /api/health";

  const engineValue =
    health?.diagnose_engine === "langgraph"
      ? "LangGraph"
      : health?.diagnose_engine === "legacy"
        ? "Legacy"
        : "Unknown";
  const engineDetail =
    health?.diagnose_engine === "langgraph"
      ? "routes each question to tools or the docs"
      : health?.diagnose_engine === "legacy"
        ? "single streaming pipeline"
        : "not reported by /api/health";

  const providers = health?.providers ?? [];
  const providerValue = providers.length
    ? providers.map(capitalise).join(" → ")
    : "No providers configured";
  const providerDetail = providers.length
    ? "fallback order, the model that answered is shown in the chat"
    : "check the provider API keys";

  const databaseValue =
    health?.database === "supabase"
      ? "Supabase PostgreSQL"
      : health?.database === "sqlite"
        ? "SQLite (local fallback)"
        : "Unknown";
  const databaseDetail =
    health?.database === "supabase"
      ? "configured for this deployment"
      : health?.database === "sqlite"
        ? "local fallback, no Postgres configured"
        : "not reported by /api/health";

  const rows: StatusRow[] = [
    {
      key: "runner",
      label: "Runner",
      value: displayValue(runnerValue),
      detail: displayDetail(runnerDetail),
      tone: toneFor(Boolean(health?.runner)),
    },
    {
      key: "search",
      label: "Search",
      value: displayValue(searchValue),
      detail: displayDetail(searchDetail),
      tone: toneFor(Boolean(health?.retrieval_backend)),
    },
    {
      key: "engine",
      label: "Engine",
      value: displayValue(engineValue),
      detail: displayDetail(engineDetail),
      tone: toneFor(Boolean(health?.diagnose_engine)),
    },
    {
      key: "providers",
      label: "Providers",
      value: displayValue(providerValue),
      detail: displayDetail(providerDetail),
      tone: toneFor(providers.length > 0),
    },
    {
      key: "database",
      label: "Database",
      value: displayValue(databaseValue),
      detail: displayDetail(databaseDetail),
      tone: toneFor(Boolean(health?.database)),
    },
  ];

  const anyBad = rows.some((row) => row.tone === "bad");
  const anyWarn = rows.some((row) => row.tone === "warn");
  const anyUnknown = rows.some((row) => row.tone === "unknown");
  const overallTone: Tone =
    anyBad || health?.ok === false
      ? "bad"
      : anyWarn
        ? "warn"
        : anyUnknown
          ? "unknown"
          : "ok";

  const overallLabel = healthError
    ? "Backend unreachable"
    : health?.ok === false
      ? "Service not OK"
      : !loaded
        ? "Checking status…"
        : overallTone === "warn"
          ? "System degraded"
          : "System status";

  const summary = healthError
    ? "Backend unreachable"
    : health?.ok === false
      ? "Service not OK"
      : !loaded
        ? "Checking…"
        : anyWarn
          ? "Needs attention"
          : "All systems OK";

  const checkedLabel =
    checkedAt === null ? "not yet" : relativeCheck(now - checkedAt);

  function openProfile() {
    setStatusOpen(false);
    setMenuOpen(false);
    setProfileOpen(true);
  }

  return (
    <header className="relative border-b border-slate-200 bg-white">
      {/* One row: logo | tabs (centred) | status + account */}
      <div className="flex items-center justify-between gap-2 px-4 py-2.5 sm:px-6 md:grid md:grid-cols-[1fr_auto_1fr]">
        {/* Brand — left */}
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-950 text-white shadow-xs">
            <svg
              className="h-5 w-5 text-teal-400"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="m3 16 5-7 4 5 5-8 4 6" />
            </svg>
          </div>
          <h1 className="truncate text-lg font-bold tracking-tight text-slate-900">
            APIFix AI
          </h1>
        </div>

        {/* Tabs — centre (desktop) */}
        <nav
          role="tablist"
          aria-label="Workspace sections"
          className="hidden items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1 md:flex"
        >
          {TABS.map((tab) => (
            <button
              key={tab.id}
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => onTabChange(tab.id)}
              className={`flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-all ${
                activeTab === tab.id
                  ? "bg-white text-teal-700 shadow-sm ring-1 ring-slate-200 dark:text-teal-300"
                  : "text-slate-500 hover:text-slate-800"
              }`}
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d={tab.icon} />
              </svg>
              {tab.label}
            </button>
          ))}
        </nav>

        {/* Status + account — right */}
        <div className="flex items-center justify-end gap-2">
          <div ref={statusRef} className="relative">
            <button
              type="button"
              aria-expanded={statusOpen}
              aria-controls="system-status-popover"
              onClick={() => {
                if (!statusOpen) void loadHealth();
                setStatusOpen((open) => !open);
                setMenuOpen(false);
              }}
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold shadow-2xs transition-colors ${STATUS_BUTTON[overallTone]}`}
            >
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full ${TONE_DOT[overallTone]} ${
                  overallTone === "unknown" ? "animate-pulse" : ""
                }`}
              />
              <span className="hidden whitespace-nowrap sm:inline">{overallLabel}</span>
              <span className="sr-only sm:hidden">{overallLabel}</span>
              <svg
                className={`h-3.5 w-3.5 transition-transform ${statusOpen ? "rotate-180" : ""}`}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>

            {statusOpen && (
              <div
                id="system-status-popover"
                role="dialog"
                aria-label="System status"
                className="absolute right-0 top-full z-50 mt-2 w-[30rem] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl max-sm:fixed max-sm:left-3 max-sm:right-3 max-sm:top-16 max-sm:w-auto"
              >
                <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
                  <h2 className="text-sm font-bold text-slate-900">System status</h2>
                  <span className={`text-[11px] font-semibold ${SUMMARY_TONE[overallTone]}`}>
                    {summary}
                  </span>
                </div>

                <div className="divide-y divide-slate-100">
                  {rows.map((row) => (
                    <div
                      key={row.key}
                      className="grid grid-cols-[auto_4.5rem_1fr] items-start gap-x-3 px-4 py-3"
                    >
                      <span
                        aria-hidden="true"
                        className={`mt-1.5 h-2 w-2 rounded-full ${TONE_DOT[row.tone]}`}
                      />
                      <span className="pt-0.5 text-xs font-semibold text-slate-700">
                        {row.label}
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-slate-900">{row.value}</p>
                        <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                          {row.detail}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="border-t border-slate-100 px-4 py-2.5 text-[11px] text-slate-500">
                  Checked {checkedLabel} · from{" "}
                  <span className="font-mono">/api/health</span>
                </div>
              </div>
            )}
          </div>

          {userEmail ? (
            <button
              type="button"
              onClick={openProfile}
              title={userEmail}
              aria-label="Open profile"
              className="flex items-center gap-1 rounded-full p-0.5 pr-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-teal-600 text-sm font-bold text-white shadow-sm">
                {userEmail.slice(0, 2).toUpperCase()}
              </span>
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          ) : (
            <div className="h-9 w-9 shrink-0" aria-hidden="true" />
          )}

          {/* Tabs menu on narrow screens; the status stays a popover. */}
          <div ref={menuRef} className="relative md:hidden">
            <button
              type="button"
              aria-label={menuOpen ? "Close sections menu" : "Open sections menu"}
              aria-expanded={menuOpen}
              aria-controls="section-menu"
              onClick={() => {
                setMenuOpen((open) => !open);
                setStatusOpen(false);
              }}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50"
            >
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </button>

            {menuOpen && (
              <div
                id="section-menu"
                role="tablist"
                aria-label="Workspace sections"
                className="absolute right-0 top-full z-50 mt-2 w-44 rounded-xl border border-slate-200 bg-white p-1 shadow-xl"
              >
                {TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === tab.id}
                    onClick={() => {
                      onTabChange(tab.id);
                      setMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold transition ${
                      activeTab === tab.id
                        ? "bg-teal-50 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300"
                        : "text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d={tab.icon} />
                    </svg>
                    {tab.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {userEmail && (
        <ProfileSidebar
          open={profileOpen}
          onClose={() => setProfileOpen(false)}
          onSignOut={async () => {
            setProfileOpen(false);
            await onSignOut?.();
          }}
        />
      )}
    </header>
  );
}
