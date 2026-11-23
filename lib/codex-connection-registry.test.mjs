import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test, { after } from "node:test";
import { constants as fsConstants, renameSync, statSync } from "node:fs";
import { chmod, chown, lstat, mkdtemp, open, readFile, stat, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createJiti } from "jiti";

const require = createRequire(import.meta.url);
const windowsConfigStore = require("./windows-private-config-store.cjs");
const testTempDir = process.platform === "win32" ? homedir() : tmpdir();
async function writeConfigFixture(agentDir, fileName, contents) {
  if (process.platform === "win32") {
    return windowsConfigStore.withPrivateConfigLock(agentDir, () => windowsConfigStore.writePrivateConfigFile(agentDir, fileName, contents));
  }
  return writeFile(join(agentDir, fileName), contents, { mode: 0o600 });
}

const root = await mkdtemp(join(testTempDir, "pi-codex-connection-registry-"));
after(() => rm(root, { recursive: true, force: true }));

const jiti = createJiti(import.meta.url, {
  alias: { "server-only": "next/dist/compiled/server-only/empty.js" },
});
const api = await jiti.import("./codex-connection-registry.ts");
const settingsApi = await jiti.import("./execution-engine-settings.ts");

async function newAgentDir() {
  return mkdtemp(join(root, "case-"));
}

test("旧配置只有显式迁移才写入固定 legacy，publicView 不含密码", async (t) => {
  const agentDir = await newAgentDir();
  t.after(() => rm(agentDir, { recursive: true, force: true }));

  const oldConfigPath = join(agentDir, "execution-engines.json");
  const oldConfigBytes = JSON.stringify({
    defaultEngine: "pi",
    codex: { enabled: true, url: "http://legacy.example", username: "old-user", password: "synthetic-secret" },
  });
  await writeConfigFixture(agentDir, "execution-engines.json", oldConfigBytes);

  const beforeMigration = await api.readCodexConnectionRegistry({ agentDir });
  assert.equal(beforeMigration.revision, 0);
  assert.equal(beforeMigration.connections.length, 0);
  await assert.rejects(
    () => stat(join(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE)),
    (error) => error.code === "ENOENT",
  );
  await assert.rejects(
    () => api.createCodexConnection({ name: "new", url: "http://new.example" }, 0, { agentDir }),
    (error) => error.code === "LEGACY_MIGRATION_REQUIRED",
  );

  const migrated = await settingsApi.migrateLegacyCodexSettings(0, { agentDir });
  assert.equal(migrated.connections[0].id, api.LEGACY_CODEX_CONNECTION_ID);
  assert.equal(migrated.connections[0].url, "http://legacy.example");
  assert.equal(migrated.selectedConnectionId, api.LEGACY_CODEX_CONNECTION_ID);
  assert.equal(await readFile(oldConfigPath, "utf8"), oldConfigBytes);

  const publicValue = await api.readPublicCodexConnectionRegistry({ agentDir });
  const publicJson = JSON.stringify(publicValue);
  assert.equal(Object.hasOwn(publicValue.connections[0], "password"), false);
  assert.equal(publicValue.connections[0].hasPassword, true);
  assert.equal(publicJson.includes("synthetic-secret"), false);
  if (process.platform !== "win32") {
    assert.equal((await stat(join(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE))).mode & 0o777, 0o600);
  }

  const registryBytes = await readFile(join(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE), "utf8");
  await assert.rejects(
    () => settingsApi.migrateLegacyCodexSettings(1, { agentDir }),
    (error) => error.code === "REGISTRY_ALREADY_EXISTS",
  );
  assert.equal(await readFile(join(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE), "utf8"), registryBytes);
});

