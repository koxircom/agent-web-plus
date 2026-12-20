import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { selectSessionReadRuntime } from "../../../../lib/session-read-source.ts";

const routeSource = await readFile(new URL("./route.ts", import.meta.url), "utf8");
const routeFile = ts.createSourceFile("route.ts", routeSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const handlerDeclaration = routeFile.statements.find((statement) =>
  ts.isFunctionDeclaration(statement) && statement.name?.text === "handleGet",
);
assert.ok(handlerDeclaration, "the route's real GET handler is present");
const { outputText } = ts.transpileModule(`(${handlerDeclaration.getText(routeFile)})`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});

function makeHarness({ fingerprint = "stable-fingerprint", runtimeInfo = null } = {}) {
  const state = {
    fingerprintValues: Array.isArray(fingerprint) ? [...fingerprint] : [fingerprint],
    fingerprint,
    runtimeInfo,
    header: { type: "session", id: "synthetic-work-session", cwd: "/synthetic/work", timestamp: "2026-11-27T00:00:00.000Z" },
  };
  const calls = { fingerprints: 0, projectInfo: 0, history: 0, snapshot: 0 };
  const context = {
    URL,
    URLSearchParams,
    Boolean,
    Date,
    Error,
    Number,
    String,
    Promise,
    Response,
    NextResponse: { json: (body, init) => Response.json(body, init) },
    isCodexSessionId: () => false,
    startServerPerf: () => ({ span() {} }),
    getRpcSession: () => null,
    selectSessionReadRuntime,
    resolveSessionPath: async () => "/synthetic/work/session.jsonl",
    getSessionFileFingerprint: () => {
      calls.fingerprints += 1;
      return state.fingerprintValues.shift() ?? state.fingerprint;
    },
    readSessionHeader: () => state.header,
    statSync: () => ({ isFile: () => true, mtimeMs: Date.parse("2026-11-27T00:01:00.000Z") }),
    getRpcSessionInfos: () => state.runtimeInfo ? [state.runtimeInfo] : [],
    attachSessionProjectInfo: async (sessions) => {
      calls.projectInfo += 1;
      return sessions.map((session) => ({ ...session, projectRoot: "/synthetic/work", projectKey: "/synthetic/work" }));
    },
    sessionSnapshotChanged(message) { return Object.assign(new Error(message), { statusCode: 409 }); },
    GUARD_VERSION: "test-guard",
    HistoryAbortedError: class HistoryAbortedError extends Error {},
    getSessionHistoryPool: () => { calls.history += 1; throw new Error("history must not be read"); },
    buildSessionDetailSnapshot: () => { calls.snapshot += 1; throw new Error("snapshot must not be built"); },
    console,
  };
  const handleGet = new Script(outputText).runInNewContext(context);
  return { state, calls, handleGet };
}

async function invoke(harness, id = "synthetic-work-session") {
  const request = new Request(`http://localhost/api/sessions/${encodeURIComponent(id)}?lookup=1&restore=1`);
  return harness.handleGet(request, { params: Promise.resolve({ id }) });
}

test("Pi restore lookup returns exact session and project identity from the file header without loading history", async () => {
  const harness = makeHarness();

  const response = await invoke(harness);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(body.sessionId, "synthetic-work-session");
  assert.equal(body.info.id, "synthetic-work-session");
  assert.equal(body.info.cwd, "/synthetic/work");
  assert.equal(body.info.projectKey, "/synthetic/work");
  assert.equal(body.info.detailsPending, true);
  assert.equal(harness.calls.fingerprints, 2, "file identity is checked both before and after async project resolution");
  assert.equal(harness.calls.projectInfo, 1);
  assert.equal(harness.calls.history, 0);
  assert.equal(harness.calls.snapshot, 0);
});

test("Pi restore lookup rejects a file replaced while project metadata resolves", async () => {
  const harness = makeHarness({ fingerprint: ["before-resolution", "replaced-during-resolution"] });

  const response = await invoke(harness);
  const body = await response.json();

  assert.equal(response.status, 409);
  assert.match(body.error, /文件发生变化/);
  assert.equal(harness.calls.history, 0);
  assert.equal(harness.calls.snapshot, 0);
});

test("Pi restore lookup ignores an idle runtime snapshot older than the persisted header", async () => {
  const staleRuntimeInfo = {
    path: "/synthetic/work/session.jsonl", id: "synthetic-work-session", cwd: "/synthetic/old-cwd",
    created: "2026-11-27T00:00:00.000Z", modified: "2026-11-27T00:00:00.000Z",
    messageCount: 1, firstMessage: "stale", transient: false,
  };
  const harness = makeHarness({ runtimeInfo: staleRuntimeInfo });

  const response = await invoke(harness);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.info.cwd, "/synthetic/work");
  assert.equal(harness.calls.projectInfo, 1);
});

test("Pi restore lookup uses the live runtime metadata for a transient session", async () => {
  const runtimeInfo = {
    path: "", id: "synthetic-work-session", cwd: "/synthetic/work", created: "2026-11-27T00:00:00.000Z",
    modified: "2026-11-27T00:00:00.000Z", messageCount: 1, firstMessage: "synthetic", transient: true,
  };
  // A live wrapper lets the handler identify an in-memory-only session without
  // resolving or probing a persisted file.
  const wrapper = { isAlive: () => true, isRunning: () => true, hasUnpersistedSession: () => true };
  const context = {
    URL, URLSearchParams, Boolean, Date, Error, Number, String, Promise, Response,
    NextResponse: { json: (body, init) => Response.json(body, init) },
    isCodexSessionId: () => false,
    startServerPerf: () => ({ span() {} }),
    getRpcSession: () => wrapper,
    selectSessionReadRuntime,
    resolveSessionPath: async () => null,
    getSessionFileFingerprint: () => { throw new Error("transient restore must not read a file"); },
    readSessionHeader: () => { throw new Error("transient restore must not read a header"); },
    statSync: () => { throw new Error("transient restore must not stat a file"); },
    getRpcSessionInfos: () => [runtimeInfo],
    attachSessionProjectInfo: async (sessions) => sessions.map((session) => ({ ...session, projectKey: "/synthetic/work" })),
    sessionSnapshotChanged(message) { return Object.assign(new Error(message), { statusCode: 409 }); },
    GUARD_VERSION: "test-guard",
    HistoryAbortedError: class HistoryAbortedError extends Error {},
    getSessionHistoryPool: () => { throw new Error("history must not be read"); },
    buildSessionDetailSnapshot: () => { throw new Error("snapshot must not be built"); },
    console,
  };
  const liveHarness = { handleGet: new Script(outputText).runInNewContext(context) };

  const response = await invoke(liveHarness);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.info.id, runtimeInfo.id);
  assert.equal(body.info.transient, true);
  assert.equal(body.info.projectKey, "/synthetic/work");
});
