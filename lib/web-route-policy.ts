const STATIC_SESSION_COLLECTION_SEGMENTS = new Set([
  "search",
  "batch-delete",
]);

const STATIC_AGENT_COLLECTION_SEGMENTS = new Set([
  "new",
  "running",
  "debug",
]);

function decodePathSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function extractScopedSessionIdFromApiPath(pathname: string): string | null {
  if (pathname.startsWith("/api/sessions/")) {
    const rest = pathname.slice("/api/sessions/".length);
    const segment = rest.split("/", 1)[0];
    if (!segment || STATIC_SESSION_COLLECTION_SEGMENTS.has(segment)) return null;
    return decodePathSegment(segment);
  }
  if (pathname.startsWith("/api/agent/")) {
    const rest = pathname.slice("/api/agent/".length);
    const segment = rest.split("/", 1)[0];
    if (!segment || STATIC_AGENT_COLLECTION_SEGMENTS.has(segment)) return null;
    return decodePathSegment(segment);
  }
  return null;
}

export function extractScopedTerminalIdFromApiPath(pathname: string): string | null {
  if (!pathname.startsWith("/api/terminal/")) return null;
  const rest = pathname.slice("/api/terminal/".length);
  const segment = rest.split("/", 1)[0];
  return segment ? decodePathSegment(segment) : null;
}

export function isMemberAllowedApiRoute(pathname: string, method: string): boolean {
  const m = method.toUpperCase();

  // Public / self-service account routes
  if (pathname === "/api/web-auth") return m === "GET" || m === "POST" || m === "DELETE";
  if (pathname === "/api/web-users") return m === "GET" || m === "POST"; // admin-only actions blocked in route
  if (pathname === "/api/health") return m === "GET";
  if (pathname === "/api/home") return m === "GET";
  if (pathname === "/api/runtime-version") return m === "GET";
  if (pathname === "/api/web-plugins") return m === "GET";

  // Scoped workspace / filesystem / git / terminal routes
  if (pathname === "/api/default-cwd") return m === "POST";
  if (pathname === "/api/cwd/browse") return m === "GET";
  if (pathname === "/api/cwd/validate") return m === "GET" || m === "POST";
  if (pathname.startsWith("/api/files/")) return m === "GET" || m === "POST";
  if (pathname === "/api/file-index") return m === "GET";
  if (pathname === "/api/open-in-explorer") return m === "GET" || m === "POST";
  if (pathname.startsWith("/api/git/")) return m === "GET" || m === "POST";
  if (pathname === "/api/worktrees") return m === "GET" || m === "POST" || m === "DELETE";
  if (pathname === "/api/terminal") return m === "POST";
  if (pathname.startsWith("/api/terminal/")) return m === "GET" || m === "POST" || m === "DELETE";

  // Sessions & Agents (explicitly exclude /api/agent/debug; includes POST /api/sessions/*/handoff)
  if (pathname === "/api/sessions" || pathname.startsWith("/api/sessions/")) {
    return m === "GET" || m === "HEAD" || m === "POST" || m === "PATCH" || m === "DELETE";
  }
  if (pathname === "/api/agent/debug" || pathname.startsWith("/api/agent/debug/")) {
    return false;
  }
  if (pathname === "/api/agent/new") return m === "POST";
  if (pathname === "/api/agent/running") return m === "GET";
  if (pathname.startsWith("/api/agent/")) {
    return m === "GET" || m === "HEAD" || m === "POST" || m === "DELETE";
  }

  // Read-only catalog / UI status / multiplex SSE needed by normal chat UI
  if (pathname === "/api/models") return m === "GET";
  if (pathname === "/api/skills") return m === "GET";
  if (pathname === "/api/execution-engines" || pathname === "/api/execution-engines/connections" || pathname === "/api/execution-engines/codex-image") {
    return m === "GET";
  }
  if (pathname === "/api/events/multiplex") return m === "GET";
  if (pathname === "/api/ui-settings/browser-title" || pathname === "/api/ui-settings/browser-title/events") {
    return m === "GET";
  }
  if (pathname === "/api/project-trust") return m === "GET";
  if (pathname === "/api/queue-modes") return m === "GET";
  if (pathname === "/api/notices") return m === "GET";
  if (pathname === "/api/usage/ledger" || pathname === "/api/usage/pricing" || pathname === "/api/provider-usage/query") {
    return m === "GET";
  }
  if (pathname === "/api/session-addon-updates") return m === "GET";
  if (pathname === "/api/session-completions/viewed") return m === "POST";
  if (pathname === "/api/hidden-projects") return m === "GET" || m === "POST";
  if (pathname === "/api/user-ui-state") return m === "GET" || m === "PUT";
  if (pathname === "/api/enhancement-state") return m === "GET" || m === "HEAD";
  if (pathname === "/api/enhancement-state/operations") return m === "POST";
  if (pathname === "/api/archive-intent-fence") return m === "GET" || m === "POST";
  if (pathname === "/api/archive-operations") return m === "POST";
  if (pathname === "/api/collaboration" || pathname === "/api/durable") return m === "GET";
  if (pathname === "/api/push/config") return m === "GET";
  if (pathname === "/api/push/subscribe") return m === "POST";
  if (pathname === "/api/omp-features") return m === "GET";
  if (pathname === "/api/staged-edits") return m === "GET" || m === "POST";
  if (pathname === "/api/share" || pathname.startsWith("/api/share/")) {
    return m === "GET" || m === "HEAD" || m === "POST" || m === "DELETE";
  }
  if (pathname === "/api/portals/probe") return m === "POST";

  // Deny-by-default for all admin/privileged endpoints (models-config, http-proxy, tools, auth, updates, diagnostics, mcp, skills, plugins, learning, notifications, swarm, subagents, write config endpoints)
  return false;
}
