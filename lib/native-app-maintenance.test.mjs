import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  isAllowedHardReloadStaticAsset,
  resolveCurrentPiInstanceInfo,
  resolveWindowsPiBridgeUrl,
  resolveTargetPiBridge,
  installNativeMaintenanceBridge,
} = await jiti.import("./native-app-maintenance.ts");

test("isAllowedHardReloadStaticAsset accepts same-origin Next static assets and blocks traversal/external origins", () => {
  const origin = "http://127.0.0.1:30141";
  const baseHref = `${origin}/?session=abc`;

  assert.deepEqual(
    isAllowedHardReloadStaticAsset("/_next/static/chunks/main-app.js?v=1", origin, baseHref),
    { kind: "static", href: `${origin}/_next/static/chunks/main-app.js` },
  );
  assert.deepEqual(
    isAllowedHardReloadStaticAsset("static/css/app.css", origin, baseHref),
    { kind: "static", href: `${origin}/_next/static/css/app.css` },
  );
  assert.equal(
    isAllowedHardReloadStaticAsset("/agent-web-enhancements.js?v=1.15.0#top", origin, baseHref),
    null,
  );
  assert.equal(
    isAllowedHardReloadStaticAsset("/agent-web-enhancement-loader.js", origin, baseHref),
    null,
  );

  assert.equal(isAllowedHardReloadStaticAsset("//evil.test/a.js", origin, baseHref), null);
  assert.equal(isAllowedHardReloadStaticAsset("https://evil.test/_next/static/a.js", origin, baseHref), null);
  assert.equal(isAllowedHardReloadStaticAsset("/_next/static/../secret.js", origin, baseHref), null);
  assert.equal(isAllowedHardReloadStaticAsset("/_next/static/chunks/app.png", origin, baseHref), null);
});

test("resolveCurrentPiInstanceInfo and bridge resolution verify service identity strictly", async () => {
  const info = resolveCurrentPiInstanceInfo();
  assert.equal(info.id, "current-origin");
  assert.equal(info.type, "process");

  const winUrl = await resolveWindowsPiBridgeUrl(async (url) => {
    if (String(url).startsWith("http://127.0.0.1:30149/ping")) {
      return { ok: true, json: async () => ({ ok: true, service: "other" }) };
    }
    return { ok: true, json: async () => ({ ok: true, service: "pi-local-bridge" }) };
  });
  assert.equal(winUrl, "http://localhost:30149");

  await assert.rejects(
    resolveTargetPiBridge(
      { ...info, isSynology: true, bridgeCandidateUrls: ["http://127.0.0.1:30149"] },
      async () => ({ ok: true, json: async () => ({ ok: true, service: "pi-local-bridge" }) }),
    ),
    /未连接到/,
  );

  const prevWindow = globalThis.window;
  globalThis.window = {};
  try {
    const bridge = installNativeMaintenanceBridge();
    assert.ok(bridge);
    assert.equal(globalThis.window.__PI_ENH_NATIVE_MAINTENANCE__, bridge);
    assert.equal(typeof globalThis.window.__PI_ENH_FORCE_HARD_RELOAD__, "function");
    assert.equal(typeof globalThis.window.__PI_ENH_MANUAL_RESTART_PI_WEB__, "function");
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});
