import { existsSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import {
  DefaultPackageManager,
  SettingsManager,
  getPackageDir,
} from "@earendil-works/pi-coding-agent";

type LoadExtensionsFn = (paths: string[], cwd: string) => Promise<unknown>;

interface SdkExtensionLoaderModule {
  loadExtensionsCached: LoadExtensionsFn;
  loadExtensions?: LoadExtensionsFn;
}

interface ExtensionCacheWarmerState {
  queue: Promise<void>;
  lastWarmedCwd: string | null;
  preTranspiledDirs: Set<string>;
  loaderPromise: Promise<SdkExtensionLoaderModule | null> | null;
}

const WARMER_STATE_KEY = Symbol.for("pi-web.extensionCacheWarmerState.v2");

function getWarmerState(): ExtensionCacheWarmerState {
  const bag = globalThis as Record<symbol, ExtensionCacheWarmerState | undefined>;
  if (!bag[WARMER_STATE_KEY]) {
    bag[WARMER_STATE_KEY] = {
      queue: Promise.resolve(),
      lastWarmedCwd: null,
      preTranspiledDirs: new Set(),
      loaderPromise: null,
    };
  }
  return bag[WARMER_STATE_KEY]!;
}

function yieldEventLoop(ms = 35): Promise<void> {
  return new Promise((resolveTick) => {
    setTimeout(resolveTick, ms);
  });
}

function isTestRuntime(): boolean {
  return (
    process.env.NODE_ENV === "test"
    || Boolean(process.env.NODE_TEST_CONTEXT)
    || process.argv.includes("--test")
    || process.execArgv.some((arg) => arg === "--test" || arg.startsWith("--test="))
  );
}

async function resolveSdkExtensionLoader(): Promise<SdkExtensionLoaderModule | null> {
  const state = getWarmerState();
  if (!state.loaderPromise) {
    state.loaderPromise = (async () => {
      try {
        if (process.env.PI_PACKAGE_DIR) return null;
        const pkgDir = realpathSync(getPackageDir());
        const loaderUrl = pathToFileURL(join(pkgDir, "dist/core/extensions/loader.js")).href;
        const mod = (await import(/* webpackIgnore: true */ loaderUrl)) as {
          loadExtensionsCached?: unknown;
          loadExtensions?: unknown;
        };
        if (typeof mod.loadExtensionsCached !== "function") return null;
        return {
          loadExtensionsCached: mod.loadExtensionsCached as LoadExtensionsFn,
          ...(typeof mod.loadExtensions === "function"
            ? { loadExtensions: mod.loadExtensions as LoadExtensionsFn }
            : {}),
        };
      } catch {
        return null;
      }
    })();
  }
  return state.loaderPromise;
}

async function prewarmExtensionSubmodules(
  extPath: string,
  cwd: string,
  loadExtensions: LoadExtensionsFn | undefined,
  preTranspiledDirs: Set<string>,
): Promise<void> {
  if (!loadExtensions || !extPath.endsWith(".ts")) return;
  const libDir = join(dirname(extPath), "lib");
  if (preTranspiledDirs.has(libDir) || !existsSync(libDir)) return;
  preTranspiledDirs.add(libDir);

  let subFiles: string[];
  try {
    subFiles = readdirSync(libDir)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts"))
      .sort()
      .map((name) => join(libDir, name));
  } catch {
    return;
  }
  // Only slice multi-module TypeScript extension packages (e.g. llm-wiki with 30+ .ts modules)
  // so cold /tmp/jiti Babel compilation never stacks 30 files into a single >2s synchronous tick.
  if (subFiles.length < 6) return;

  for (const subFile of subFiles) {
    const t0 = performance.now();
    await loadExtensions([subFile], cwd).catch(() => {});
    if (performance.now() - t0 >= 10) {
      await yieldEventLoop(28);
    }
  }
  await yieldEventLoop(35);
}

async function warmCwdExtensionsOneByOne(cwd: string, agentDir: string): Promise<void> {
  const state = getWarmerState();
  const resolvedCwd = resolve(cwd);
  if (state.lastWarmedCwd === resolvedCwd) return;

  const loader = await resolveSdkExtensionLoader();
  if (!loader) return;
  const { loadExtensionsCached, loadExtensions } = loader;

  try {
    const pm = new DefaultPackageManager({
      cwd,
      agentDir,
      settingsManager: SettingsManager.create(cwd, agentDir),
    });
    const resolved = await pm.resolve(async () => "skip");
    const enabledPaths = resolved.extensions
      .filter((ext) => ext.enabled && !ext.path.startsWith("builtin:"))
      .map((ext) => ext.path);

    await yieldEventLoop(25);
    for (const extPath of enabledPaths) {
      await prewarmExtensionSubmodules(extPath, cwd, loadExtensions, state.preTranspiledDirs);
      const startedAt = performance.now();
      await loadExtensionsCached([extPath], cwd);
      if (performance.now() - startedAt >= 12) {
        await yieldEventLoop(35);
      }
    }
    state.lastWarmedCwd = resolvedCwd;
    await yieldEventLoop(30);
  } catch {
    // Fall back transparently to DefaultResourceLoader's standard batch load.
  }
}

/**
 * Serializes extension-loading `createAgentSessionServices` calls across boot
 * warmups and SSE session reconnects, pre-populating both `/tmp/jiti` and the
 * Pi SDK's single-cwd `extensionCache` one module at a time with event-loop yields
 * so synchronous jiti TypeScript transpilation never stacks into a >2s stall.
 */
export async function withYieldingExtensionServices<T>(
  cwd: string,
  agentDir: string,
  options: { skip?: boolean },
  run: () => Promise<T>,
): Promise<T> {
  if (options.skip || isTestRuntime()) {
    return run();
  }
  const state = getWarmerState();
  let release!: () => void;
  const prev = state.queue;
  state.queue = new Promise<void>((resolveQueue) => {
    release = resolveQueue;
  });
  await prev.catch(() => {});
  try {
    await warmCwdExtensionsOneByOne(cwd, agentDir);
    return await run();
  } finally {
    release();
  }
}

export async function warmExtensionCacheForCwd(cwd: string, agentDir: string): Promise<void> {
  await withYieldingExtensionServices(cwd, agentDir, {}, async () => {});
}