test("连接 ID 在重命名后稳定，地址变更通过新 ID 保留旧连接归属", async (t) => {
  const agentDir = await newAgentDir();
  t.after(() => rm(agentDir, { recursive: true, force: true }));

  const first = await api.createCodexConnection(
    { name: "办公室", url: "http://127.0.0.1:19097/", username: "one", password: "synthetic-one" },
    0,
    { agentDir },
  );
  const firstId = first.connections[0].id;
  assert.match(firstId, /^cc_[0-9a-f-]{36}$/);
  assert.equal(first.selectedConnectionId, null);

  const selected = await api.selectCodexConnection(firstId, first.revision, { agentDir });
  const renamed = await api.renameCodexConnection(firstId, "办公室新名称", selected.revision, { agentDir });
  assert.equal(renamed.connections[0].id, firstId);
  assert.equal(renamed.connections[0].url, "http://127.0.0.1:19097");
  assert.equal(renamed.selectedConnectionId, firstId);

  const second = await api.createCodexConnection(
    { name: "办公室新地址", url: "http://127.0.0.1:29097", username: "two", password: "synthetic-two" },
    renamed.revision,
    { agentDir },
  );
  assert.notEqual(second.connections[1].id, firstId);
  assert.equal(second.connections[0].id, firstId);
  assert.equal(second.connections[0].url, "http://127.0.0.1:19097");
  assert.equal(second.selectedConnectionId, firstId);

  const switched = await api.selectCodexConnection(second.connections[1].id, second.revision, { agentDir });
  const disabled = await api.setCodexConnectionEnabled(second.connections[1].id, false, switched.revision, { agentDir });
  assert.equal(disabled.selectedConnectionId, null);
  assert.equal(disabled.connections[0].enabled, true);
  await assert.rejects(
    () => api.selectCodexConnection(second.connections[1].id, disabled.revision, { agentDir }),
    (error) => error.code === "CONNECTION_DISABLED",
  );

  const publicValue = api.publicView(second);
  assert.equal(publicValue.connections.every((connection) => !Object.hasOwn(connection, "password")), true);
  assert.equal(JSON.stringify(publicValue).includes("synthetic-one"), false);
  assert.equal(JSON.stringify(publicValue).includes("synthetic-two"), false);
});

test("并发同版本写入只有一个成功，过期写入不覆盖已保存字节", async (t) => {
  const agentDir = await newAgentDir();
  t.after(() => rm(agentDir, { recursive: true, force: true }));

  const initial = await api.createCodexConnection(
    { name: "原名称", url: "http://127.0.0.1:19097" },
    0,
    { agentDir },
  );
  const id = initial.connections[0].id;
  const results = await Promise.allSettled([
    api.renameCodexConnection(id, "候选名称甲", initial.revision, { agentDir }),
    api.renameCodexConnection(id, "候选名称乙", initial.revision, { agentDir }),
  ]);

  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = results.find((result) => result.status === "rejected");
  assert.equal(rejected.reason.code, "REVISION_CONFLICT");

  const stored = await api.readCodexConnectionRegistry({ agentDir });
  assert.equal(stored.revision, initial.revision + 1);
  assert(["候选名称甲", "候选名称乙"].includes(stored.connections[0].name));
  assert.equal(
    await readFile(join(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE), "utf8"),
    JSON.stringify(stored, null, 2),
  );
});

test("损坏的现有注册表保持原字节且不会被新写入覆盖", async (t) => {
  const agentDir = await newAgentDir();
  t.after(() => rm(agentDir, { recursive: true, force: true }));

  const path = join(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE);
  const original = "{ malformed registry bytes";
  await writeConfigFixture(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE, original);

  await assert.rejects(
    () => api.createCodexConnection(
      { name: "新连接", url: "http://127.0.0.1:19097" },
      0,
      { agentDir },
    ),
    (error) => error.code === "REGISTRY_INVALID_JSON",
  );
  assert.equal(await readFile(path, "utf8"), original);
});


