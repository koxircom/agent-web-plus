import { spawn, type ChildProcess } from "node:child_process";
import { constants, fstatSync, lstatSync, openSync, readFileSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type ForwardMapping = { localHost: "127.0.0.1"; localPort: number; remoteHost: "127.0.0.1"; remotePort: number };
type ForwardConfig = {
  enabled: true;
  ssh: { host: string; port: number; user: string; identityFile: string };
  forward: ForwardMapping;
  additionalForwards?: ForwardMapping[];
};

type SupervisorOptions = {
  sshDirectory: string;
  spawnProcess?: typeof spawn;
  log?: (message: string) => void;
  retryBaseMs?: number;
  retryMaxMs?: number;
  stableAfterMs?: number;
  shutdownGraceMs?: number;
};

const SSH_EXECUTABLE = "/usr/bin/ssh";
const CONFIG_NAME = "awp-wsl-forward.json";
const KNOWN_HOSTS_NAME = "known_hosts";
const LOOPBACK = "127.0.0.1";
const DEFAULT_RETRY_BASE_MS = 1_000;
const DEFAULT_RETRY_MAX_MS = 30_000;
const DEFAULT_STABLE_AFTER_MS = 60_000;
const DEFAULT_SHUTDOWN_GRACE_MS = 2_000;
const EXIT_HOOK_KEY = "__piWebSshForwardSupervisorRegistry";

export function parseSshForwardConfig(raw: string): ForwardConfig | null {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid config object");
  const root = value as Record<string, unknown>;
  if (root.enabled === false) {
    if (Object.keys(root).some((key) => key !== "enabled")) throw new Error("disabled config must not contain settings");
    return null;
  }
  if (root.enabled !== true || Object.keys(root).some((key) => !["enabled", "ssh", "forward", "additionalForwards"].includes(key))) {
    throw new Error("config must be explicitly enabled and use known fields");
  }
  const ssh = root.ssh as Record<string, unknown> | null;
  const forward = root.forward as Record<string, unknown> | null;
  if (!ssh || typeof ssh !== "object" || Array.isArray(ssh)
      || Object.keys(ssh).some((key) => !["host", "port", "user", "identityFile"].includes(key))
      || !forward || typeof forward !== "object" || Array.isArray(forward)
      || Object.keys(forward).some((key) => !["localHost", "localPort", "remoteHost", "remotePort"].includes(key))) {
    throw new Error("invalid SSH or forward fields");
  }
  const host = ssh.host;
  const user = ssh.user;
  const identityFile = ssh.identityFile;
  const port = ssh.port;
  const localHost = forward.localHost;
  const localPort = forward.localPort;
  const remoteHost = forward.remoteHost;
  const remotePort = forward.remotePort;
  const safeHost = typeof host === "string" && host.length <= 253 && /^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(host);
  const safeUser = typeof user === "string" && /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(user);
  const safeIdentity = typeof identityFile === "string" && identityFile !== "." && identityFile !== ".."
    && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(identityFile);
  const validPort = (candidate: unknown): candidate is number => Number.isInteger(candidate) && Number(candidate) >= 1 && Number(candidate) <= 65535;
  if (!safeHost || !safeUser || !safeIdentity || !validPort(port)
      || localHost !== LOOPBACK || remoteHost !== LOOPBACK
      || !validPort(localPort) || !validPort(remotePort)) {
    throw new Error("invalid SSH endpoint or non-loopback forward");
  }
  const extra = root.additionalForwards;
  if (extra !== undefined && (!Array.isArray(extra) || extra.length > 4)) throw new Error("invalid additional forwards");
  const additionalForwards: ForwardMapping[] = [];
  const usedPorts = new Set([localPort]);
  for (const item of extra ?? []) {
    if (!item || typeof item !== "object" || Array.isArray(item)
        || Object.keys(item).some((key) => !["localHost", "localPort", "remoteHost", "remotePort"].includes(key))
        || item.localHost !== LOOPBACK || item.remoteHost !== LOOPBACK
        || !validPort(item.localPort) || !validPort(item.remotePort) || usedPorts.has(item.localPort)) {
      throw new Error("invalid additional forward");
    }
    usedPorts.add(item.localPort);
    additionalForwards.push({ localHost: LOOPBACK, localPort: item.localPort, remoteHost: LOOPBACK, remotePort: item.remotePort });
  }
  return {
    enabled: true,
    ssh: { host, port, user, identityFile },
    forward: { localHost: LOOPBACK, localPort, remoteHost: LOOPBACK, remotePort },
    ...(extra !== undefined ? { additionalForwards } : {}),
  };
}

function serviceUid(): number {
  if (typeof process.getuid !== "function") throw new Error("service UID is unavailable");
  return process.getuid();
}

function privateDirectory(path: string, uid: number): void {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid || (stat.mode & 0o077) !== 0) {
    throw new Error("SSH directory is not private to the service");
  }
}

