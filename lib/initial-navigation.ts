import type { TabOpen } from "./tab-session";

export type NavEngine = "pi" | "codex" | "acp";

function sessionEngineOf(sessionId: string): NavEngine {
  if (sessionId === "codex" || sessionId.startsWith("codex:")) return "codex";
  if (sessionId === "acp" || sessionId.startsWith("acp:")) return "acp";
  return "pi";
}

export interface InitialNavigation {
  requestedCwd: string | null;
  engine?: NavEngine;
  sessionId: string | null;
  sidebarCollapsed: boolean;
}

export function withoutCwdParameter(search: string): string {
  const params = new URLSearchParams(search);
  if (!params.has("cwd")) return search.replace(/^\?/, "");
  params.delete("cwd");
  return params.toString();
}

export function getInitialNavigation(
  searchParams: Pick<URLSearchParams, "get">,
): InitialNavigation {
  const requestedCwd = searchParams.get("cwd")?.trim() || null;

  const sessionId = requestedCwd ? null : (searchParams.get("session") || null);
  const hint = searchParams.get("engine");
  const engine: NavEngine | undefined = hint === "pi" || hint === "codex" || hint === "acp"
    ? (sessionId ? sessionEngineOf(sessionId) : hint)
    : undefined;

  return {
    ...(engine ? { engine } : {}),
    requestedCwd,
    sessionId,
    sidebarCollapsed: searchParams.get("sidebar") === "collapsed",
  };
}

export function withTabOpen(
  navigation: InitialNavigation,
  tabOpen: TabOpen | null,
  options: { isReload?: boolean } = {},
): InitialNavigation {
  if (options.isReload && navigation.requestedCwd && !navigation.sessionId && tabOpen?.kind === "session"
    && (!navigation.engine || navigation.engine === sessionEngineOf(tabOpen.sessionId))) {
    const engine = sessionEngineOf(tabOpen.sessionId);
    return { ...navigation, requestedCwd: null, sessionId: tabOpen.sessionId, engine };
  }
  if (options.isReload && navigation.requestedCwd && !navigation.sessionId && tabOpen?.kind === "new"
    && tabOpen.cwd !== navigation.requestedCwd
    && (!navigation.engine || navigation.engine === tabOpen.engine)) {
    return { ...navigation, requestedCwd: tabOpen.cwd, ...(tabOpen.engine ? { engine: tabOpen.engine } : {}) };
  }
  if (navigation.requestedCwd && !navigation.engine && tabOpen?.kind === "new"
    && tabOpen.cwd === navigation.requestedCwd && tabOpen.engine) {
    return { ...navigation, engine: tabOpen.engine };
  }
  if (navigation.requestedCwd || navigation.sessionId || !tabOpen
    || (navigation.engine && (tabOpen.kind === "session"
      ? sessionEngineOf(tabOpen.sessionId) : tabOpen.engine) !== navigation.engine)) {
    return navigation;
  }
  if (tabOpen.kind === "session") {
    return { ...navigation, sessionId: tabOpen.sessionId };
  }
  return { ...navigation, requestedCwd: tabOpen.cwd, ...(tabOpen.engine ? { engine: tabOpen.engine } : {}) };
}

/** A route/tab selection outranks the shared default for new tabs. */
export function navigationEngine(navigation: InitialNavigation): NavEngine | undefined {
  return navigation.sessionId
    ? sessionEngineOf(navigation.sessionId)
    : navigation.engine;
}