test("凭据更新只触及目标连接，空密码保留原值且清除需单独调用", async (t) => {
  const agentDir = await newAgentDir();
  t.after(() => rm(agentDir, { recursive: true, force: true }));

  const first = await api.createCodexConnection(
    { name: "端点甲", url: "http://127.0.0.1:19097", username: "甲用户", password: "synthetic-old-a" },
    0,
    { agentDir },
  );
  const second = await api.createCodexConnection(
    { name: "端点乙", url: "http://127.0.0.1:29097", username: "乙用户", password: "synthetic-secret-b" },
    first.revision,
    { agentDir },
  );
  const firstId = first.connections[0].id;
  const secondBefore = second.connections[1];

  const updated = await api.updateCodexConnectionCredentials(
    firstId,
    { username: "甲用户新名", password: "" },
    second.revision,
    { agentDir },
  );
  assert.equal(updated.connections[0].id, firstId);
  assert.equal(updated.connections[0].url, "http://127.0.0.1:19097");
  assert.equal(updated.connections[0].username, "甲用户新名");
  assert.equal(updated.connections[0].password, "synthetic-old-a");
  assert.deepEqual(updated.connections[1], secondBefore);

  const bytesBeforeConflict = await readFile(join(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE), "utf8");
  await assert.rejects(
    () => api.updateCodexConnectionCredentials(
      firstId,
      { username: "过期写入" },
      second.revision,
      { agentDir },
    ),
    (error) => error.code === "REVISION_CONFLICT",
  );
  assert.equal(
    await readFile(join(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE), "utf8"),
    bytesBeforeConflict,
  );

  const passwordUpdated = await api.updateCodexConnectionCredentials(
    firstId,
    { password: "synthetic-new-a" },
    updated.revision,
    { agentDir },
  );
  assert.equal(passwordUpdated.connections[0].username, "甲用户新名");
  assert.equal(passwordUpdated.connections[0].password, "synthetic-new-a");
  assert.deepEqual(passwordUpdated.connections[1], secondBefore);

  const cleared = await api.clearCodexConnectionPassword(
    firstId,
    passwordUpdated.revision,
    { agentDir },
  );
  assert.equal(cleared.connections[0].password, "");
  assert.equal(cleared.connections[0].username, "甲用户新名");
  assert.deepEqual(cleared.connections[1], secondBefore);
  await assert.rejects(
    () => api.updateCodexConnectionCredentials(
      firstId,
      { url: "http://127.0.0.1:39097" },
      cleared.revision,
      { agentDir },
    ),
    (error) => error.code === "INVALID_INPUT",
  );
});

test("注册表读写拒绝符号链接且不改动链接目标", async (t) => {
  if (process.platform === "win32") return t.skip("Windows junction 与 ACL 由 native helper 合成测试覆盖");
  const agentDir = await newAgentDir();
  t.after(() => rm(agentDir, { recursive: true, force: true }));

  const targetPath = join(root, "symlink-target.json");
  const registryPath = join(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE);
  const targetBytes = "{ synthetic target bytes";
  await writeFile(targetPath, targetBytes, { mode: 0o600 });
  await symlink(targetPath, registryPath);

  await assert.rejects(
    () => api.readCodexConnectionRegistry({ agentDir }),
    (error) => error.code === "CONFIG_SYMLINK",
  );
  await assert.rejects(
    () => api.createCodexConnection(
      { name: "新连接", url: "http://127.0.0.1:19097" },
      0,
      { agentDir },
    ),
    (error) => error.code === "CONFIG_SYMLINK",
  );
  assert.equal((await lstat(registryPath)).isSymbolicLink(), true);
  assert.equal(await readFile(targetPath, "utf8"), targetBytes);
});

