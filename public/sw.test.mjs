import assert from "node:assert/strict";
import test, { mock } from "node:test";

const listeners = new Map();
globalThis.self = {
  location: {
    href: "https://pi.test/sw.js?v=test",
    origin: "https://pi.test",
  },
  addEventListener: (type, listener) => listeners.set(type, listener),
  clients: null,
};

await import("./sw.js");

function dispatchNotificationClick(data) {
  let pending;
  let closed = false;
  listeners.get("notificationclick")({
    notification: {
      data,
      close: () => { closed = true; },
    },
    waitUntil: (promise) => { pending = promise; },
  });
  return { pending, wasClosed: () => closed };
}

function dispatchPush(payload, clients) {
  let pending;
  const shown = [];
  self.clients = {
    matchAll: async () => clients,
    openWindow: async () => assert.fail("push must not open windows"),
  };
  self.registration = {
    showNotification: async (title, options) => { shown.push({ title, options }); },
  };
  listeners.get("push")({
    data: { json: () => payload },
    waitUntil: (promise) => { pending = promise; },
  });
  return { pending, shown };
}

test("push always shows a notification, even when a window is visible", async () => {
  const event = dispatchPush(
    {
      title: "Session complete",
      body: "Task finished.",
      url: "/?session=session-1",
      tag: "pi-session-complete:session-1",
    },
    [
      { url: "https://pi.test/?session=other", visibilityState: "hidden" },
      { url: "https://pi.test/?session=session-1", visibilityState: "visible" },
    ],
  );
  await event.pending;

  // iOS revokes the push subscription when a push is handled without a
  // notification, so the notification must never be suppressed.
  assert.deepEqual(event.shown, [{
    title: "Session complete",
    options: {
      body: "Task finished.",
      data: { url: "/?session=session-1" },
      tag: "pi-session-complete:session-1",
      renotify: true,
    },
  }]);
});

test("push ignores malformed payloads", async () => {
  const event = dispatchPush(
    { title: "", body: 42 },
    [],
  );
  await event.pending;

  assert.deepEqual(event.shown, []);
});

test("notification click focuses an existing client at the session URL", async () => {
  const calls = [];
  const focusedClient = {
    url: "https://pi.test/?session=session-1",
    focus: async () => { calls.push("focus"); },
    navigate: async () => assert.fail("exact client should not navigate"),
  };
  self.clients = {
    matchAll: async () => [focusedClient],
    openWindow: async () => assert.fail("existing client should be reused"),
  };

  const event = dispatchNotificationClick({ url: "/?session=session-1" });
  await event.pending;

  assert.equal(event.wasClosed(), true);
  assert.deepEqual(calls, ["focus"]);
});

test("notification click navigates an existing client to the session", async () => {
  const calls = [];
  const navigatedClient = {
    focus: async () => { calls.push("focus"); },
  };
  const existingClient = {
    url: "https://pi.test/?session=other-session",
    navigate: async (url) => {
      calls.push(["navigate", url]);
      return navigatedClient;
    },
    focus: async () => assert.fail("the navigated client should be focused"),
  };
  self.clients = {
    matchAll: async () => [existingClient],
    openWindow: async () => assert.fail("existing client should be reused"),
  };

  const event = dispatchNotificationClick({ url: "/?session=session-1" });
  await event.pending;

  assert.deepEqual(calls, [
    ["navigate", "https://pi.test/?session=session-1"],
    "focus",
  ]);
});

test("notification click opens a window and rejects cross-origin targets", async () => {
  const opened = [];
  self.clients = {
    matchAll: async () => [],
    openWindow: async (url) => { opened.push(url); },
  };

  const event = dispatchNotificationClick({ url: "https://example.com/redirect" });
  await event.pending;

  assert.deepEqual(opened, ["https://pi.test/"]);
});

