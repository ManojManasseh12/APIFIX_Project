import { authHeaders } from "./supabase";
import type { ChatToolsResponse, ConnectionsResponse } from "../types";

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE_URL}${normalizedPath}`;
}

/**
 * fetch() with the Supabase Auth bearer token attached automatically.
 * The token lives in the auth project's session; nothing is verified or
 * stored here — the backend does the actual JWT verification (401 back
 * means "sign in again").
 */
export async function authedFetch(
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  for (const [key, value] of Object.entries(await authHeaders())) {
    headers.set(key, value);
  }
  const response = await fetch(apiUrl(path), { ...init, headers });
  if (response.status === 401) {
    throw new Error("Your session has expired — please sign in again.");
  }
  return response;
}

/** Connection status for the Ask sidebar (never includes the token). */
export async function getConnections(): Promise<ConnectionsResponse> {
  const response = await authedFetch("/api/connections");
  if (!response.ok) {
    throw new Error(`Connections request failed: ${response.status}`);
  }
  return (await response.json()) as ConnectionsResponse;
}

/** Google's consent URL; the browser navigates to it. */
export async function startGoogleConnect(): Promise<string> {
  const response = await authedFetch("/api/connections/google/start");
  if (!response.ok) {
    let detail = `Google connect failed: ${response.status}`;
    try {
      const body = await response.json();
      if (body?.detail) detail = String(body.detail);
    } catch {
      // keep the status-based message
    }
    throw new Error(detail);
  }
  const body = (await response.json()) as { auth_url?: string };
  if (!body.auth_url) {
    throw new Error("The backend did not return a Google sign-in URL.");
  }
  return body.auth_url;
}

/** Forget this user's Google grant (tokens are deleted server-side). */
export async function disconnectGoogle(): Promise<void> {
  const response = await authedFetch("/api/connections/google", { method: "DELETE" });
  if (!response.ok) {
    throw new Error(`Disconnect failed: ${response.status}`);
  }
}

/** The tool switches saved for one chat (null when it was never configured). */
export async function getChatTools(
  sessionId: string
): Promise<ChatToolsResponse> {
  const response = await authedFetch(
    `/api/ask/chats/${encodeURIComponent(sessionId)}/tools`
  );
  if (!response.ok) {
    throw new Error(`Chat tools request failed: ${response.status}`);
  }
  return (await response.json()) as ChatToolsResponse;
}

/** Remember one chat's switches so they follow the conversation. */
export async function saveChatTools(
  sessionId: string,
  enabledTools: string[]
): Promise<void> {
  const response = await authedFetch(
    `/api/ask/chats/${encodeURIComponent(sessionId)}/tools`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled_tools: enabledTools }),
    }
  );
  if (!response.ok) {
    throw new Error(`Saving chat tools failed: ${response.status}`);
  }
}
