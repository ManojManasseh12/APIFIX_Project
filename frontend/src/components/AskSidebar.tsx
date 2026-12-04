import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { MCP_APPS, statusBadgeClass, statusLabel } from "../data/mcpApps";
import type { McpApp } from "../data/mcpApps";
import type {
  AskTurnSummary,
  ConnectionTool,
  ConnectionsResponse,
  GitHubConnection,
  GoogleConnection,
  SentryConnection,
} from "../types";

/**
 * ChatGPT-style Ask sidebar.
 *
 * Desktop: an in-flow 300px column that collapses to a 64px icon rail.
 * Mobile (<1024px): a slide-over drawer with a backdrop, focus trap and Esc.
 *
 * Chats are grouped by date and can be searched, renamed and deleted. The
 * Tools & plugins section only shows a switch for a connector the backend
 * really controls; everything else keeps an honest status label.
 */

/** Mask an email or @handle until the reader chooses to reveal it. */
function maskAccount(value: string): string {
  if (value.startsWith("@")) {
    const handle = value.slice(1);
    return handle ? `@${handle.slice(0, 1)}••••` : "••••";
  }
  if (value.includes("@")) {
    const [local, domain] = value.split("@");
    if (!local || !domain) return "••••";
    return `${local.slice(0, 1)}••••@${domain}`;
  }
  // Plain org/project slugs (e.g. acme/api) are identifiers, not accounts.
  return value;
}

function MaskedAccount({
  value,
  className = "",
}: {
  value: string;
  className?: string;
}) {
  const [revealed, setRevealed] = useState(false);
  const masked = maskAccount(value);
  // Org/project slugs are not private, so render them plainly (no eye icon).
  if (masked === value) {
    return <span className={`truncate ${className}`.trim()}>{value}</span>;
  }
  return (
    <span
      role="button"
      tabIndex={0}
      onClick={(event) => {
        event.stopPropagation();
        setRevealed((current) => !current);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          setRevealed((current) => !current);
        }
      }}
      aria-label={revealed ? "Hide account" : "Reveal account"}
      title={revealed ? "Click to hide" : "Click to reveal"}
      className={`inline-flex max-w-full cursor-pointer items-center gap-1 rounded text-left align-middle ${className}`.trim()}
    >
      <span className="truncate">{revealed ? value : masked}</span>
      <svg
        className="h-2.5 w-2.5 shrink-0 opacity-60"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    </span>
  );
}

function displayTitle(turn: AskTurnSummary): string {
  return (turn.title?.trim() || turn.question || "Untitled chat").trim();
}

