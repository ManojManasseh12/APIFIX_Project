"""Which connector group owns a routed tool, and how to name it to a user.

The router and the Ask route both need this mapping: the router must never
hand back a tool from a group the chat switched off, and Ask re-checks the
same rule as a second fence. Keeping it in one place stops the two from
drifting apart.

``None`` means "always-on helper" (time, epoch, decode, dns, ip) — those are
not connector-backed and have no switch.
"""

from __future__ import annotations

GROUP_LABELS = {
    "github": "GitHub",
    "sentry": "Sentry",
    "google-calendar": "Google Calendar",
    "gmail": "Gmail",
}


def tool_group(tool_name: str, args: dict | None = None) -> str | None:
    """The switchable connector group that owns ``tool_name``."""
    if tool_name.startswith("github_"):
        return "github"
    if tool_name.startswith("sentry_"):
        return "sentry"
    if tool_name.startswith("gcal_"):
        return "google-calendar"
    if tool_name == "gmail_search":
        return "gmail"
    if tool_name == "google_write":
        return "google-calendar" if (args or {}).get("action") == "event" else "gmail"
    return None


def group_label(group: str) -> str:
    """Human name for an error message ("google-calendar" → "Google Calendar")."""
    return GROUP_LABELS.get(group, group)