// A reachable port backed by a dead upstream answers nothing at all, so these
// tests drive fetch() with a stub that only settles once the worker aborts it.
function installOfflineStub() {
  const offline = new Response("<!doctype html><title>Agent Web Plus 离线</title>", {
    status: 200,
    headers: { "Content-Type": "text/html" },
  });
  globalThis.caches = {
    match: async (request) => ((typeof request === "string" ? request : request.url).endsWith("/offline.html")
      ? offline
      : undefined),
    open: async () => ({ put: async () => {} }),
  };
}

function dispatchFetch(url, { mode = "cors", method = "GET", cache } = {}) {
  let pending;
  const request = new Request(url, { method });
  Object.defineProperty(request, "mode", { value: mode });
  if (cache !== undefined) Object.defineProperty(request, "cache", { value: cache });
  listeners.get("fetch")({
    request,
    respondWith: (promise) => { pending = promise; },
  });
  return pending;
}

/** fetch() that never settles until the signal it was handed is aborted. */
function installHungNetwork() {
  let aborted = false;
  globalThis.fetch = (_request, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        aborted = true;
        reject(new DOMException("The operation was aborted.", "AbortError"));
      });
    });
  return () => aborted;
}

/**
 * Let a handler's await chain reach its fetch (and schedule its timer) before
 * the fake clock is ticked. setImmediate is not faked, unlike setTimeout.
 */
const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve));

test("a stalled navigation falls back to offline.html", async () => {
  installOfflineStub();
  const wasAborted = installHungNetwork();

  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const pending = dispatchFetch("https://pi.test/", { mode: "navigate" });
    await flushMicrotasks();
    mock.timers.tick(8000);
    const response = await pending;

    assert.equal(wasAborted(), true, "a hung upstream must be aborted, not awaited forever");
    assert.match(await response.text(), /Agent Web Plus 离线/);
  } finally {
    mock.timers.reset();
  }
});

test("a stalled static asset request is bounded as well", async () => {
  installOfflineStub();
  const wasAborted = installHungNetwork();

  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const pending = dispatchFetch("https://pi.test/_next/static/chunks/app.js");
    // cacheFirst awaits the cache lookup before it reaches the network.
    await flushMicrotasks();
    mock.timers.tick(8000);

    assert.equal(wasAborted(), true);
    await assert.rejects(pending, /abort/i);
  } finally {
    mock.timers.reset();
  }
});

test("a response that arrives in time is not cut off mid-stream", async () => {
  installOfflineStub();
  let cacheLookups = 0;
  globalThis.caches.match = async () => {
    cacheLookups += 1;
    return new Response("<title>Cached offline page</title>");
  };
  let signal;
  globalThis.fetch = async (_request, init) => {
    signal = init.signal;
    return new Response("<!doctype html><title>Agent Web Plus</title>", {
      status: 200,
      headers: { "Content-Type": "text/html" },
    });
  };

  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const response = await dispatchFetch("https://pi.test/", { mode: "navigate" });
    // The budget only covers time to first byte: a long-lived body keeps
    // streaming past it (Next.js streams its SSR payload).
    mock.timers.tick(60000);

    assert.equal(signal.aborted, false);
    assert.equal(cacheLookups, 0, "a successful navigation must use the network response first");
    assert.match(await response.text(), /<title>Agent Web Plus<\/title>/);
  } finally {
    mock.timers.reset();
  }
});

test("API and service worker requests bypass the cache handler", () => {
  let networkRequests = 0;
  globalThis.fetch = async () => {
    networkRequests += 1;
    return new Response("network");
  };

  assert.equal(dispatchFetch("https://pi.test/api/sessions"), undefined);
  assert.equal(dispatchFetch("https://pi.test/sw.js?v=test"), undefined);
  assert.equal(networkRequests, 0, "these requests stay under the browser's normal fetch path");
});

