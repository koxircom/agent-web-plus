import type { RecentProject } from "./project-groups";

export type HiddenProject = { engine: "pi" | "codex" | "acp"; connectionId: string | null; key: string; root: string };

export function projectScope(engine: "pi" | "codex" | "acp", connectionId?: string | null): Pick<HiddenProject, "engine" | "connectionId"> {
  return { engine, connectionId: engine === "codex" ? (connectionId || "legacy") : null };
}

export function sameProject(a: HiddenProject, b: HiddenProject): boolean {
  return a.engine === b.engine && a.connectionId === b.connectionId && a.key === b.key;
}

export function filterHiddenProjects(projects: readonly RecentProject[], hidden: readonly HiddenProject[], scope: Pick<HiddenProject, "engine" | "connectionId">): RecentProject[] {
  return projects.filter(project => !hidden.some(entry => sameProject(entry, {...scope, ...project})));
}
