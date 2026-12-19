'use strict';

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { createJiti } = require("jiti");

const jiti = createJiti(__filename, { tsconfigPaths: true });
const {
  beginFastSessionDeleteImpl,
  executeSessionDeleteImpl,
} = jiti(path.join(__dirname, "../../lib/sidebar/session-actions.ts"));
const {
  deleteArchivedSessionImpl,
} = jiti(path.join(__dirname, "../../lib/sidebar/session-helpers.ts"));
const storeSource = fs.readFileSync(path.join(__dirname, "../../lib/sidebar-decorations-store.ts"), "utf8");

function extractSessionIdFromUrl(url) {
  const m = String(url || "").match(/\/api\/sessions\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

function applyConfirmedSessionDeleteWith(sessionId, deps) {
  deps.markSessionAsDeleted(sessionId);
  deps.markSessionDeleteConfirmed(sessionId);
  deps.cleanupDeletedSessionEverywhere(sessionId);
  deps.cleanupSessionUploadedFiles(sessionId);
  deps.localStorage?.removeItem("pi-enh-scroll:" + sessionId);
  deps.localStorage?.removeItem("pi-enh-draft:" + sessionId);
  if (deps.getCurrentSessionId() === sessionId && deps.window?.location && deps.window?.history?.replaceState) {
    const next = new URL(deps.window.location.href);
    next.searchParams.delete("session");
    deps.window.history.replaceState({}, "", next.pathname + next.search + next.hash);
  }
}

test("native sidebar-decorations-store deleteSessionNative wires executeSessionDeleteImpl directly", () => {
  assert.match(storeSource, /export async function deleteSessionNative\(/);
  assert.match(storeSource, /executeSessionDeleteImpl\(/);
  assert.match(storeSource, /markSessionDeleteConfirmed\(id\)/);
  assert.match(storeSource, /cleanupDeletedSessionEverywhere\(id\)/);
  assert.match(storeSource, /notifySessionDeleted\(id\)/);
});

const origin = "https://offline.invalid";
const id = "codex:offline-fixture";
const endpoint = "/api/sessions/" + encodeURIComponent(id);

function fixture({ body = '{"ok":true}', status = 200, url = origin + endpoint, refused = false, cacheOn = false,
  switchOnNotify = false } = {}) {
  const effects = [];
  const toasts = [];
  const calls = { gate: 0, send: 0, parse: 0 };
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const rawResponse = {
    status, ok: status === 200, url, redirected: false,
    headers: { get: () => "application/json" },
    clone: () => ({ json: async () => { calls.parse++; return JSON.parse(body); } }),
  };
  function effect(name, target) { assert.equal(target, id); effects.push(name); }
  const location = new URL(origin + "/?session=" + encodeURIComponent(id));
  const bindings = {
    URL, URLSearchParams, sessionDeleteIcon: "",
    window: { location,
      history: { replaceState(_s, _t, address) { location.href = new URL(address, location).href; } },
      __PI_ENH_SESSION_DELETED__: target => {
        effect("notify", target);
        if (switchOnNotify) location.searchParams.set("session", "other-session");
      },
    },
    isPluginEnabled: () => cacheOn,
    ensureSessionIngestedBeforeDelete: async target => {
      assert.equal(target, id); calls.gate++;
      if (refused) throw new Error("fixture refused");
    },
    originalWindowFetch: null,
    baseFetch: async (address, init) => {
      assert.equal(address, endpoint); assert.equal(init.method, "DELETE");
      assert.equal(init.redirect, "error"); assert.equal(calls.gate, 1);
      calls.send++; await pending; return rawResponse;
    },
    markSessionAsDeleted: target => effect("hide", target),
    markSessionDeleteConfirmed: target => effect("confirm", target),
    cleanupDeletedSessionEverywhere: target => effect("cache", target),
    cleanupSessionUploadedFiles: target => effect("uploads", target),
    localStorage: { removeItem: key => { effects.push(key); } },
    requestSessionListRefresh: () => effects.push("refresh"),
    getCurrentSessionId: () => location.searchParams.get("session"),
    showToast: text => toasts.push(text), escapeHtml: text => text,
    knownSessionsMap: new Map(), getOrCreateSessionEntry: () => ({}),
  };
  const activeSingleSessionDeletes = new Set();
  const applyConfirmedSessionDelete = (deletedId) => applyConfirmedSessionDeleteWith(deletedId, bindings);
  const ensureSessionIngestedBeforeDelete = (target) => bindings.ensureSessionIngestedBeforeDelete(target);
  const executeSessionDelete = function (sessionId, input, init, transport) {
    return executeSessionDeleteImpl(this, sessionId, input, init, transport, {
      activeSingleSessionDeletes,
      ensureSessionIngestedBeforeDelete,
      applyConfirmedSessionDelete,
      win: bindings.window,
    });
  };
  const deleteArchivedSession = (sessionId) => deleteArchivedSessionImpl(sessionId, {
    window: bindings.window,
    baseFetch: bindings.baseFetch,
    originalWindowFetch: bindings.originalWindowFetch,
    isPluginEnabled: bindings.isPluginEnabled,
    readArchivedSessionIds: () => new Set([sessionId]),
    writeArchivedSessionIds() {},
    setLocalArchivedRevision() {},
    setHasPendingArchivedPush() {},
    executeSessionDelete,
    knownSessionsMap: bindings.knownSessionsMap,
    notifySessionDeleted: bindings.window.__PI_ENH_SESSION_DELETED__,
    requestSessionListRefresh: bindings.requestSessionListRefresh,
    renderArchivedPanel() {},
    rerenderArchivedPanelNow() {},
    isArchivedPanelRendered: () => false,
    archiveFenceCapabilities: new WeakMap(),
    setArchiveDeleteInFlight() {},
    escapeHtml: bindings.escapeHtml,
    showToast: bindings.showToast,
    sessionDeleteIcon: bindings.sessionDeleteIcon,
  });
  const row = (sid) => beginFastSessionDeleteImpl(sid, {
    win: bindings.window,
    showToast: bindings.showToast,
    sessionDeleteIcon: bindings.sessionDeleteIcon,
    deleteArchivedSession,
    escapeHtml: bindings.escapeHtml,
  });
  const api = {
    row,
    settings: deleteArchivedSession,
    extractSessionIdFromUrl,
    executeSessionDelete,
  };
  return { api, calls, effects, toasts, location, rawResponse, release };
}

const confirmed = ["hide", "confirm", "cache", "uploads", "pi-enh-scroll:" + id, "pi-enh-draft:" + id];

test("row and settings share the in-flight guard; one confirmation owns all effects", async () => {
  const f = fixture();
  const pending = f.api.row(id);
  assert.deepEqual(f.toasts, ["正在等待删除结果…"]);
  await assert.rejects(f.api.settings(id), /未重复发送/);
  assert.deepEqual(f.effects, []);
  assert.equal(f.location.searchParams.get("session"), id);
  f.release();
  assert.equal(await pending, true);
  assert.deepEqual(f.effects, [...confirmed, "notify"]);
  assert.equal(f.location.searchParams.get("session"), null);
  assert.deepEqual(f.toasts, ["正在等待删除结果…", "已删除会话"]);
  assert.deepEqual(f.calls, { gate: 1, send: 1, parse: 1 });
});

test("confirmed deletion leaves a newly selected session in the address bar", async () => {
  const f = fixture({ switchOnNotify: true });
  f.release();
  assert.equal(await f.api.settings(id), true);
  assert.equal(f.location.searchParams.get("session"), "other-session");
  assert.deepEqual(f.effects, [...confirmed, "notify"]);
  assert.deepEqual(f.calls, { gate: 1, send: 1, parse: 1 });
});

for (const [name, response, label] of [
  ["truncated", { body: '{"ok":' }, /删除结果未确认/],
  ["another session", { url: origin + "/api/sessions/other" }, /删除结果未确认/],
  ["explicit refusal", { status: 400, body: '{"error":"fixture rejected"}' }, /删除失败/],
  ["preflight refusal", { refused: true }, /请求未发送/],
]) {
  test(name + " preserves the selected row and cache", async () => {
    const f = fixture(response);
    f.release();
    await assert.rejects(f.api.row(id), label);
    assert.match(f.toasts.at(-1), label);
    assert.equal(f.location.searchParams.get("session"), id);
    assert.deepEqual(f.effects, []);
    assert.equal(f.calls.gate, 1);
    assert.equal(f.calls.send, Number(!response.refused));
  });
}

test("executeSessionDelete forwards confirmed response and runs cleanup once", async () => {
  const f = fixture({ body: '{"ok":true}', cacheOn: false });
  f.release();
  const res = await f.api.executeSessionDelete(id, endpoint, { method: "DELETE" }, async (u, init) => {
    assert.equal(u, endpoint);
    assert.equal(init.method, "DELETE");
    return f.rawResponse;
  });
  assert.equal(res.state, "confirmed");
  assert.equal(res.response, f.rawResponse);
  assert.deepEqual(f.effects, confirmed);
});