function dayStart(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

type TurnGroup = { label: string; turns: AskTurnSummary[] };

/** Today / Yesterday / Previous 7 days / Older, in that order. */
function groupTurns(turns: AskTurnSummary[]): TurnGroup[] {
  const now = new Date();
  const today = dayStart(now);
  const yesterday = today - 24 * 60 * 60 * 1000;
  const weekAgo = today - 7 * 24 * 60 * 60 * 1000;
  const buckets: Record<string, AskTurnSummary[]> = {
    Today: [],
    Yesterday: [],
    "Previous 7 days": [],
    Older: [],
  };

  for (const turn of turns) {
    const parsed = new Date(turn.created_at);
    if (Number.isNaN(parsed.getTime())) {
      buckets.Older.push(turn);
      continue;
    }
    const day = dayStart(parsed);
    if (day === today) buckets.Today.push(turn);
    else if (day === yesterday) buckets.Yesterday.push(turn);
    else if (day >= weekAgo) buckets["Previous 7 days"].push(turn);
    else buckets.Older.push(turn);
  }

  return Object.entries(buckets)
    .filter(([, items]) => items.length > 0)
    .map(([label, items]) => ({ label, turns: items }));
}

function initialsOf(email: string | null): string {
  if (!email) return "LW";
  return email.slice(0, 2).toUpperCase();
}

function isGoogleApp(app: McpApp): boolean {
  return app.id === "google-calendar" || app.id === "gmail";
}

export function AskSidebar({
  open,
  onToggle,
  onClose,
  connections,
  connectionsError,
  onConnectGoogle,
  onDisconnectGoogle,
  googleBusy,
  history,
  historyLoading,
  activeTurnId,
  busy,
  onSelectTurn,
  onNewChat,
  onRenameTurn,
  onDeleteTurn,
  toolPrefs,
  onToggleTool,
  userEmail = null,
  onSignOut,
}: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  connections: ConnectionsResponse | null;
  connectionsError: string | null;
  onConnectGoogle: () => void;
  onDisconnectGoogle: () => void;
  googleBusy: boolean;
  history: AskTurnSummary[];
  historyLoading: boolean;
  activeTurnId: string | null;
  busy: boolean;
  onSelectTurn: (turn: AskTurnSummary) => void;
  onNewChat: () => void;
  onRenameTurn: (turnId: string, title: string) => Promise<void>;
  onDeleteTurn: (turnId: string) => Promise<void>;
  toolPrefs: Record<string, boolean>;
  onToggleTool: (id: string, enabled: boolean) => void;
  userEmail?: string | null;
  onSignOut?: () => void;
}) {
  const [view, setView] = useState<"chats" | "manage" | "detail">("chats");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [appQuery, setAppQuery] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [accountMenu, setAccountMenu] = useState(false);
  const [isNarrow, setIsNarrow] = useState<boolean>(
    () => typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches
  );
  const panelRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const github = connections?.github ?? null;
  const google = connections?.google ?? null;
  const sentry = connections?.sentry ?? null;
  const statusUnavailable = !connections && Boolean(connectionsError);
  const selected = MCP_APPS.find((app) => app.id === selectedId) ?? null;

  // A closed drawer is only translated off-screen, so make sure its controls
  // are not reachable with Tab (or exposed to assistive tech) until it opens.
  useEffect(() => {
    const node = contentRef.current;
    if (!node) return;
    if (open) node.removeAttribute("inert");
    else node.setAttribute("inert", "");
  }, [open]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 1023px)");
    const update = () => setIsNarrow(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  // Escape closes the open menu / confirm / rename before the whole drawer.
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (renamingId) {
        setRenamingId(null);
        return;
      }
      if (confirmId) {
        setConfirmId(null);
        return;
      }
      if (menuFor) {
        setMenuFor(null);
        return;
      }
      if (accountMenu) {
        setAccountMenu(false);
        return;
      }
      if (isNarrow) onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, renamingId, confirmId, menuFor, accountMenu, isNarrow, onClose]);

  // Mobile drawer: focus trap + Esc (Esc is handled above).
  useEffect(() => {
    if (!open || !isNarrow) return;
    const panel = panelRef.current;
    if (!panel) return;

    const focusables = () =>
      Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((element) => element.offsetParent !== null);

    focusables()[0]?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Tab") return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, isNarrow]);

  // Clicking away closes an open row menu or account menu.
  useEffect(() => {
    if (!menuFor && !accountMenu) return;
    function onPointerDown(event: MouseEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-chat-menu]") || target?.closest("[data-account-menu]")) {
        return;
      }
      setMenuFor(null);
      setAccountMenu(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [menuFor, accountMenu]);

  // Focus the first item when a row menu opens.
  useEffect(() => {
    if (!menuFor) return;
    const frame = requestAnimationFrame(() => {
      menuRef.current
        ?.querySelector<HTMLElement>('[role="menuitem"]')
        ?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [menuFor]);

  function isConnected(app: McpApp): boolean {
    if (app.id === "github") return Boolean(github?.connected);
    if (app.id === "sentry") return Boolean(sentry?.connected);
    if (isGoogleApp(app)) return Boolean(google?.connected);
    return false;
  }

  function providerError(app: McpApp): string | null {
    if (app.id === "github") return github?.error ?? null;
    if (app.id === "sentry") return sentry?.error ?? null;
    if (isGoogleApp(app)) return google?.error ?? null;
    return null;
  }

  function badgeFor(app: McpApp): { label: string; className: string } {
    if (isConnected(app)) {
      return {
        label: "Connected",
        className: "border-emerald-200 bg-emerald-50 text-emerald-700",
      };
    }
    if (providerError(app)) {
      return {
        label: "Error",
        className: "border-amber-200 bg-amber-50 text-amber-700",
      };
    }
    return { label: statusLabel(app.status), className: statusBadgeClass(app.status) };
  }

  function accountFor(app: McpApp): string | null {
    if (app.id === "github") return github?.account ? `@${github.account}` : null;
    if (app.id === "sentry")
      return sentry?.org && sentry?.project
        ? `${sentry.org}/${sentry.project}`
        : null;
    if (isGoogleApp(app)) return google?.account ?? null;
    return null;
  }

  const term = query.trim().toLowerCase();
  const filteredHistory = term
    ? history.filter(
        (turn) =>
          displayTitle(turn).toLowerCase().includes(term) ||
          turn.question.toLowerCase().includes(term)
      )
    : history;
  const groups = groupTurns(filteredHistory);

  const appTerm = appQuery.trim().toLowerCase();
  const filteredApps = MCP_APPS.filter(
    (app) =>
      !appTerm ||
      app.name.toLowerCase().includes(appTerm) ||
      app.tagline.toLowerCase().includes(appTerm)
  );
  const connectedApps = filteredApps.filter((app) => isConnected(app));

  function openApp(appId: string) {
    setSelectedId(appId);
    setView("detail");
  }

  function startChat(turn: AskTurnSummary) {
    if (busy) return;
    onSelectTurn(turn);
    setMenuFor(null);
    setConfirmId(null);
    if (isNarrow) onClose();
  }

  function startNewChat() {
    if (busy) return;
    onNewChat();
    setMenuFor(null);
    setConfirmId(null);
    if (isNarrow) onClose();
  }

  function beginRename(turn: AskTurnSummary) {
    setRenamingId(turn.turn_id);
    setRenameText(displayTitle(turn));
    setMenuFor(null);
    setActionError(null);
  }

  async function saveRename(turn: AskTurnSummary) {
    const title = renameText.trim();
    if (!title) return;
    try {
      await onRenameTurn(turn.turn_id, title);
      setRenamingId(null);
      setActionError(null);
    } catch (error) {
      setActionError((error as Error)?.message ?? "Could not rename this chat.");
    }
  }

  async function confirmDelete(turn: AskTurnSummary) {
    try {
      await onDeleteTurn(turn.turn_id);
      setConfirmId(null);
      setActionError(null);
    } catch (error) {
      setActionError((error as Error)?.message ?? "Could not delete this chat.");
    }
  }

  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')
    );
    if (items.length === 0) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "ArrowDown"
        ? items[(index + 1) % items.length]
        : items[(index - 1 + items.length) % items.length];
    next?.focus();
  }

  const collapsed = !open;

  return (
    <>
      {open && (
        <button
          type="button"
          className="fixed inset-0 z-30 cursor-default bg-slate-900/40 lg:hidden"
          onClick={onClose}
          aria-label="Close chat sidebar"
          tabIndex={-1}
        />
      )}

      <aside
        ref={panelRef}
        id="ask-chat-sidebar"
        aria-label="Chats and tools"
        aria-hidden={!open && isNarrow ? true : undefined}
        className={[
          "ask-sidebar-anim z-40 flex shrink-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs transition-all duration-200",
          // Mobile: slide-over drawer.
          "fixed bottom-3 left-3 top-3 w-[300px] max-w-[85vw]",
          open ? "translate-x-0" : "-translate-x-[calc(100%+1.5rem)]",
          // Desktop: in-flow, full-height column, 300px ↔ 64px rail.
          "lg:static lg:inset-auto lg:translate-x-0 lg:h-full",
          open ? "lg:w-[300px]" : "lg:w-16",
        ].join(" ")}
      >
        {/* ── Expanded panel ───────────────────────────────────────────── */}
        <div
          ref={contentRef}
          data-testid="ask-sidebar-content"
          className={
            open ? "flex h-full min-h-0 flex-col" : "flex h-full min-h-0 flex-col lg:hidden"
          }
        >
          {view === "detail" && selected ? (
            <AppDetail
              app={selected}
              onBack={() => setView("manage")}
              github={github}
              google={google}
              sentry={sentry}
              statusUnavailable={statusUnavailable}
              onConnectGoogle={onConnectGoogle}
              onDisconnectGoogle={onDisconnectGoogle}
              googleBusy={googleBusy}
            />
          ) : view === "manage" ? (
            <>
              <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2.5">
                <button
                  type="button"
                  onClick={() => setView("chats")}
                  className="text-[11px] font-medium text-slate-500 transition hover:text-slate-800"
                >
                  ← Chats
                </button>
                <h2 className="text-xs font-bold text-slate-900">Tools &amp; plugins</h2>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close tools and plugins"
                  className="rounded-lg p-1 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
                >
                  <CloseIcon />
                </button>
              </div>

              <div className="px-4 pt-3">
                <input
                  type="search"
                  value={appQuery}
                  onChange={(event) => setAppQuery(event.target.value)}
                  placeholder="Search tools…"
                  aria-label="Search tools"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-800 outline-none transition-colors placeholder:text-slate-500 focus:border-teal-300 focus:bg-white"
                />
              </div>

              <div className="mt-3 min-h-0 flex-1 overflow-y-auto px-3 pb-2">
                <p className="px-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Connected
                </p>
                {connectedApps.length === 0 ? (
                  <p className="mt-1.5 rounded-xl border border-dashed border-slate-200 px-2.5 py-2 text-[11px] leading-snug text-slate-500">
                    {statusUnavailable
                      ? "Connection status unavailable — is the backend running?"
                      : "No apps connected yet. Open an app below to connect it."}
                  </p>
                ) : (
                  <ul className="mt-1.5 space-y-1">
                    {connectedApps.map((app) => (
                      <li key={app.id}>
                        <button
                          type="button"
                          onClick={() => openApp(app.id)}
                          className="flex w-full items-center gap-2.5 rounded-xl border border-emerald-100 bg-emerald-50/50 px-2 py-2 text-left transition-colors hover:bg-emerald-50 dark:border-emerald-400/20 dark:bg-emerald-500/10 dark:hover:bg-emerald-500/15"
                        >
                          <AppIcon app={app} size="sm" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[11px] font-semibold text-slate-800">
                              {app.name}
                            </span>
                            <span className="block truncate text-[10px] text-slate-500">
                              {accountFor(app) ? (
                                <MaskedAccount value={accountFor(app)!} />
                              ) : (
                                app.tagline
                              )}
                            </span>
                          </span>
                          <span className="shrink-0 whitespace-nowrap rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-700">
                            Connected
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                <p className="mt-4 px-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Available
                </p>
                {filteredApps.length === 0 ? (
                  <p className="mt-2 px-1 text-[11px] text-slate-500">
                    No tool matches “{appQuery.trim()}”.
                  </p>
                ) : (
                  <ul className="mt-1.5 space-y-1">
                    {filteredApps
                      .filter((app) => !isConnected(app))
                      .map((app) => {
                        const badge = badgeFor(app);
                        return (
                          <li key={app.id}>
                            <button
                              type="button"
                              onClick={() => openApp(app.id)}
                              className="flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition-colors hover:bg-slate-50"
                            >
                              <AppIcon app={app} size="sm" />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-[11px] font-semibold text-slate-800">
                                  {app.name}
                                </span>
                                <span className="block truncate text-[10px] text-slate-500">
                                  {app.tagline}
                                </span>
                              </span>
                              <span
                                className={`shrink-0 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[9px] font-semibold ${badge.className}`}
                              >
                                {badge.label}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                  </ul>
                )}
              </div>

              <p className="mt-auto border-t border-slate-100 px-4 py-2.5 text-[10px] leading-snug text-slate-500">
                {statusUnavailable
                  ? "Connection status unavailable — start the backend to see real state."
                  : "Read-only tools only. Write actions need explicit approval."}
              </p>
            </>
          ) : (
            <>
              {/* Header */}
              <div className="shrink-0 border-b border-slate-100 px-3 pb-2.5 pt-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-slate-900">Chats</h2>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={onToggle}
                      aria-expanded={open}
                      aria-controls="ask-chat-sidebar"
                      aria-label="Collapse sidebar"
                      title="Collapse sidebar"
                      className="hidden rounded-lg border border-slate-200 p-1.5 text-slate-500 transition hover:border-slate-300 hover:text-slate-800 lg:inline-flex"
                    >
                      <PanelIcon />
                    </button>
                    <button
                      type="button"
                      onClick={onClose}
                      aria-label="Close sidebar"
                      className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 lg:hidden"
                    >
                      <CloseIcon />
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={startNewChat}
                  disabled={busy}
                  aria-label="New chat"
                  title="New chat (Ctrl/Cmd+K)"
                  aria-keyshortcuts="Control+K Meta+K"
                  className="mt-2.5 flex w-full items-center justify-center gap-2 rounded-xl border border-teal-600 bg-teal-600 px-3 py-2 text-[11px] font-bold text-white transition-colors hover:bg-teal-700 disabled:cursor-not-allowed disabled:border-slate-300 disabled:bg-slate-200 disabled:text-slate-500"
                >
                  <PlusIcon />
                  New chat
                  <kbd className="ml-auto rounded border border-white/30 px-1 text-[9px] font-semibold opacity-80">
                    ⌘K
                  </kbd>
                </button>

                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search chats"
                  aria-label="Search chats"
                  className="mt-2 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-800 outline-none transition-colors placeholder:text-slate-500 focus:border-teal-300 focus:bg-white"
                />
              </div>

              {/* History list */}
              <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
                {actionError && (
                  <p role="alert" className="mx-1 mb-2 rounded-lg bg-rose-50 px-2 py-1.5 text-[10px] text-rose-700">
                    {actionError}
                  </p>
                )}

                {historyLoading ? (
                  <ul className="space-y-1.5" aria-hidden="true">
                    {[0, 1, 2, 3].map((i) => (
                      <li key={i} className="h-8 animate-pulse rounded-lg bg-slate-100" />
                    ))}
                  </ul>
                ) : groups.length === 0 ? (
                  <p className="mx-2 mt-2 rounded-xl border border-dashed border-slate-200 px-2.5 py-3 text-[11px] leading-snug text-slate-500">
                    {history.length === 0
                      ? "No saved chats yet. Answers are saved automatically."
                      : `No chats match “${query.trim()}”.`}
                  </p>
                ) : (
                  groups.map((group) => (
                    <div key={group.label} className="mb-1">
                      <p className="px-2 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                        {group.label}
                      </p>
                      <ul className="space-y-0.5">
                        {group.turns.map((turn) => {
                          const active = activeTurnId === turn.turn_id;
                          const title = displayTitle(turn);
                          return (
                            <li key={turn.turn_id} className="group/chat relative">
                              {renamingId === turn.turn_id ? (
                                <form
                                  onSubmit={(event) => {
                                    event.preventDefault();
                                    void saveRename(turn);
                                  }}
                                  className="rounded-lg border border-teal-300 bg-white p-1.5"
                                >
                                  <input
                                    autoFocus
                                    value={renameText}
                                    onChange={(event) => setRenameText(event.target.value)}
                                    onKeyDown={(event) => {
                                      if (event.key === "Escape") {
                                        setRenamingId(null);
                                      }
                                    }}
                                    aria-label="Chat title"
                                    className="w-full rounded-md border border-slate-200 px-2 py-1 text-[11px] text-slate-800 outline-none focus:border-teal-400"
                                  />
                                  <div className="mt-1 flex justify-end gap-1">
                                    <button
                                      type="button"
                                      onClick={() => setRenamingId(null)}
                                      className="rounded px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 hover:bg-slate-100"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="submit"
                                      disabled={!renameText.trim()}
                                      className="rounded bg-teal-600 px-1.5 py-0.5 text-[10px] font-semibold text-white disabled:bg-slate-300"
                                    >
                                      Save
                                    </button>
                                  </div>
                                </form>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => startChat(turn)}
                                    disabled={busy}
                                    aria-current={active ? "page" : undefined}
                                    aria-label={title}
                                    title={title}
                                    className={`flex w-full items-center gap-2 rounded-lg py-2 pl-2 pr-8 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                                      active
                                        ? "bg-teal-50 text-teal-800 ring-1 ring-teal-200"
                                        : "text-slate-700 hover:bg-slate-50"
                                    }`}
                                  >
                                    <span
                                      aria-hidden="true"
                                      className={`h-2 w-2 shrink-0 rounded-full ${
                                        turn.tool ? "bg-violet-500" : "bg-teal-500"
                                      }`}
                                    />
                                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium leading-snug">
                                      {title}
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setMenuFor((current) =>
                                        current === turn.turn_id ? null : turn.turn_id
                                      )
                                    }
                                    aria-label={`Chat options: ${title}`}
                                    aria-haspopup="menu"
                                    aria-expanded={menuFor === turn.turn_id}
                                    className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-500 opacity-0 transition hover:bg-slate-100 hover:text-slate-800 focus:opacity-100 group-hover/chat:opacity-100 max-lg:opacity-100"
                                  >
                                    <MoreIcon />
                                  </button>
                                </>
                              )}

                              {menuFor === turn.turn_id && (
                                <div
                                  ref={menuRef}
                                  role="menu"
                                  aria-label={`${title} options`}
                                  data-chat-menu
                                  onKeyDown={onMenuKeyDown}
                                  className="absolute right-1 top-8 z-20 w-32 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-lg"
                                >
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => beginRename(turn)}
                                    className="flex w-full items-center px-2.5 py-1.5 text-left text-[11px] text-slate-700 hover:bg-slate-50 focus:bg-slate-50 focus:outline-none"
                                  >
                                    Rename
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setConfirmId(turn.turn_id);
                                      setMenuFor(null);
                                    }}
                                    className="flex w-full items-center px-2.5 py-1.5 text-left text-[11px] text-rose-700 hover:bg-rose-50 focus:bg-rose-50 focus:outline-none dark:text-rose-300 dark:hover:bg-rose-500/10 dark:focus:bg-rose-500/10"
                                  >
                                    Delete
                                  </button>
                                </div>
                              )}

                              {confirmId === turn.turn_id && (
                                <div className="mx-1 my-1 rounded-lg border border-rose-200 bg-rose-50 p-2">
                                  <p className="text-[10px] leading-snug text-rose-800">
                                    Delete “{title}”? This removes it from the database.
                                  </p>
                                  <div className="mt-1.5 flex justify-end gap-1">
                                    <button
                                      type="button"
                                      onClick={() => setConfirmId(null)}
                                      className="rounded px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-white"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void confirmDelete(turn)}
                                      className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-rose-700"
                                    >
                                      Delete chat
                                    </button>
                                  </div>
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))
                )}

                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-100 px-2 pt-2 text-[10px] text-slate-500">
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className="h-2 w-2 rounded-full bg-teal-500" />
                    From the docs
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden="true" className="h-2 w-2 rounded-full bg-violet-500" />
                    Live tool
                  </span>
                </div>
              </div>

              {/* Tools & plugins */}
              <div className="shrink-0 border-t border-slate-100 px-3 pb-2 pt-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Tools &amp; plugins
                  </h3>
                  <button
                    type="button"
                    onClick={() => setView("manage")}
                    className="text-[10px] font-semibold text-teal-700 transition hover:text-teal-900 dark:text-teal-300 dark:hover:text-teal-200"
                  >
                    Manage
                  </button>
                </div>

                <ul className="mt-1.5">
                  <li className="flex items-center gap-2 rounded-lg px-1.5 py-1.5">
                    <span
                      aria-hidden="true"
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-violet-50 text-violet-700"
                    >
                      <BoltIcon />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-slate-800">
                      Live debug helpers
                    </span>
                    <span className="shrink-0 whitespace-nowrap rounded-full border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[9px] font-semibold text-slate-500">
                      Always on
                    </span>
                  </li>
                  {MCP_APPS.filter((app) => app.status !== "coming_soon").map((app) => {
                    const connected = isConnected(app);
                    const switchable = connected;
                    const checked = Boolean(toolPrefs[app.id]);
                    const badge = badgeFor(app);
                    return (
                      <li
                        key={app.id}
                        className="flex items-center gap-2 rounded-lg px-1.5 py-1.5"
                      >
                        <AppIcon app={app} size="sm" />
                        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-slate-800">
                          {app.name}
                        </span>
                        {switchable ? (
                          <Switch
                            checked={checked}
                            label={`Enable ${app.name}`}
                            onChange={(next) => onToggleTool(app.id, next)}
                          />
                        ) : (
                          <span
                            className={`shrink-0 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[9px] font-semibold ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>

                {google?.connected && (
                  <p className="mt-1 px-1.5 text-[10px] leading-snug text-slate-500">
                    Calendar and Gmail are off by default for each new chat. When
                    switched on, your question and the matching events or mail
                    are sent to the configured LLM provider to write the answer.
                  </p>
                )}
              </div>

              {/* Footer */}
              <div className="relative shrink-0 border-t border-slate-100 px-3 py-2.5" data-account-menu>
                <div className="flex items-center gap-2">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[10px] font-bold text-teal-300">
                    {initialsOf(userEmail)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[11px] font-semibold text-slate-800">
                      {userEmail ? <MaskedAccount value={userEmail} /> : "Local workspace"}
                    </p>
                    <p className="text-[10px] text-slate-500">
                      {userEmail ? "Signed in" : "No sign-in required"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAccountMenu((value) => !value)}
                    aria-label="Account settings"
                    aria-haspopup="menu"
                    aria-expanded={accountMenu}
                    className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
                  >
                    <GearIcon />
                  </button>
                </div>

                {accountMenu && (
                  <div
                    role="menu"
                    aria-label="Account settings"
                    className="absolute bottom-12 right-2 z-30 w-52 rounded-xl border border-slate-200 bg-white p-2 shadow-lg"
                  >
                    <p className="px-2 pb-1.5 text-[10px] text-slate-500">
                      {userEmail ? (
                        <>
                          Signed in as <MaskedAccount value={userEmail} />
                        </>
                      ) : (
                        "Local development — auth is off."
                      )}
                    </p>
                    {onSignOut ? (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setAccountMenu(false);
                          onSignOut();
                        }}
                        className="w-full rounded-lg px-2 py-1.5 text-left text-[11px] font-semibold text-slate-700 hover:bg-slate-50 focus:bg-slate-50 focus:outline-none"
                      >
                        Sign out
                      </button>
                    ) : (
                      <p className="px-2 py-1 text-[10px] leading-snug text-slate-500">
                        Sign in to manage connected accounts.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* ── Collapsed rail (desktop only) ─────────────────────────────── */}
        <div
          className={
            collapsed
              ? "hidden h-full flex-col items-center gap-1.5 py-3 lg:flex"
              : "hidden"
          }
        >
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-controls="ask-chat-sidebar"
            aria-label="Expand sidebar"
            title="Expand sidebar"
            className="rounded-lg border border-slate-200 p-1.5 text-slate-500 transition hover:border-slate-300 hover:text-slate-800"
          >
            <PanelIcon />
          </button>
          <button
            type="button"
            onClick={startNewChat}
            disabled={busy}
            aria-label="New chat"
            title="New chat"
            className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 disabled:opacity-40"
          >
            <PlusIcon />
          </button>

          <div className="my-0.5 h-px w-6 bg-slate-200" aria-hidden="true" />
          <div className="flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto">
            {history.slice(0, 12).map((turn) => {
              const title = displayTitle(turn);
              const active = activeTurnId === turn.turn_id;
              return (
                <button
                  key={turn.turn_id}
                  type="button"
                  onClick={() => startChat(turn)}
                  disabled={busy}
                  aria-label={title}
                  aria-current={active ? "page" : undefined}
                  title={title}
                  className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
                    active ? "bg-teal-50 ring-1 ring-teal-200 dark:bg-teal-500/15 dark:ring-teal-400/30" : "hover:bg-slate-100"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-2.5 w-2.5 rounded-full ${
                      turn.tool ? "bg-violet-500" : "bg-teal-500"
                    }`}
                  />
                </button>
              );
            })}
          </div>

          <div className="my-0.5 h-px w-6 bg-slate-200" aria-hidden="true" />
          {MCP_APPS.filter((app) => isConnected(app)).map((app) => (
            <button
              key={app.id}
              type="button"
              onClick={() => {
                onToggle();
                openApp(app.id);
              }}
              aria-label={`Open ${app.name}`}
              title={app.name}
              className="rounded-lg p-1 transition hover:bg-slate-100"
            >
              <AppIcon app={app} size="sm" />
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              onToggle();
              setView("manage");
            }}
            aria-label="Manage tools and plugins"
            title="Manage tools and plugins"
            className="rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
          >
            <GearIcon />
          </button>

          <div className="mt-auto flex h-8 w-8 items-center justify-center rounded-full bg-slate-900 text-[10px] font-bold text-teal-300">
            {initialsOf(userEmail)}
          </div>
        </div>
      </aside>
    </>
  );
}

function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-4 w-8 shrink-0 items-center rounded-full transition-colors ${
        checked ? "bg-teal-600" : "bg-slate-300"
      }`}
    >
      <span
        aria-hidden="true"
        className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${
          checked ? "translate-x-[1.1rem]" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

function PanelIcon() {
  return (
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
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </svg>
  );
}

function CloseIcon() {
  return (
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
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

function PlusIcon() {
  return (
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
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg
      className="h-3.5 w-3.5"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="5" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="19" cy="12" r="1.6" />
    </svg>
  );
}

function GearIcon() {
  return (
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
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </svg>
  );
}

function BoltIcon() {
  return (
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
      <path d="M13 2 3 14h8l-1 8 11-13h-8l1-7z" />
    </svg>
  );
}

function AppIcon({ app, size }: { app: McpApp; size: "sm" | "lg" }) {
  const box = size === "lg" ? "h-10 w-10" : "h-6 w-6";
  const glyph = size === "lg" ? "h-5 w-5" : "h-3 w-3";
  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-lg ${box} ${app.tint}`}
      aria-hidden="true"
    >
      <svg
        className={glyph}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={app.icon} />
      </svg>
    </span>
  );
}

function AppDetail({
  app,
  onBack,
  github,
  google,
  sentry,
  statusUnavailable,
  onConnectGoogle,
  onDisconnectGoogle,
  googleBusy,
}: {
  app: McpApp;
  onBack: () => void;
  github: GitHubConnection | null;
  google: GoogleConnection | null;
  sentry: SentryConnection | null;
  statusUnavailable: boolean;
  onConnectGoogle: () => void;
  onDisconnectGoogle: () => void;
  googleBusy: boolean;
}) {
  const isGithub = app.id === "github";
  const isSentry = app.id === "sentry";
  const googleApp = app.id === "google-calendar" ? "calendar" : app.id === "gmail" ? "gmail" : null;
  const isGoogle = googleApp !== null;

  // One connection object per app keeps the rest of the panel honest and short.
  const connection: GitHubConnection | GoogleConnection | SentryConnection | null =
    isGithub ? github : isGoogle ? google : isSentry ? sentry : null;

  const tools: ConnectionTool[] =
    connection?.tools?.length
      ? isGoogle
        ? connection.tools.filter((tool) => tool.app === googleApp)
        : connection.tools
      : app.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          write: Boolean(tool.write),
          available: !tool.write,
        }));

  const connected = Boolean(connection?.connected);
  const providerError = connection?.error ?? null;
  const rawAccount = connection?.account;
  // GitHub accounts read as @handle everywhere in the UI.
  const account = rawAccount ? (isGithub ? `@${rawAccount}` : rawAccount) : null;
  const configured = Boolean(connection?.configured);

  const status = connected
    ? {
        label: "Connected",
        className: "border-emerald-200 bg-emerald-50 text-emerald-700",
      }
    : providerError
      ? {
          label: "Error",
          className: "border-amber-200 bg-amber-50 text-amber-700",
        }
      : {
          label: statusLabel(app.status),
          className: statusBadgeClass(app.status),
        };

  return (
    <div className="flex min-h-0 flex-1 flex-col px-4 pb-3 pt-3">
      <button
        type="button"
        onClick={onBack}
        className="self-start text-[11px] font-medium text-slate-500 transition hover:text-slate-800"
      >
        ← All apps
      </button>

      <div className="mt-3 flex items-center gap-3">
        <AppIcon app={app} size="lg" />
        <div className="min-w-0">
          <p className="truncate text-sm font-bold text-slate-900">{app.name}</p>
          <p className="truncate text-[11px] text-slate-500">
            {connected && account ? <MaskedAccount value={account} /> : app.tagline}
          </p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <span
          className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-semibold ${status.className}`}
        >
          {status.label}
        </span>
        <span className="whitespace-nowrap rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-slate-500">
          {app.auth === "oauth" ? "OAuth" : "API key"}
        </span>
      </div>

      {isGithub && github?.default_repo && (
        <p className="mt-2 text-[10px] text-slate-500">
          Default repo:{" "}
          <span className="font-mono font-semibold text-slate-700">
            {github.default_repo}
          </span>
        </p>
      )}

      {isSentry && sentry?.org && sentry?.project && (
        <p className="mt-2 text-[10px] text-slate-500">
          Project:{" "}
          <span className="font-mono font-semibold text-slate-700">
            {sentry.org}/{sentry.project}
          </span>
        </p>
      )}

      <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
          Tools
        </p>
        <ul className="mt-1.5 space-y-1.5">
          {tools.map((tool) => (
            <li
              key={tool.name}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5"
            >
              <p className="font-mono text-[10px] font-semibold text-slate-800">
                {tool.name}
                {tool.write ? (
                  <span
                    className="ml-1.5 rounded bg-amber-100 px-1 py-0.5 font-sans text-[9px] font-semibold text-amber-700"
                    title="Changes data — needs explicit approval when enabled"
                  >
                    ⚠ needs approval
                  </span>
                ) : connected && tool.available ? (
                  <span
                    className="ml-1.5 rounded bg-emerald-100 px-1 py-0.5 font-sans text-[9px] font-semibold text-emerald-700"
                    title="Callable now from the Ask tab"
                  >
                    live
                  </span>
                ) : null}
              </p>
              <p className="mt-0.5 text-[10px] leading-snug text-slate-500">
                {tool.description}
              </p>
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-3 border-t border-slate-100 pt-3">
        {connected ? (
          <>
            <button
              type="button"
              disabled
              className="w-full cursor-default rounded-lg bg-emerald-600 px-3 py-2 text-[11px] font-bold text-white"
            >
              ✓ Connected
            </button>
            {account && (
              <p className="mt-1.5 text-[10px] text-slate-500">
                Account: <MaskedAccount value={account} />
              </p>
            )}
            <p className="mt-1.5 text-[10px] leading-snug text-slate-500">
              {isGoogle
                ? "Google tokens are stored encrypted. Read-only in Ask — write actions need the approval flow."
                : isSentry
                  ? "Using the server-side SENTRY_AUTH_TOKEN. Read-only: issues and events only."
                  : "Using the server-side GITHUB_PAT. Read-only in Ask — write actions need the approval flow."}
            </p>
            {isGoogle && (
              <button
                type="button"
                onClick={onDisconnectGoogle}
                disabled={googleBusy}
                className="mt-1.5 w-full rounded-lg border border-slate-200 px-3 py-1.5 text-[10px] font-semibold text-slate-500 transition hover:border-rose-200 hover:text-rose-600 disabled:opacity-50"
              >
                Disconnect Google
              </button>
            )}
          </>
        ) : providerError ? (
          <>
            <button
              type="button"
              onClick={isGoogle ? onConnectGoogle : undefined}
              disabled={!isGoogle || googleBusy}
              className="w-full cursor-not-allowed rounded-lg bg-amber-500 px-3 py-2 text-[11px] font-bold text-white opacity-70"
            >
              {isGoogle ? "Reconnect with Google" : isSentry ? "Check Sentry settings" : "Reconnect needed"}
            </button>
            <p className="mt-1.5 text-[10px] leading-snug text-amber-700 dark:text-amber-300">
              {providerError}
            </p>
          </>
        ) : isGoogle ? (
          <>
            <button
              type="button"
              onClick={onConnectGoogle}
              disabled={!configured || googleBusy || statusUnavailable}
              title={
                statusUnavailable
                  ? "Connection status unavailable — is the backend running?"
                  : configured
                    ? "Open Google's consent screen"
                    : "Add GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and MCP_TOKEN_ENCRYPTION_KEY to the backend .env"
              }
              className="w-full rounded-lg bg-indigo-600 px-3 py-2 text-[11px] font-bold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {googleBusy ? "Opening Google…" : "Connect with Google"}
            </button>
            <p className="mt-1.5 text-[10px] leading-snug text-slate-500">
              {statusUnavailable
                ? "Connection status unavailable — start the backend, then refresh this page."
                : configured
                  ? "Read-only access to Calendar and Gmail. You can disconnect at any time."
                  : "Google OAuth is not configured on the backend yet."}
            </p>
          </>
        ) : isSentry ? (
          <>
            <button
              type="button"
              disabled
              title={
                statusUnavailable
                  ? "Connection status unavailable — is the backend running?"
                  : configured
                    ? "Sentry is configured but not verified yet. Refresh in a moment."
                    : "Add SENTRY_AUTH_TOKEN, SENTRY_ORG and SENTRY_PROJECT to the backend .env, then restart the backend"
              }
              className="w-full cursor-not-allowed rounded-lg bg-purple-600 px-3 py-2 text-[11px] font-bold text-white opacity-50"
            >
              {configured ? "Checking Sentry…" : "Needs setup"}
            </button>
            <p className="mt-1.5 text-[10px] leading-snug text-slate-500">
              {statusUnavailable
                ? "Connection status unavailable — start the backend, then refresh this page."
                : configured
                  ? "Sentry is configured but has not been verified yet."
                  : "Add SENTRY_AUTH_TOKEN, SENTRY_ORG and SENTRY_PROJECT to the backend .env, then restart the backend."}
            </p>
          </>
        ) : (
          <>
            <button
              type="button"
              disabled
              title={
                statusUnavailable
                  ? "Connection status unavailable — is the backend running?"
                  : "Add GITHUB_PAT to the backend .env, then restart the backend"
              }
              className="w-full cursor-not-allowed rounded-lg bg-indigo-600 px-3 py-2 text-[11px] font-bold text-white opacity-50"
            >
              Connect
            </button>
            <p className="mt-1.5 text-[10px] leading-snug text-slate-500">
              {statusUnavailable
                ? "Connection status unavailable — start the backend, then refresh this page."
                : "Add GITHUB_PAT to the backend .env, then restart the backend."}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
