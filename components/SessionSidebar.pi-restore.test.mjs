import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { transform } from "esbuild";

const source = await readFile(new URL("./SessionSidebar.tsx", import.meta.url), "utf8");
const start = source.indexOf("  const restoreExplicitSessionByLookup =");
const end = source.indexOf("  // Restore an explicit Codex or ACP link", start);
assert.ok(start >= 0 && end > start, "Pi restore effect is present");
const effectSource = source.slice(start, end);
const executable = (await transform(effectSource, { loader: "tsx", target: "es2022" })).code;

const id = "synthetic-work-session";
const odoo = { id: "synthetic-odoo-session", cwd: "/synthetic/odoo", projectKey: "/synthetic/odoo" };
const work = { id, cwd: "/synthetic/work", projectKey: "/synthetic/work", path: "/synthetic/work/session.jsonl" };
const flush = () => new Promise((resolve) => setImmediate(resolve));

function harness(fetchImpl, search = `?session=${encodeURIComponent(id)}`) {
  const events = [];
  const context = {
    AbortController,
    AbortSignal,
    Error,
    Promise,
    URLSearchParams,
    window: { location: { search } },
    executionEngine: "pi",
    initialSessionId: id,
    skipInitialProjectSelection: false,
    restoredRef: { current: false },
    selectedSessionId: null,
    selectedCatalogCandidateRef: { current: null },
    fetch: fetchImpl,
    useCallback(fn) { return fn; },
    useEffect(effect) { context.restoreEffect = effect; },
    onSessionDeleted() {},
    onInitialRestoreDone() {},
    setInitialRestoreError(value) { events.push(["error", value]); },
    setAllSessions(update) { events.push(["catalog", update([odoo]).map((session) => session.id)]); },
    setSelectedCwd(cwd) { events.push(["cwd", cwd]); },
    onSelectSession(session, isRestore) { events.push(["select", session.id, isRestore]); },
  };
  vm.createContext(context);
  vm.runInContext(executable, context);
  return { context, events };
}

test("Pi refresh restores the exact Work session from metadata when the first catalogue contains only Odoo", async () => {
  let requested = "";
  const { context, events } = harness(async (url, options) => {
    requested = url;
    assert.equal(options.cache, "no-store");
    return { ok: true, json: async () => ({ sessionId: id, exists: true, info: work }) };
  });

  context.restoreEffect();
  await flush();

  assert.match(requested, /\/api\/sessions\/synthetic-work-session\?lookup=1&restore=1$/);
  assert.equal(context.restoredRef.current, true);
  assert(events.some((event) => event[0] === "cwd" && event[1] === work.cwd));
  assert(events.some((event) => event[0] === "select" && event[1] === id && event[2] === true));
  assert(events.some((event) => event[0] === "catalog" && event[1].includes(id)));
  assert.equal(events.some((event) => event[0] === "cwd" && event[1] === odoo.cwd), false);
});

test("tab-memory restore can resolve with an empty URL without borrowing another tab's project", async () => {
  const { context, events } = harness(async () => ({ ok: true, json: async () => ({ info: work }) }), "");

  context.restoreEffect();
  await flush();

  assert.equal(context.restoredRef.current, true);
  assert(events.some((event) => event[0] === "select" && event[1] === id));
  assert.equal(events.some((event) => event[0] === "cwd" && event[1] === odoo.cwd), false);
});

test("a late Pi metadata response cannot replace navigation to another URL", async () => {
  let resolve;
  const { context, events } = harness(() => new Promise((done) => { resolve = done; }));

  context.restoreEffect();
  context.window.location.search = "?session=synthetic-other-session";
  resolve({ ok: true, json: async () => ({ info: work }) });
  await flush();

  assert.equal(context.restoredRef.current, false);
  assert.equal(events.some((event) => event[0] === "select"), false);
  assert.equal(events.some((event) => event[0] === "cwd"), false);
});

test("a missing Pi session keeps the requested identity and reports a safe error", async () => {
  const { context, events } = harness(async () => ({ ok: false, status: 404 }));

  context.restoreEffect();
  await flush();

  assert.equal(context.restoredRef.current, false);
  assert.equal(events.some((event) => event[0] === "select"), false);
  assert(events.some((event) => event[0] === "error" && /会话不存在/.test(event[1])));
});