test("目录同步失败在替换后返回待确认且不会自动重试", async (t) => {
  if (process.platform === "win32") return t.skip("Windows 使用 FlushFileBuffers 与 MoveFileEx write-through");
  const agentDir = await newAgentDir();
  t.after(() => rm(agentDir, { recursive: true, force: true }));

  const initial = await api.createCodexConnection(
    { name: "原名称", url: "http://127.0.0.1:19097" },
    0,
    { agentDir },
  );
  const before = await readFile(join(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE), "utf8");

  const probe = await open(join(agentDir, "sync-probe"), "w");
  const fileHandlePrototype = Object.getPrototypeOf(probe);
  await probe.close();
  const originalSync = fileHandlePrototype.sync;
  let directorySyncCalls = 0;
  fileHandlePrototype.sync = async function (...args) {
    if ((await this.stat()).isDirectory()) {
      directorySyncCalls += 1;
      throw new Error("synthetic directory sync failure");
    }
    return originalSync.apply(this, args);
  };

  try {
    await assert.rejects(
      () => api.renameCodexConnection(initial.connections[0].id, "替换后的名称", initial.revision, { agentDir }),
      (error) => {
        assert.equal(error.code, "COMMIT_RESULT_UNCERTAIN");
        assert.equal(error.outcome, "pending");
        assert.equal(error.revision, initial.revision + 1);
        return true;
      },
    );
  } finally {
    fileHandlePrototype.sync = originalSync;
  }

  assert.equal(directorySyncCalls, 1);
  const after = await readFile(join(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE), "utf8");
  assert.notEqual(after, before);
  const stored = await api.readCodexConnectionRegistry({ agentDir });
  assert.equal(stored.revision, initial.revision + 1);
  assert.equal(stored.connections[0].name, "替换后的名称");
});


test("拒绝错误 owner 和过宽权限，且不自动修复现有配置", async (t) => {
  if (process.platform === "win32") return t.skip("Windows owner/DACL 拒绝由 native helper 合成测试覆盖");
  const agentDir = await newAgentDir();
  t.after(() => rm(agentDir, { recursive: true, force: true }));

  const initial = await api.createCodexConnection(
    { name: "权限检查", url: "http://127.0.0.1:19097" },
    0,
    { agentDir },
  );
  const path = join(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE);
  const originalBytes = await readFile(path, "utf8");

  await chmod(path, 0o640);
  await assert.rejects(
    () => api.readCodexConnectionRegistry({ agentDir }),
    (error) => error.code === "CONFIG_PERMISSIONS_TOO_WIDE",
  );
  await assert.rejects(
    () => api.renameCodexConnection(initial.connections[0].id, "不应写入", initial.revision, { agentDir }),
    (error) => error.code === "CONFIG_PERMISSIONS_TOO_WIDE",
  );
  assert.equal((await stat(path)).mode & 0o777, 0o640);
  assert.equal(await readFile(path, "utf8"), originalBytes);

  await chmod(path, 0o600);
  if (typeof process.geteuid === "function" && process.geteuid() === 0) {
    const otherUid = process.geteuid() === 65535 ? 1 : process.geteuid() + 1;
    await chown(path, otherUid, process.getegid());
    await assert.rejects(
      () => api.readCodexConnectionRegistry({ agentDir }),
      (error) => error.code === "CONFIG_OWNER_MISMATCH",
    );
    await assert.rejects(
      () => api.renameCodexConnection(initial.connections[0].id, "不应写入", initial.revision, { agentDir }),
      (error) => error.code === "CONFIG_OWNER_MISMATCH",
    );
    assert.equal((await stat(path)).uid, otherUid);
    assert.equal(await readFile(path, "utf8"), originalBytes);
  }
});

test("lstat 后文件被换成 FIFO 时以实际句柄类型拒绝且不阻塞", async (t) => {
  if (process.platform !== "linux") return t.skip("该竞争场景使用 Linux FIFO");

  const agentDir = await newAgentDir();
  t.after(() => rm(agentDir, { recursive: true, force: true }));

  const initial = await api.createCodexConnection(
    { name: "FIFO 竞争", url: "http://127.0.0.1:19097" },
    0,
    { agentDir },
  );
  const path = join(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE);
  const backupPath = join(agentDir, "registry-before-fifo");
  const fifoPath = join(agentDir, "registry-fifo");
  execFileSync("mkfifo", [fifoPath]);

  const statsPrototype = Object.getPrototypeOf(statSync(path));
  const originalIsFile = statsPrototype.isFile;
  let replaceAfterLstat = true;
  let replaced = false;
  statsPrototype.isFile = function (...args) {
    const isFile = originalIsFile.apply(this, args);
    if (replaceAfterLstat && isFile) {
      replaceAfterLstat = false;
      replaced = true;
      renameSync(path, backupPath);
      renameSync(fifoPath, path);
    }
    return isFile;
  };

  let writerReleasedReader = false;
  const releaseTimer = setTimeout(() => {
    writerReleasedReader = true;
    open(path, fsConstants.O_WRONLY | fsConstants.O_NONBLOCK)
      .then((handle) => handle.close())
      .catch(() => {});
  }, 1000);

  try {
    await assert.rejects(
      () => api.readCodexConnectionRegistry({ agentDir }),
      (error) => error.code === "CONFIG_NOT_REGULAR_FILE",
    );
  } finally {
    clearTimeout(releaseTimer);
    statsPrototype.isFile = originalIsFile;
  }

  assert.equal(replaced, true);
  assert.equal(writerReleasedReader, false);
});


