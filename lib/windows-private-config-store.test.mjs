import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const store = require("./windows-private-config-store.cjs");
const mutex = require("./agent-state-mutex.cjs");

function withTimeout(promise, timeoutMs, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeoutMs); }),
  ]).finally(() => clearTimeout(timer));
}

function findLockHelperPid() {
  const systemRoot = process.env.SystemRoot || "C:\\Windows";
  const powershell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    `$parentId = ${process.pid}`,
    "$self = $PID",
    "$found = @(Get-CimInstance Win32_Process -Filter \"ParentProcessId = $parentId\" | Where-Object { $_.ProcessId -ne $self -and $_.CommandLine -match 'windows-private-config-store[.]ps1' })",
    "if ($found.Count -ne 1) { exit 41 }",
    "[Console]::Out.Write($found[0].ProcessId)",
  ].join("; ");
  const output = execFileSync(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 10000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  const pid = Number(output);
  assert.equal(Number.isSafeInteger(pid) && pid > 0, true, "could not identify the synthetic lock helper");
  return pid;
}

function killLockHelper(pid) {
  execFileSync("taskkill.exe", ["/PID", String(pid), "/F"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 10000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

test("private config APIs fail closed off Windows while the Unix lock delegates unchanged", async (t) => {
  if (process.platform === "win32") return t.skip("Windows-specific APIs are covered by the native integration test");

  const root = await mkdtemp(join(tmpdir(), "pi-private-config-unix-lock-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(await mutex.withPrivateConfigLock(root, async () => "unix-lock-ok"), "unix-lock-ok");
  await assert.rejects(
    () => store.readPrivateConfigFile(root, "execution-engines.json"),
    (error) => error.code === "WINDOWS_ONLY",
  );
});

test("Windows Node adapter uses the packaged helper and holds its cross-process lock for the full callback", async (t) => {
  if (process.platform !== "win32") return t.skip("requires Windows PowerShell and native file handles");

  const root = await mkdtemp(join(homedir(), ".pi-private-config-windows-"));
  const agentDir = join(root, "agent");
  await mkdir(agentDir);
  t.after(() => rm(root, { recursive: true, force: true }));

  const contents = JSON.stringify({ defaultEngine: "pi", codex: { password: "synthetic-secret" } });
  await assert.rejects(
    () => store.readPrivateConfigFile(agentDir, "execution-engines.json"),
    (error) => error.code === "WINDOWS_CONFIG_LOCK_REQUIRED",
  );
  await assert.rejects(
    () => store.writePrivateConfigFile(agentDir, "execution-engines.json", contents),
    (error) => error.code === "WINDOWS_CONFIG_LOCK_REQUIRED",
  );
  const roundTrip = await mutex.withPrivateConfigLock(agentDir, async () => {
    await store.writePrivateConfigFile(agentDir, "execution-engines.json", contents);
    return store.readPrivateConfigFile(agentDir, "execution-engines.json");
  });
  assert.deepEqual(roundTrip, { exists: true, contents });

  let release;
  let entered;
  const hold = new Promise((resolve) => { release = resolve; });
  const ready = new Promise((resolve) => { entered = resolve; });
  const first = mutex.withPrivateConfigLock(agentDir, async () => {
    entered();
    await hold;
  }, { timeoutMs: 5000 });
  await Promise.race([ready, first.then(() => { throw new Error("lock callback ended before signaling entry"); })]);
  try {
    await assert.rejects(
      () => mutex.withPrivateConfigLock(agentDir, async () => {}, { timeoutMs: 150 }),
      (error) => error.code === "LOCK_BUSY",
    );
  } finally {
    release();
    await first;
  }

  await assert.rejects(
    () => mutex.withPrivateConfigLock(agentDir, async () => { throw new Error("synthetic callback failure"); }),
    /synthetic callback failure/,
  );
  assert.equal(await mutex.withPrivateConfigLock(agentDir, async () => "released"), "released");

  const mutexPath = join(process.cwd(), "lib", "agent-state-mutex.cjs");
  const childSource = `
    const mutex = require(${JSON.stringify(mutexPath)});
    mutex.withPrivateConfigLock(${JSON.stringify(agentDir)}, async () => {
      process.stdout.write("PARENT_LOCKED\\n");
      setTimeout(() => process.exit(23), 100);
    }, { timeoutMs: 5000 }).catch(() => process.exit(24));
  `;
  const child = spawn(process.execPath, ["-e", childSource], {
    cwd: process.cwd(),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let childOutput = "";
  let childError = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { childOutput += chunk; });
  child.stderr.on("data", (chunk) => { childError += chunk; });
  const childExit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("lock owner subprocess did not exit"));
    }, 10000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => { clearTimeout(timer); resolve(code); });
  });
  assert.equal(childOutput.includes("PARENT_LOCKED"), true, childError);
  assert.equal(childExit, 23);
  assert.equal(await mutex.withPrivateConfigLock(agentDir, async () => "released-after-process-death", { timeoutMs: 3000 }), "released-after-process-death");

  const crashDir = join(root, "crash-agent");
  await mkdir(crashDir);
  let signalCrashEntered;
  let signalWriteDispatched;
  let releaseLateRequest;
  let signalLateRequestDone;
  const crashEntered = new Promise((resolve) => { signalCrashEntered = resolve; });
  const writeDispatched = new Promise((resolve) => { signalWriteDispatched = resolve; });
  const lateRequestGate = new Promise((resolve) => { releaseLateRequest = resolve; });
  const lateRequestDone = new Promise((resolve) => { signalLateRequestDone = resolve; });
  const staleContents = "x".repeat(store.MAX_CONFIG_BYTES);
  const currentContents = JSON.stringify({ password: "synthetic-current-secret" });
  let lateRequestError;
  let helperPid;
  t.after(async () => {
    if (helperPid) {
      try { killLockHelper(helperPid); } catch { /* helper may already have exited */ }
    }
    releaseLateRequest();
    await withTimeout(lateRequestDone, 10000, "detached test callback did not clean up").catch(() => {});
  });
  const crashedTransaction = mutex.withPrivateConfigLock(crashDir, async () => {
    signalCrashEntered();
    try {
      const write = store.writePrivateConfigFile(crashDir, "execution-engines.json", staleContents);
      signalWriteDispatched();
      await write;
    } catch {
      // The transaction is intentionally held open while the owner helper is killed.
    }
    await lateRequestGate;
    try {
      await store.writePrivateConfigFile(crashDir, "execution-engines.json", staleContents);
    } catch (error) {
      lateRequestError = error;
    }
    signalLateRequestDone();
  }, { timeoutMs: 5000 });

  await withTimeout(crashEntered, 10000, "lock callback did not start");
  helperPid = findLockHelperPid();
  await withTimeout(writeDispatched, 10000, "write request was not dispatched");
  killLockHelper(helperPid);
  const crashedOutcome = await withTimeout(
    crashedTransaction.then(() => null, (error) => error),
    10000,
    "lock callback promise hung after helper termination",
  );
  assert.equal(crashedOutcome?.code, "COMMIT_RESULT_UNCERTAIN");

  const secondWriterResult = await withTimeout(mutex.withPrivateConfigLock(crashDir, async () => {
    await store.writePrivateConfigFile(crashDir, "execution-engines.json", currentContents);
    return store.readPrivateConfigFile(crashDir, "execution-engines.json");
  }, { timeoutMs: 5000 }), 15000, "second writer did not acquire the released lock");
  assert.deepEqual(secondWriterResult, { exists: true, contents: currentContents });

  releaseLateRequest();
  await withTimeout(lateRequestDone, 10000, "detached callback did not finish its rejected late request");
  assert.equal(typeof lateRequestError?.code, "string");
  assert.equal(`${crashedOutcome.message} ${lateRequestError.message}`.includes("synthetic-"), false);
  const finalRead = await mutex.withPrivateConfigLock(crashDir, async () =>
    store.readPrivateConfigFile(crashDir, "execution-engines.json"));
  assert.deepEqual(finalRead, { exists: true, contents: currentContents });
});
