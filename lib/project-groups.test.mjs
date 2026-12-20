import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { filterHiddenProjects, projectScope } = await jiti.import("./hidden-projects.ts");
const { projectIdentityKey } = await jiti.import("./project-identity.ts");
const {
  codexWorkspaceKeyOf,
  codexProjectCatalogMatchesConnection,
  getProjectActivity,
  getCodexRegisteredProjects,
  getRecentProjects,
  isCurrentCodexProjectCatalogGeneration,
  isLegitimateProjectRoot,
  sessionsForProject,
} = await jiti.import("./project-groups.ts");

function session(id, projectRoot, modified) {
  return {
    id,
    path: `${id}.jsonl`,
    cwd: projectRoot,
    projectRoot,
    projectKey: projectIdentityKey(projectRoot, "win32"),
    created: modified,
    modified,
    messageCount: 1,
    firstMessage: id,
  };
}

test("Windows path variants form one recent project using the newest display path", () => {
  const older = session("older", "C:\\Users\\Alex\\Project\\Study\\ELM", "2026-08-12T00:00:00.000Z");
  const newer = session("newer", "c:/users/ALEX/project/study/elm", "2026-08-13T00:00:00.000Z");

  assert.deepEqual(getRecentProjects([older, newer]), [{
    key: older.projectKey,
    root: newer.projectRoot,
  }]);
});

test("project filtering includes every session with the stable identity", () => {
  const first = session("first", "C:\\Users\\Alex\\Project", "2026-08-12T00:00:00.000Z");
  const second = session("second", "c:/users/alex/project/", "2026-08-13T00:00:00.000Z");
  const other = session("other", "D:\\Elsewhere", "2026-08-13T01:00:00.000Z");

  assert.deepEqual(
    sessionsForProject([first, second, other], first.projectKey).map((item) => item.id),
    ["first", "second"],
  );
});

test("the explicitly selected Codex cwd stays visible when its worktree identity differs", () => {
  const root = session("root", "/repo", "2026-08-12T00:00:00.000Z");
  const selected = session("selected", "/repo/child", "2026-08-13T00:00:00.000Z");
  const nested = session("nested", "/repo/child/nested", "2026-08-13T01:00:00.000Z");
  assert.deepEqual(sessionsForProject([root, selected, nested], root.projectKey, selected.cwd).map((item) => item.id), ["root", "selected"]);
  assert.deepEqual(sessionsForProject([root, selected, nested], root.projectKey).map((item) => item.id), ["root"]);
});

test("running and unread counts aggregate under the stable project identity", () => {
  const first = session("first", "C:\\Users\\Alex\\Project", "2026-08-12T00:00:00.000Z");
  const second = session("second", "c:/users/alex/project/", "2026-08-13T00:00:00.000Z");

  const activity = getProjectActivity(
    [first, second],
    new Set(["first", "second"]),
    new Set(["second"]),
  );

  assert.deepEqual(activity.get(first.projectKey), { running: 2, unread: 1 });
  assert.equal(activity.size, 1);
});

test("temporary test directories and system roots are filtered out of recent projects", () => {
  const normal = session("work", "/workspace/work", "2026-11-05T00:00:00.000Z");
  const odoo = session("odoo", "/workspace/odoo", "2026-11-05T01:00:00.000Z");
  const tmp1 = session("tmp1", "/tmp/test-subagent-poc", "2026-11-05T02:00:00.000Z");
  const tmp2 = session("tmp2", "/tmp", "2026-11-05T03:00:00.000Z");
  const ptmp = session("ptmp", "/private/tmp/run", "2026-11-05T04:00:00.000Z");
  const app = session("app", "/app", "2026-11-05T05:00:00.000Z");

  assert.equal(isLegitimateProjectRoot("/tmp/foo"), false);
  assert.equal(isLegitimateProjectRoot("/tmp"), false);
  assert.equal(isLegitimateProjectRoot("/app"), false);
  assert.equal(isLegitimateProjectRoot("/workspace/work"), true);
  assert.equal(isLegitimateProjectRoot("/workspace/odoo"), true);

  const projects = getRecentProjects([normal, odoo, tmp1, tmp2, ptmp, app]);
  assert.deepEqual(
    projects.map((p) => p.root),
    ["/workspace/odoo", "/workspace/work"],
  );
});

