import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clearWorkbuddyModelLocksCache,
  getWorkbuddyModelLocks,
  parseWorkbuddyModelLocks,
  WORKBUDDY_MODEL_LOCKS_STALE_GRACE_MS,
} from "./workbuddy-model-locks.ts";
import { findWorkbuddyModelLock } from "./model-quota-locks.ts";

const NOW = Date.parse("2026-12-20T03:00:00.000Z");

const overview = {
  model_locks: [
    {
      model: "deepseek-v4.1-flash",
      realm: "cn",
      total: 3,
      servable: 0,
      locked: 3,
      state: "locked",
      unlock_at: "2026-12-20T11:10:13+08:00",
      fully_unlock_at: "2026-12-20T17:15:03+08:00",
      reason: JSON.stringify({
        code: 6004,
        msg: "您的使用量已超出频率限制 requestId=req-secret nickname=secret-nick",
        requestId: "req-secret",
        resetAt: 1797736213,
        extra: { uid: "uid-secret", token: "token-secret" },
      }),
    },
    {
      model: "deepseek-v4.1-flash",
      realm: "global",
      total: 7,
      servable: 6,
      locked: 1,
      state: "partial",
      unlock_at: "2026-12-20T11:28:09+08:00",
      fully_unlock_at: "2026-12-20T11:28:09+08:00",
      reason: JSON.stringify({ code: 6004, msg: "token=token-secret", resetAt: 1797737289 }),
    },
  ],
  accounts: [
    {
      uid: "uid-secret",
      nickname: "secret-nick",
      token_usage: { token: "token-secret" },
      proxy: "http://proxy-secret",
      rate_limited_models: [],
    },
  ],
};

test("maps cn/global realms without mixing identities and distinguishes locked from partial", () => {
  const locks = parseWorkbuddyModelLocks(overview, NOW);
  assert.equal(locks.length, 2);
  const cn = locks.find((lock) => lock.realm === "cn");
  const global = locks.find((lock) => lock.realm === "global");
  assert.equal(cn.modelId, "cn:deepseek-v4.1-flash");
  assert.equal(cn.state, "locked");
  assert.equal(global.modelId, "deepseek-v4.1-flash");
  assert.equal(global.state, "partial");
  assert.equal(findWorkbuddyModelLock(locks, "cn:deepseek-v4.1-flash").state, "locked");
  assert.equal(findWorkbuddyModelLock(locks, "deepseek-v4.1-flash").state, "partial");
  assert.equal(findWorkbuddyModelLock(locks, "global:deepseek-v4.1-flash").state, "partial");
  assert.equal(findWorkbuddyModelLock(locks, "other-model"), null);
});

test("parses unlock_at ISO timestamps and falls back to reason.resetAt epoch seconds", () => {
  const fallbackResetAt = Math.floor((NOW + 180_000) / 1000);
  const locks = parseWorkbuddyModelLocks({
    model_locks: [
      {
        model: "deepseek-v4.1-flash",
        realm: "cn",
        total: 2,
        servable: 0,
        locked: 2,
        state: "locked",
        reason: JSON.stringify({ code: 6004, resetAt: fallbackResetAt }),
      },
      {
        model: "deepseek-v4.1-flash",
        realm: "global",
        total: 4,
        servable: 0,
        locked: 4,
        state: "locked",
        unlock_at: "2026-12-20T11:45:00+08:00",
        fully_unlock_at: "2026-12-20T12:00:00+08:00",
      },
    ],
  }, NOW);
  assert.equal(locks.length, 2);
  assert.equal(locks[0].unlockAt, fallbackResetAt * 1000);
  assert.equal(locks[0].reasonCode, 6004);
  assert.equal(locks[1].unlockAt, Date.parse("2026-12-20T11:45:00+08:00"));
  assert.equal(locks[1].fullyUnlockAt, Date.parse("2026-12-20T12:00:00+08:00"));
});

test("filters stale locked entries after the grace window while keeping partial locks visible", () => {
  const stale = {
    model: "deepseek-v4.1-flash",
    realm: "cn",
    total: 3,
    servable: 0,
    locked: 3,
    state: "locked",
    unlock_at: new Date(NOW - WORKBUDDY_MODEL_LOCKS_STALE_GRACE_MS - 1_000).toISOString(),
  };
  const grace = { ...stale, realm: "global", unlock_at: new Date(NOW - 1_000).toISOString() };
  const partial = {
    model: "deepseek-v4.1-flash",
    realm: "global",
    total: 7,
    servable: 6,
    locked: 1,
    state: "partial",
    unlock_at: new Date(NOW - 60_000).toISOString(),
  };
  const locks = parseWorkbuddyModelLocks({ model_locks: [stale, grace, partial] }, NOW);
  assert.equal(locks.some((lock) => lock.realm === "cn"), false, "stale locked lock is dropped");
  assert.equal(locks.some((lock) => lock.realm === "global" && lock.state === "locked"), true, "recently expired lock stays within grace window");
  assert.equal(locks.some((lock) => lock.state === "partial"), true, "partial lock remains visible");
});

test("never forwards sensitive fields or raw upstream reason text", () => {
  const locks = parseWorkbuddyModelLocks(overview, NOW);
  const serialized = JSON.stringify(locks);
  for (const secret of ["uid-secret", "secret-nick", "token-secret", "proxy-secret", "req-secret"]) {
    assert.equal(serialized.includes(secret), false, `leaked ${secret}`);
  }
  const allowedKeys = new Set([
    "provider",
    "modelId",
    "rawModel",
    "realm",
    "state",
    "total",
    "servable",
    "locked",
    "unlockAt",
    "fullyUnlockAt",
    "reasonCode",
    "reasonText",
  ]);
  for (const lock of locks) {
    for (const key of Object.keys(lock)) {
      assert.ok(allowedKeys.has(key), `unexpected key ${key}`);
    }
    assert.equal(lock.provider, "workbuddy2api");
    if (lock.reasonText) {
      assert.equal(/requestId|uid|nickname|token|proxy/i.test(lock.reasonText), false);
    }
  }
});