test("offline shell update precaches into a new version and removes only Agent Web Plus caches", async () => {
  const stored = new Map([
    ["agent-web-static-oldest", new Map()],
    ["agent-web-static-older", new Map()],
    ["agent-web-static-test", new Map([["https://pi.test/offline.html", new Response("old offline page")]])],
    ["unrelated-static-v1", new Map()],
  ]);
  const cacheFor = (name) => {
    if (!stored.has(name)) stored.set(name, new Map());
    const entries = stored.get(name);
    return {
      addAll: async (paths) => {
        for (const path of paths) {
          const url = new URL(path, self.location.origin).href;
          entries.set(url, await globalThis.fetch(url));
        }
      },
      match: async (request) => entries.get(typeof request === "string" ? new URL(request, self.location.origin).href : request.url),
      put: async (request, response) => entries.set(typeof request === "string" ? new URL(request, self.location.origin).href : request.url, response),
    };
  };
  globalThis.caches = {
    open: async (name) => cacheFor(name),
    keys: async () => [...stored.keys()],
    delete: async (name) => stored.delete(name),
    match: async (request) => {
      for (const entries of stored.values()) {
        const response = entries.get(typeof request === "string" ? request : request.url);
        if (response) return response;
      }
      return undefined;
    },
  };

  const requested = [];
  globalThis.fetch = async (url) => {
    const path = new URL(url, self.location.origin).pathname;
    requested.push(path);
    return new Response(path === "/offline.html" ? "<h1>Agent Web Plus 离线</h1>" : "precache asset");
  };

  let skippedWaiting = false;
  let claimedClients = false;
  self.skipWaiting = async () => { skippedWaiting = true; };
  self.clients = { claim: async () => { claimedClients = true; } };

  let installPromise;
  listeners.get("install")({ waitUntil: (promise) => { installPromise = promise; } });
  await installPromise;

  const updatedCacheName = "agent-web-static-test-plus-offline-v2";
  assert.ok(stored.has(updatedCacheName), "the installed worker must use a fresh cache key");
  const installedOfflinePage = await cacheFor(updatedCacheName).match("/offline.html");
  assert.match(await installedOfflinePage.text(), /Agent Web Plus 离线/);
  assert.deepEqual(requested, [
    "/offline.html",
    "/manifest.webmanifest",
    "/icons/icon-192.png",
    "/icons/icon-512.png",
    "/icons/apple-touch-icon.png",
  ]);
  assert.equal(skippedWaiting, true);

  let activatePromise;
  listeners.get("activate")({ waitUntil: (promise) => { activatePromise = promise; } });
  await activatePromise;

  assert.deepEqual([...stored.keys()].sort(), ["agent-web-static-older", "agent-web-static-test", updatedCacheName, "unrelated-static-v1"].sort());
  assert.equal(claimedClients, true);
});


test("cacheFirst bypasses stale cache when request.cache is reload", async () => {
  const url = "https://pi.test/_next/static/chunks/app.js";
  const entries = new Map([[url, new Response("stale chunk", { status: 200 })]]);
  globalThis.caches = {
    open: async () => ({
      put: async (req, res) => entries.set(typeof req === "string" ? req : req.url, res),
    }),
    match: async (req) => entries.get(typeof req === "string" ? req : req.url),
  };
  let networkCalls = 0;
  globalThis.fetch = async () => {
    networkCalls += 1;
    const r = new Response("fresh chunk", { status: 200 }); Object.defineProperty(r, "type", { value: "basic" }); return r;
  };

  const cachedRes = await dispatchFetch(url, { mode: "cors", cache: "default" });
  assert.equal(await cachedRes.text(), "stale chunk");
  assert.equal(networkCalls, 0);

  const reloadRes = await dispatchFetch(url, { mode: "cors", cache: "reload" });
  assert.equal(await reloadRes.text(), "fresh chunk");
  assert.equal(networkCalls, 1);
  assert.equal(await entries.get(url).text(), "fresh chunk");
});