test("Codex projects come only from the registered catalog, including projects with no sessions", () => {
  const projects = getCodexRegisteredProjects([
    { key: "synology|work", name: "Work", cwd: "/home/koxir/Work" },
    { key: "synology|odoo", name: "Odoo", cwd: "/home/koxir/odoo" },
    { key: "bad", name: "   ", cwd: "/home/koxir/.codex/worktrees/test" },
    { key: "duplicate", name: "first", cwd: "/registered/first" },
    { key: "duplicate", name: "second", cwd: "/registered/second" },
  ]);

  assert.deepEqual(projects, [
    { key: "synology|work", name: "Work", cwd: "/home/koxir/Work", root: "/home/koxir/Work" },
    { key: "synology|odoo", name: "Odoo", cwd: "/home/koxir/odoo", root: "/home/koxir/odoo" },
  ]);
});

test("Codex project catalog state is fenced by connection identity and generation", () => {
  const current = { connectionId: "synology", generation: 8, status: "ready" };
  assert.equal(codexProjectCatalogMatchesConnection(current, "synology"), true);
  assert.equal(codexProjectCatalogMatchesConnection(current, "other-connection"), false);
  assert.equal(codexProjectCatalogMatchesConnection({ connectionId: null, generation: 1, status: "ready" }, "legacy"), true);
  assert.equal(isCurrentCodexProjectCatalogGeneration(8, 8), true);
  assert.equal(isCurrentCodexProjectCatalogGeneration(7, 8), false);
});

test("Codex project visibility filters by the exact selected connection and registered key", () => {
  const projects = getCodexRegisteredProjects([
    { key: "synology|work", name: "Work", cwd: "/home/koxir/Work" },
    { key: "synology|odoo", name: "Odoo", cwd: "/home/koxir/odoo" },
  ]);
  const hidden = [
    { engine: "codex", connectionId: "synology", key: "synology|work", root: "/home/koxir/Work" },
    { engine: "codex", connectionId: "other-connection", key: "synology|odoo", root: "/home/koxir/odoo" },
  ];
  assert.deepEqual(
    filterHiddenProjects(projects, hidden, projectScope("codex", "synology")).map((project) => project.key),
    ["synology|odoo"],
  );
});

test("Codex session grouping and activity use the exact registered workspace key and keep the session cwd", () => {
  const managed = {
    ...session("managed", "/home/koxir/.codex/worktrees/managed-worktree-1590", "2026-11-25T01:00:00.000Z"),
    codexWorkspaceKey: "synology|work",
  };
  const root = {
    ...session("root", "/home/koxir/Work", "2026-11-24T01:00:00.000Z"),
    codexWorkspaceKey: "synology|work",
  };
  const guessed = {
    ...session("guessed", "/home/koxir/Work/unknown-child", "2026-11-26T01:00:00.000Z"),
    codexWorkspaceKey: "unregistered|project",
  };
  const missing = session("missing-key", "/home/koxir/Work/another-child", "2026-11-26T02:00:00.000Z");

  assert.equal(codexWorkspaceKeyOf(managed), "synology|work");
  assert.deepEqual(sessionsForProject([managed, root, guessed, missing], "synology|work", managed.cwd, "codex"), [managed, root]);
  assert.equal(sessionsForProject([guessed], "synology|work", guessed.cwd, "codex").length, 0);

  const activity = getProjectActivity(
    [managed, root, guessed, missing],
    new Set(["managed", "guessed"]),
    new Set(["root"]),
    { engine: "codex", allowedProjectKeys: new Set(["synology|work", "synology|odoo"]) },
  );
  assert.deepEqual(activity.get("synology|work"), { running: 1, unread: 1 });
  assert.equal(activity.has("unregistered|project"), false);
  assert.equal(activity.has(undefined), false);
});
