import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });

const { performUuidRouteSelfHeal } = await jiti.import("../lib/uuid-route-self-heal.ts");
const { NativeClientBootstrap } = await jiti.import("./NativeClientBootstrap.tsx");

test("performUuidRouteSelfHeal rewrites bare UUID paths to /?session=<uuid> and ignores normal paths", () => {
  const replaced = [];
  const uuid = "550e8400-e29b-41d4-a716-446655440000";
  const didHeal = performUuidRouteSelfHeal({
    location: {
      pathname: `/${uuid}/`,
      search: "?cwd=%2Frepo",
      replace: (url) => replaced.push(url),
    },
  });
  assert.equal(didHeal, true);
  assert.deepEqual(replaced, [`/?cwd=%2Frepo&session=${uuid}`]);

  const untouched = [];
  assert.equal(
    performUuidRouteSelfHeal({
      location: {
        pathname: "/login",
        search: "",
        replace: (url) => untouched.push(url),
      },
    }),
    false,
  );
  assert.deepEqual(untouched, []);
});

test("NativeClientBootstrap renders null and avoids legacy runtime boot, HEAD probes, and window.fetch monkey-patching", () => {
  const html = renderToStaticMarkup(
    React.createElement(NativeClientBootstrap, {
      initialState: null,
      durableStatePresent: true,
    }),
  );
  assert.equal(html, "");

  const source = readFileSync(path.join(projectRoot, "components", "NativeClientBootstrap.tsx"), "utf8");
  assert.match(source, /performUuidRouteSelfHeal/);
  assert.match(source, /initializeNativeNotificationPolicy/);
  assert.match(source, /initializeNativeComposerModeStore/);
  assert.match(source, /hydrateInitialEnhancementState/);
  assert.match(source, /scheduleImagePreload/);

  assert.doesNotMatch(
    source,
    /\/api\/enhancement-state|bootNativeEnhancementsRuntime|__PI_WEB_ENHANCEMENTS_LOADED__|enhancement-state-bootstrap|enhancements-runtime|window\.fetch\s*=|win\.fetch\s*=/,
  );

  assert.equal(existsSync(path.join(projectRoot, "lib", "enhancements-runtime")), false);
  assert.equal(existsSync(path.join(projectRoot, "lib", "enhancement-state-bootstrap.ts")), false);
  assert.equal(existsSync(path.join(projectRoot, "components", "PiWebEnhancementsRuntime.tsx")), false);
});