test("注册表拒绝非规范大写连接 ID，保持与会话来源编码一致", async (t) => {
  const agentDir = await newAgentDir();
  t.after(() => rm(agentDir, { recursive: true, force: true }));
  const created = await api.createCodexConnection({ name: "测试", url: "http://127.0.0.1:19097", username: "", password: "" }, 0, { agentDir });
  created.connections[0].id = "cc_AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE";
  const path = join(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE);
  const bytes = JSON.stringify(created);
  await writeConfigFixture(agentDir, api.CODEX_CONNECTION_REGISTRY_FILE, bytes);
  await assert.rejects(() => api.readCodexConnectionRegistry({ agentDir }), (error) => error.code === "REGISTRY_INVALID");
  assert.equal(await readFile(path, "utf8"), bytes);
});

test('legacy 连接可更改显示名称且不改变来源、地址和凭据', async (t) => {
 const agentDir=await newAgentDir();t.after(()=>rm(agentDir,{recursive:true,force:true}));
 const old=JSON.stringify({defaultEngine:'pi',codex:{enabled:true,url:'http://legacy.example',username:'fixture',password:'fixture-secret'}});
 await writeConfigFixture(agentDir,'execution-engines.json',old);
 const migrated=await settingsApi.migrateLegacyCodexSettings(0,{agentDir});
 const renamed=await api.renameCodexConnection('legacy','群晖本地 Codex',migrated.revision,{agentDir});
 assert.equal(renamed.connections[0].id,'legacy');assert.equal(renamed.connections[0].name,'群晖本地 Codex');assert.equal(renamed.connections[0].url,'http://legacy.example');assert.equal(renamed.connections[0].password,'fixture-secret');assert.equal(renamed.selectedConnectionId,'legacy');assert.equal(await readFile(join(agentDir,'execution-engines.json'),'utf8'),old);
});

test("Windows native storage is wired through engine settings and connection registry", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows module integration requires the native helper");

  const agentDir = await newAgentDir();
  t.after(() => rm(agentDir, { recursive: true, force: true }));
  const options = { agentDir };
  const defaults = await settingsApi.readExecutionEngineSettings(options);
  assert.equal(defaults.defaultEngine, "pi");

  const saved = await settingsApi.saveExecutionEngineSettings({
    codex: {
      enabled: true,
      url: "http://synthetic.example",
      username: "synthetic-user",
      password: "synthetic-windows-secret",
    },
  }, options);
  assert.equal(saved.codex.hasPassword, true);
  assert.equal(JSON.stringify(saved).includes("synthetic-windows-secret"), false);

  const migrated = await settingsApi.migrateLegacyCodexSettings(0, options);
  assert.equal(migrated.connections[0].id, "legacy");
  const created = await api.createCodexConnection(
    { name: "合成连接", url: "http://second-synthetic.example", password: "synthetic-registry-secret" },
    migrated.revision,
    options,
  );
  assert.equal(created.revision, migrated.revision + 1);
  const finalRegistry = await api.readCodexConnectionRegistry(options);
  assert.equal(finalRegistry.connections.length, 2);
  assert.equal(finalRegistry.connections[0].password, "synthetic-windows-secret");
  const publicRegistry = await api.readPublicCodexConnectionRegistry(options);
  assert.equal(JSON.stringify(publicRegistry).includes("synthetic-windows-secret"), false);
  assert.equal(JSON.stringify(publicRegistry).includes("synthetic-registry-secret"), false);
});
