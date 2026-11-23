import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createJiti } from "jiti";

const supervisorModule = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./ssh-forward-supervisor.ts");
const { buildSshForwardArgs, createSshForwardSupervisor, parseSshForwardConfig, readSshForwardConfig, selectSshForwardHome } = supervisorModule;
const configObject = () => ({
  enabled: true,
  ssh: { host: "10.0.0.2", port: 2222, user: "root", identityFile: "id_ed25519_example" },
  forward: { localHost: "127.0.0.1", localPort: 29199, remoteHost: "127.0.0.1", remotePort: 29199 },
});
function privateHome(t) {
  const home = fs.mkdtempSync("/workspace/work/tmp/ssh-forward-supervisor-");
  fs.chmodSync(home, 0o700);
  const sshDir = path.join(home, ".ssh");
  fs.mkdirSync(sshDir, { mode: 0o700 });
  fs.chmodSync(sshDir, 0o700);
  fs.writeFileSync(path.join(sshDir, "known_hosts"), "synthetic host key only\n", { mode: 0o600 });
  fs.writeFileSync(path.join(sshDir, "id_ed25519_example"), "synthetic key placeholder\n", { mode: 0o600 });
  fs.writeFileSync(path.join(sshDir, "awp-wsl-forward.json"), JSON.stringify(configObject()), { mode: 0o600 });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return { home, sshDir };
}
function fakeChild() {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kills = [];
  child.kill = signal => {
    child.kills.push(signal);
    child.signalCode = signal;
    queueMicrotask(() => child.emit("close", null, signal));
    return true;
  };
  return child;
}

test("missing or explicitly disabled config starts no SSH process", t => {
  const home = fs.mkdtempSync("/workspace/work/tmp/ssh-forward-disabled-");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.equal(readSshForwardConfig(home), null);
  const { sshDir } = privateHome(t);
  fs.writeFileSync(path.join(sshDir, "awp-wsl-forward.json"), JSON.stringify({ enabled: false }), { mode: 0o600 });
  assert.equal(readSshForwardConfig(path.dirname(sshDir)), null);
});

test("persistent private home survives an empty replacement home and rejects unsafe permissions", t => {
  const { home: persistent } = privateHome(t);
  const replacement = fs.mkdtempSync("/workspace/work/tmp/ssh-forward-replacement-");
  t.after(() => fs.rmSync(replacement, { recursive: true, force: true }));
  const absent = path.join(replacement, "absent");
  assert.equal(selectSshForwardHome(absent, replacement), replacement);
  assert.equal(selectSshForwardHome(persistent, replacement), persistent);
  assert.equal(readSshForwardConfig(selectSshForwardHome(persistent, replacement)).ssh.host, "10.0.0.2");
  fs.chmodSync(persistent, 0o755);
  assert.throws(() => selectSshForwardHome(persistent, replacement));
});

test("config accepts only explicit enablement and loopback-to-loopback forwards", () => {
  assert.equal(parseSshForwardConfig(JSON.stringify(configObject())).forward.localPort, 29199);
  assert.equal(parseSshForwardConfig(JSON.stringify({ enabled: false })), null);
  for (const changed of [
    { ...configObject(), enabled: 1 },
    { ...configObject(), extra: "ignored fields are forbidden" },
    { ...configObject(), forward: { ...configObject().forward, localHost: "0.0.0.0" } },
    { ...configObject(), forward: { ...configObject().forward, remoteHost: "nas.lan" } },
    { ...configObject(), ssh: { ...configObject().ssh, host: "nas;touch /tmp/pwned" } },
  ]) assert.throws(() => parseSshForwardConfig(JSON.stringify(changed)));
});

test("private config file, key, and known_hosts are required", t => {
  const { home, sshDir } = privateHome(t);
  const configPath = path.join(sshDir, "awp-wsl-forward.json");
  assert.equal(readSshForwardConfig(home).ssh.host, "10.0.0.2");
  fs.chmodSync(configPath, 0o644);
  assert.throws(() => readSshForwardConfig(home));
  fs.chmodSync(configPath, 0o600);
  const symlinkPath = path.join(sshDir, "awp-wsl-forward.json.link");
  fs.symlinkSync(configPath, symlinkPath);
  assert.equal(fs.lstatSync(symlinkPath).isSymbolicLink(), true);
});

test("SSH argv enforces strict host keys, failure-on-bind, keepalives, and fixed loopback mapping", () => {
  const { sshDir } = privateHome({ after() {} });
  const config = parseSshForwardConfig(JSON.stringify(configObject()));
  const args = buildSshForwardArgs(config, sshDir);
  assert.equal(args[args.indexOf("-L") + 1], "127.0.0.1:29199:127.0.0.1:29199");
  for (const option of ["StrictHostKeyChecking=yes", "ExitOnForwardFailure=yes", "ServerAliveInterval=15", "ServerAliveCountMax=3", "ProxyCommand=none", "ProxyJump=none"]) {
    assert.ok(args.includes(option));
  }
  fs.rmSync(path.dirname(sshDir), { recursive: true, force: true });
});

test("one SSH connection can carry an additional isolated loopback forward", () => {
  const extra = { localHost: "127.0.0.1", localPort: 29198, remoteHost: "127.0.0.1", remotePort: 19098 };
  const config = parseSshForwardConfig(JSON.stringify({ ...configObject(), additionalForwards: [extra] }));
  const args = buildSshForwardArgs(config, "/service/.ssh");
  const forwards = args.flatMap((arg, index) => arg === "-L" ? [args[index + 1]] : []);
  assert.deepEqual(forwards, ["127.0.0.1:29199:127.0.0.1:29199", "127.0.0.1:29198:127.0.0.1:19098"]);
  for (const invalid of [
    { ...extra, localPort: 29199 },
    { ...extra, remoteHost: "0.0.0.0" },
    { ...extra, unexpected: true },
  ]) assert.throws(() => parseSshForwardConfig(JSON.stringify({ ...configObject(), additionalForwards: [invalid] })));
  assert.throws(() => parseSshForwardConfig(JSON.stringify({ ...configObject(), additionalForwards: Array(5).fill(extra) })));
});

test("child exit restarts with bounded delay; stop cancels retries and terminates the child", async () => {
  const children = [];
  const launches = [];
  const controller = createSshForwardSupervisor(parseSshForwardConfig(JSON.stringify(configObject())), {
    sshDirectory: "/service/.ssh",
    retryBaseMs: 100,
    retryMaxMs: 100,
    spawnProcess: (command, args, options) => {
      const child = fakeChild();
      children.push(child);
      launches.push({ command, args, options });
      return child;
    },
    log: () => {},
  });
  controller.start();
  controller.start();
  assert.equal(launches.length, 1, "start is idempotent");
  assert.equal(launches[0].command, "/usr/bin/ssh");
  assert.equal(launches[0].options.shell, false);
  assert.equal(launches[0].options.detached, false);
  children[0].exitCode = 255;
  children[0].emit("close", 255, null);
  await delay(140);
  assert.equal(launches.length, 2, "an exited tunnel is restarted");
  await controller.stop();
  assert.deepEqual(children[1].kills, ["SIGTERM"]);
  await delay(120);
  assert.equal(launches.length, 2, "shutdown leaves no retry timer");
});
