import { spawn, type ChildProcess } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

function getLocalCodexRoot(): string {
  const agentDir = process.env.PI_CODING_AGENT_DIR || process.env.PI_AGENT_DIR || join(homedir(), ".pi", "agent");
  return join(agentDir, "codex-local");
}
const KEY = "__piWebLocalCodexSupervisor";

type Options = {
  spawnProcess?: typeof spawn;
  retryBaseMs?: number;
  retryMaxMs?: number;
  stableAfterMs?: number;
  existingCheckMs?: number;
  existingGateway?: () => boolean;
  python?: string;
  log?: (message: string) => void;
};

function privateDirectory(root: string, uid: number): boolean {
  try {
    const directory = lstatSync(root);
    return directory.isDirectory() && !directory.isSymbolicLink() && directory.uid === uid
      && (directory.mode & 0o077) === 0;
  } catch { return false; }
}

export function isTrustedLocalCodexLauncher(root: string, uid: number): boolean {
  try {
    const launcher = lstatSync(join(root, "start_gateway.py"));
    return privateDirectory(root, uid)
      && launcher.isFile() && !launcher.isSymbolicLink() && launcher.uid === uid
      && (launcher.mode & 0o022) === 0;
  } catch { return false; }
}

/** Prefer the existing private Python runtime when the installation supplies it. */
export function localCodexPython(root: string, uid: number): string {
  const runtime = join(root, "python-3.11.2");
  const bin = join(runtime, "bin");
  const lib = join(runtime, "lib");
  const python = join(bin, "python3.11");
  try {
    const file = lstatSync(python);
    if (privateDirectory(runtime, uid) && privateDirectory(bin, uid) && privateDirectory(lib, uid)
        && file.isFile() && !file.isSymbolicLink() && file.uid === uid
        && (file.mode & 0o022) === 0 && (file.mode & 0o100) !== 0) return python;
  } catch { /* The system Python remains the supported fallback. */ }
  return "/usr/bin/python3";
}

/** Use the same private library and trust bundle as the installed launcher. */
export function localCodexEnvironment(root: string, python: string, uid: number, source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NODE_ENV: source.NODE_ENV ?? "production" };
  for (const key of ["PATH", "HOME", "LANG", "LC_ALL", "TZ", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy", "SSL_CERT_FILE"]) {
    if (source[key] !== undefined) env[key] = source[key];
  }
  const runtime = join(root, "python-3.11.2");
  if (python === join(runtime, "bin", "python3.11") && localCodexPython(root, uid) === python) {
    env.PYTHONHOME = runtime;
    env.LD_LIBRARY_PATH = join(runtime, "lib");
    try {
      const certDir = join(root, "certs");
      const certificate = join(certDir, "ca-certificates.crt");
      const file = lstatSync(certificate);
      if (!env.SSL_CERT_FILE && privateDirectory(certDir, uid) && file.isFile() && !file.isSymbolicLink()
          && file.uid === uid && (file.mode & 0o022) === 0) env.SSL_CERT_FILE = certificate;
    } catch { /* An absent private bundle leaves the standard TLS defaults. */ }
  }
  return env;
}

/** A separately started launcher owns the same flock; do not keep spawning
 * duplicate launchers while that exact, still-live process owns it. */
export function existingLocalCodexGateway(root: string, uid: number, identityDir = "/dev/shm/pi-codex-local", procDir = "/proc"): boolean {
  try {
    if (!privateDirectory(identityDir, uid)) return false;
    const identityPath = join(identityDir, "gateway.identity.json");
    const file = lstatSync(identityPath);
    if (!file.isFile() || file.isSymbolicLink() || file.uid !== uid || (file.mode & 0o077) !== 0 || file.size > 1024) return false;
    const identity = JSON.parse(readFileSync(identityPath, "utf8")) as { pid?: unknown; startTick?: unknown };
    if (!Number.isSafeInteger(identity.pid) || (identity.pid as number) <= 1 || typeof identity.startTick !== "string") return false;
    const dir = join(procDir, String(identity.pid));
    const stat = readFileSync(join(dir, "stat"), "utf8");
    const end = stat.lastIndexOf(")");
    if (end < 0) return false;
    const fields = stat.slice(end + 1).trim().split(/\s+/);
    if (fields[0] === "Z" || fields[19] !== identity.startTick) return false;
    return readFileSync(join(dir, "cmdline"), "utf8").split("\0").includes(join(root, "start_gateway.py"));
  } catch { return false; }
}