function privateRegularFile(path: string, uid: number): void {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== uid || (stat.mode & 0o077) !== 0) {
    throw new Error("SSH file is not private to the service");
  }
}

function readPrivateConfig(path: string, uid: number): string {
  if (typeof constants.O_NOFOLLOW !== "number") throw new Error("safe file open is unavailable");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o077) !== 0 || stat.size > 8_192) {
      throw new Error("SSH config is not a small private regular file");
    }
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** Prefer the private bind-mounted home when present, including after container recreation. */
export function selectSshForwardHome(persistentHome = "/app/.awp-wsl-forward", fallbackHome = homedir()): string {
  try {
    lstatSync(persistentHome);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallbackHome;
    throw error;
  }
  privateDirectory(persistentHome, serviceUid());
  return persistentHome;
}

/** Reads only ~/.ssh/awp-wsl-forward.json; a missing file means disabled. */
export function readSshForwardConfig(homeDirectory = homedir()): ForwardConfig | null {
  const sshDirectory = join(homeDirectory, ".ssh");
  const configPath = join(sshDirectory, CONFIG_NAME);
  try { lstatSync(configPath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const uid = serviceUid();
  privateDirectory(sshDirectory, uid);
  const raw = readPrivateConfig(configPath, uid);
  const config = parseSshForwardConfig(raw);
  if (!config) return null;
  privateRegularFile(join(sshDirectory, KNOWN_HOSTS_NAME), uid);
  privateRegularFile(join(sshDirectory, config.ssh.identityFile), uid);
  return config;
}

export function buildSshForwardArgs(config: ForwardConfig, sshDirectory: string): string[] {
  const knownHostsFile = join(sshDirectory, KNOWN_HOSTS_NAME);
  const identityFile = join(sshDirectory, config.ssh.identityFile);
  return [
    "-F", "/dev/null", "-N", "-T",
    "-o", "BatchMode=yes",
    "-o", "PreferredAuthentications=publickey",
    "-o", "PasswordAuthentication=no",
    "-o", "KbdInteractiveAuthentication=no",
    "-o", "IdentitiesOnly=yes",
    "-o", "IdentityAgent=none",
    "-o", "StrictHostKeyChecking=yes",
    "-o", `UserKnownHostsFile=${knownHostsFile}`,
    "-o", "GlobalKnownHostsFile=/dev/null",
    "-o", "UpdateHostKeys=no",
    "-o", "ProxyCommand=none",
    "-o", "ProxyJump=none",
    "-o", "PermitLocalCommand=no",
    "-o", "ControlMaster=no",
    "-o", "ControlPath=none",
    "-o", "ExitOnForwardFailure=yes",
    "-o", "ConnectTimeout=10",
    "-o", "ServerAliveInterval=15",
    "-o", "ServerAliveCountMax=3",
    "-i", identityFile,
    "-p", String(config.ssh.port),
    "-l", config.ssh.user,
    "-L", `${LOOPBACK}:${config.forward.localPort}:${LOOPBACK}:${config.forward.remotePort}`,
    ...(config.additionalForwards ?? []).flatMap(forward => ["-L", `${LOOPBACK}:${forward.localPort}:${LOOPBACK}:${forward.remotePort}`]),
    config.ssh.host,
  ];
}

function waitForClose(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (closed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener("close", onClose);
      resolve(closed);
    };
    const onClose = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once("close", onClose);
    if (child.exitCode !== null || child.signalCode !== null) finish(true);
  });
}