test("caches overview responses for the TTL and rate-limits forced refreshes", async () => {
  clearWorkbuddyModelLocksCache();
  let fetches = 0;
  const fetchImpl = async () => {
    fetches += 1;
    return new Response(JSON.stringify(overview), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const base = {
    panelUrl: "http://panel.invalid",
    apiKey: "test-key",
    fetchImpl,
    minRefreshIntervalMs: 3000,
    ttlMs: 20000,
  };
  const first = await getWorkbuddyModelLocks({ ...base, forceRefresh: true, nowMs: NOW });
  assert.equal(first.status, "ok");
  assert.equal(first.configured, true);
  assert.equal(fetches, 1);

  const cached = await getWorkbuddyModelLocks({ ...base, nowMs: NOW + 1_000 });
  assert.equal(fetches, 1, "within TTL uses cache");
  assert.equal(cached.fetchedAt, NOW);

  const limited = await getWorkbuddyModelLocks({ ...base, forceRefresh: true, nowMs: NOW + 1_000 });
  assert.equal(fetches, 1, "forced refresh is rate limited within 3s");
  assert.equal(limited.fetchedAt, NOW);

  const forced = await getWorkbuddyModelLocks({ ...base, forceRefresh: true, nowMs: NOW + 3_001 });
  assert.equal(fetches, 2, "forced refresh after 3s fetches again");
  assert.equal(forced.fetchedAt, NOW + 3_001);

  const expired = await getWorkbuddyModelLocks({ ...base, nowMs: NOW + 3_001 + 20_001 });
  assert.equal(fetches, 3, "expired TTL fetches again");
  assert.equal(expired.fetchedAt, NOW + 3_001 + 20_001);
  clearWorkbuddyModelLocksCache();
});

test("coalesces concurrent requests with single-flight", async () => {
  clearWorkbuddyModelLocksCache();
  let fetches = 0;
  let release;
  const fetchImpl = () => {
    fetches += 1;
    return new Promise((resolve) => {
      release = () => resolve(new Response(JSON.stringify(overview), { status: 200, headers: { "Content-Type": "application/json" } }));
    });
  };
  const base = { panelUrl: "http://panel.invalid", apiKey: "test-key", fetchImpl, nowMs: NOW, forceRefresh: true };
  const p1 = getWorkbuddyModelLocks(base);
  const p2 = getWorkbuddyModelLocks(base);
  assert.equal(fetches, 1, "concurrent callers share one in-flight request");
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.locks.length, 2);
  assert.equal(r2.locks.length, 2);
  assert.equal(fetches, 1);
  clearWorkbuddyModelLocksCache();
});

test("degrades silently when unconfigured, unreachable or timed out", async () => {
  clearWorkbuddyModelLocksCache();
  let fetches = 0;
  const unconfigured = await getWorkbuddyModelLocks({
    panelUrl: "http://panel.invalid",
    apiKey: "",
    modelsJsonPath: "/nonexistent/models.json",
    nowMs: NOW,
    fetchImpl: async () => {
      fetches += 1;
      return new Response("{}");
    },
  });
  assert.equal(unconfigured.status, "unconfigured");
  assert.equal(unconfigured.configured, false);
  assert.deepEqual(unconfigured.locks, []);
  assert.equal(fetches, 0);

  clearWorkbuddyModelLocksCache();
  const failing = await getWorkbuddyModelLocks({
    panelUrl: "http://panel.invalid",
    apiKey: "test-key",
    nowMs: NOW,
    fetchImpl: async () => {
      throw new Error("network down");
    },
  });
  assert.equal(failing.status, "error");
  assert.equal(failing.configured, true);
  assert.deepEqual(failing.locks, []);

  clearWorkbuddyModelLocksCache();
  const timedOut = await getWorkbuddyModelLocks({
    panelUrl: "http://panel.invalid",
    apiKey: "test-key",
    nowMs: NOW,
    timeoutMs: 20,
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }),
  });
  assert.equal(timedOut.status, "error");
  assert.deepEqual(timedOut.locks, []);
  clearWorkbuddyModelLocksCache();
});

test("reads an explicitly marked panel key from models.json only when env is absent", async () => {
  clearWorkbuddyModelLocksCache();
  const dir = await mkdtemp(join(tmpdir(), "awp-wb-locks-"));
  try {
    const modelsJsonPath = join(dir, "models.json");
    await writeFile(modelsJsonPath, JSON.stringify({
      providers: {
        workbuddy2api: {
          baseUrl: "http://gateway.invalid/v1",
          apiKey: "gateway-key-must-not-be-used",
          panelApiKey: "panel-from-models",
        },
      },
    }));
    let seenAuth = "";
    const snapshot = await getWorkbuddyModelLocks({
      panelUrl: "http://panel.invalid",
      apiKey: "",
      modelsJsonPath,
      nowMs: NOW,
      fetchImpl: async (_url, init) => {
        seenAuth = String(init?.headers?.Authorization ?? "");
        return new Response(JSON.stringify({ model_locks: [] }), { status: 200 });
      },
    });
    assert.equal(snapshot.status, "ok");
    assert.equal(seenAuth, "Bearer panel-from-models");
  } finally {
    clearWorkbuddyModelLocksCache();
    await rm(dir, { recursive: true, force: true });
  }
});
