import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { resolveRecommendedPlugins } = await jiti.import("./recommended-plugins.ts");

test("picks highest numeric local-packages version over lexical order", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-rec-plugins-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const localRoot = join(root, "local-packages");
  for (const name of ["pi-llm-wiki-0.12.2-koxir.2", "pi-llm-wiki-0.12.2-koxir.5", "pi-llm-wiki-0.12.2-koxir.10"]) {
    await mkdir(join(localRoot, name), { recursive: true });
    await writeFile(join(localRoot, name, "package.json"), JSON.stringify({ name: "@zosmaai/pi-llm-wiki" }));
  }
  await mkdir(join(localRoot, ".awp-autoclean-pi-llm-wiki"), { recursive: true });

  const [item] = resolveRecommendedPlugins([], root);
  assert.equal(item.status, "not_installed");
  assert.equal(item.localPackageAvailable, true);
  assert.equal(item.installSource, join(localRoot, "pi-llm-wiki-0.12.2-koxir.10"));
});

test("falls back to npm source when no local package exists", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-rec-npm-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const [item] = resolveRecommendedPlugins([], root);
  assert.equal(item.status, "not_installed");
  assert.equal(item.localPackageAvailable, false);
  assert.equal(item.installSource, "npm:@zosmaai/pi-llm-wiki");
});

test("detects installed and disabled recommended packages", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pi-rec-state-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const basePkg = {
    source: "/root/.pi/agent/local-packages/pi-llm-wiki-0.12.2-koxir.5",
    scope: "global",
    canCheckForUpdates: false,
    filtered: false,
    disabled: false,
    installedPath: "/root/.pi/agent/local-packages/pi-llm-wiki-0.12.2-koxir.5",
    packageName: "@zosmaai/pi-llm-wiki",
    version: "0.12.2-koxir.5",
    counts: { extensions: 1, skills: 2, prompts: 0, themes: 0 },
    resources: [],
    status: "loaded",
  };

  const [installed] = resolveRecommendedPlugins([basePkg], root);
  assert.equal(installed.status, "installed");
  assert.equal(installed.installedVersion, "0.12.2-koxir.5");
  assert.equal(installed.installedScope, "global");

  const [disabled] = resolveRecommendedPlugins([{ ...basePkg, disabled: true, status: "disabled" }], root);
  assert.equal(disabled.status, "disabled");
});