export function createSshForwardSupervisor(config: ForwardConfig, options: SupervisorOptions) {
  const spawnProcess = options.spawnProcess ?? spawn;
  const log = options.log ?? ((message: string) => console.warn(message));
  const retryBaseMs = Math.max(100, options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS);
  const retryMaxMs = Math.max(retryBaseMs, options.retryMaxMs ?? DEFAULT_RETRY_MAX_MS);
  const stableAfterMs = options.stableAfterMs ?? DEFAULT_STABLE_AFTER_MS;
  const shutdownGraceMs = options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
  let currentChild: ChildProcess | null = null;
  let restartTimer: NodeJS.Timeout | null = null;
  let failures = 0;
  let started = false;
  let stopped = false;
  let stopPromise: Promise<void> | null = null;

  const onProcessExit = () => {
    stopped = true;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    try { currentChild?.kill("SIGTERM"); } catch { /* process is already exiting */ }
  };

  const scheduleRestart = () => {
    if (stopped || restartTimer) return;
    const waitMs = Math.min(retryBaseMs * (2 ** Math.min(failures, 16)), retryMaxMs);
    failures = Math.min(failures + 1, 16);
    log("[pi-web] SSH forward exited; retrying with bounded backoff");
    restartTimer = setTimeout(() => {
      restartTimer = null;
      launch();
    }, waitMs);
    restartTimer.unref?.();
  };

  const launch = () => {
    if (stopped || currentChild) return;
    const startedAt = Date.now();
    let child: ChildProcess;
    try {
      child = spawnProcess(SSH_EXECUTABLE, buildSshForwardArgs(config, options.sshDirectory), {
        shell: false,
        detached: false,
        stdio: "ignore",
        windowsHide: true,
        env: { HOME: homedir(), PATH: "/usr/bin:/bin", LC_ALL: "C", NODE_ENV: process.env.NODE_ENV ?? "production" },
      });
    } catch {
      scheduleRestart();
      return;
    }
    currentChild = child;
    let settled = false;
    const onFailure = () => {
      if (settled) return;
      settled = true;
      if (currentChild === child) currentChild = null;
      if (stopped) return;
      if (Date.now() - startedAt >= stableAfterMs) failures = 0;
      scheduleRestart();
    };
    child.once("error", onFailure);
    child.once("close", onFailure);
  };

  return {
    start(): void {
      if (started || stopped) return;
      started = true;
      process.once("exit", onProcessExit);
      launch();
    },
    stop(): Promise<void> {
      if (stopPromise) return stopPromise;
      stopped = true;
      process.removeListener("exit", onProcessExit);
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = null;
      const child = currentChild;
      currentChild = null;
      stopPromise = (async () => {
        if (!child || child.exitCode !== null || child.signalCode !== null) return;
        const gracefulClose = waitForClose(child, shutdownGraceMs);
        try { child.kill("SIGTERM"); } catch { /* force-kill below if still open */ }
        if (await gracefulClose) return;
        const forcedClose = waitForClose(child, 1_000);
        try { child.kill("SIGKILL"); } catch { /* process may have exited */ }
        await forcedClose;
      })();
      return stopPromise;
    },
  };
}

interface SupervisorRegistry {
  initialized: boolean;
  controller?: ReturnType<typeof createSshForwardSupervisor>;
}

type GlobalWithSupervisor = typeof globalThis & { [EXIT_HOOK_KEY]?: SupervisorRegistry };

export function startSshForwardSupervisor(): void {
  const global = globalThis as GlobalWithSupervisor;
  const registry = global[EXIT_HOOK_KEY] ??= { initialized: false };
  if (registry.initialized) return;
  registry.initialized = true;
  try {
    const forwardHome = selectSshForwardHome();
    const config = readSshForwardConfig(forwardHome);
    if (!config) return;
    const controller = createSshForwardSupervisor(config, { sshDirectory: join(forwardHome, ".ssh") });
    registry.controller = controller;
    controller.start();
  } catch {
    console.error("[pi-web] SSH forward configuration rejected; forwarding remains disabled");
  }
}

export function stopSshForwardSupervisor(): Promise<void> {
  const registry = (globalThis as GlobalWithSupervisor)[EXIT_HOOK_KEY];
  return registry?.controller?.stop() ?? Promise.resolve();
}