export function createLocalCodexSupervisor(root: string, options: Options = {}) {
  const launch = options.spawnProcess ?? spawn;
  const log = options.log ?? ((message: string) => console.warn(message));
  const base = Math.max(100, options.retryBaseMs ?? 1_000);
  const max = Math.max(base, options.retryMaxMs ?? 30_000);
  const stableAfter = options.stableAfterMs ?? 60_000;
  const existingCheck = Math.max(100, options.existingCheckMs ?? 5_000);
  const hasExistingGateway = options.existingGateway ?? (() => existingLocalCodexGateway(root, process.getuid?.() ?? -1));
  const python = options.python ?? localCodexPython(root, process.getuid?.() ?? -1);
  let child: ChildProcess | null = null;
  let timer: NodeJS.Timeout | null = null;
  let failures = 0;
  let started = false;
  let stopped = false;
  let stopPromise: Promise<void> | null = null;
  const onExit = () => { stopped = true; if (timer) clearTimeout(timer); timer = null; try { child?.kill("SIGTERM"); } catch { /* already gone */ } };
  const run = () => {
    if (stopped || child) return;
    if (hasExistingGateway()) {
      timer = setTimeout(() => { timer = null; run(); }, existingCheck);
      timer.unref?.();
      return;
    }
    const start = Date.now();
    const retry = (reason: string) => {
      if (stopped || timer) return;
      const wait = Math.min(base * 2 ** Math.min(failures++, 16), max);
      log(`[agent-web] local Codex gateway exited (${reason}, age_ms=${Date.now() - start}); retrying with bounded backoff`);
      timer = setTimeout(() => { timer = null; run(); }, wait);
      timer.unref?.();
    };
    try {
      const env = localCodexEnvironment(root, python, process.getuid?.() ?? -1, process.env);
      const current = launch(python, [join(root, "start_gateway.py")], { cwd: "/workspace/work", env, stdio: "ignore", shell: false });
      child = current;
      let settled = false;
      const ended = (reason: string) => {
        if (settled) return;
        settled = true;
        if (child === current) child = null;
        if (Date.now() - start >= stableAfter) failures = 0;
        retry(reason);
      };
      current.once("error", () => ended("spawn_error"));
      current.once("close", (code, signal) => {
        const safeCode = Number.isInteger(code) && code !== null && code >= 0 && code <= 255 ? String(code) : "none";
        const safeSignal = typeof signal === "string" && /^SIG[A-Z0-9]{1,7}$/.test(signal) ? signal : "none";
        ended(`exit_code=${safeCode}, signal=${safeSignal}`);
      });
    } catch { retry("spawn_exception"); }
  };
  return {
    start() {
      if (started || stopped) return;
      started = true;
      process.once("exit", onExit);
      run();
    },
    stop(): Promise<void> {
      if (stopPromise) return stopPromise;
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      process.removeListener("exit", onExit);
      const current = child;
      if (!current || current.exitCode !== null || current.signalCode !== null) return Promise.resolve();
      stopPromise = new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => { if (settled) return; settled = true; clearTimeout(timeout); current.removeListener("close", finish); resolve(); };
        const timeout = setTimeout(() => { try { current.kill("SIGKILL"); } catch { /* already gone */ } finish(); }, 2_000);
        current.once("close", finish);
        try { current.kill("SIGTERM"); } catch { finish(); }
      });
      return stopPromise;
    },
  };
}

type Registry = { controller?: ReturnType<typeof createLocalCodexSupervisor> };
export function startLocalCodexSupervisor(): void {
  if (process.env.PI_WEB_LOCAL_CODEX_AUTOSTART !== "1") return;
  const registry = globalThis as typeof globalThis & { [KEY]?: Registry };
  if (registry[KEY]?.controller) return;
  const codexRoot = getLocalCodexRoot();
  if (typeof process.getuid !== "function" || !privateDirectory(dirname(codexRoot), process.getuid())
      || !isTrustedLocalCodexLauncher(codexRoot, process.getuid())) {
    console.error("[agent-web] local Codex gateway launcher is not private; not starting it");
    return;
  }
  const controller = createLocalCodexSupervisor(codexRoot);
  registry[KEY] = { controller };
  controller.start();
}
export async function stopLocalCodexSupervisor(): Promise<void> {
  const registry = globalThis as typeof globalThis & { [KEY]?: Registry };
  const controller = registry[KEY]?.controller;
  if (!controller) return;
  delete registry[KEY];
  await controller.stop();
}
