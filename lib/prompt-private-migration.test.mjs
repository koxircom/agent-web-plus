import assert from "node:assert/strict";
import test from "node:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const j = createJiti(import.meta.url, { tsconfigPaths: true });
const { createPromptDeliveryStore } = await j.import("./prompt-delivery.ts");
const { migrateLegacyPromptReceipts, recoverInterruptedPromptMigrationLock } = await j.import("./prompt-private-migration.ts");
const { promptPrivateStoreName } = await j.import("./prompt-private-root.ts");
const base = process.env.AWP_TEST_PRIVATE_ROOT;
if (!base) throw new Error("A dedicated trusted test root is required");

function fixture(t) {
  const agent = mkdtempSync(join(tmpdir(), "awp-prompt-migrate-")); chmodSync(agent, 0o700);
  const privateRoot = mkdtempSync(join(base, "awp-prompt-migrate-")); chmodSync(privateRoot, 0o700);
  t.after(() => { rmSync(agent, { recursive: true, force: true }); rmSync(privateRoot, { recursive: true, force: true }); });
  return { agent, privateRoot, legacy: createPromptDeliveryStore(agent), sid: randomUUID() };
}

test("offline migration retains originals and makes old admissions uncertain without replay", async t => {
  const { agent, privateRoot, legacy, sid } = fixture(t);
  const staged = randomUUID(), accepted = randomUUID(), committed = randomUUID(), cancelled = randomUUID(), recalled = randomUUID(), rejected = randomUUID();
  const command = { type: "prompt", message: "隔离原文", images: [{ type: "image", mimeType: "image/png", data: "aGVsbG8=" }] };
  legacy.stage(sid, staged, command);
  for (const id of [accepted, committed, cancelled, recalled]) await legacy.run(sid, id, command, async () => {});
  await legacy.commit(sid, committed, { handled: true }); legacy.cancel(sid, cancelled); legacy.recall(sid, recalled);
  await assert.rejects(legacy.run(sid, rejected, command, async () => { throw Error("fixture rejection"); }));
  const before = readdirSync(privateRoot);
  const dry = migrateLegacyPromptReceipts(agent, privateRoot, { dryRun: true });
  assert.equal(dry.count, 6); assert.deepEqual(readdirSync(privateRoot), before, "dry run must not write");
  let offlineChecks = 0;
  const migrated = migrateLegacyPromptReceipts(agent, privateRoot, { dryRun: false, assertOffline: () => { offlineChecks++; } });
  assert.equal(offlineChecks, 2); assert.equal(migrated.sourceDigest, dry.sourceDigest); assert.equal(migrated.count, 6);
  assert.equal(legacy.receipt(sid, staged).status, "staged", "source must not change");
  const current = createPromptDeliveryStore(agent, { privateRoot });
  for (const id of [staged, accepted, committed, cancelled, recalled, rejected]) assert.equal(current.receipt(sid, id).status, "unconfirmed");
  assert.equal(current.stage(sid, staged, command).status, "unconfirmed");
  let executions = 0; await current.run(sid, staged, command, async () => { executions++; });
  assert.equal(executions, 0, "an old staged item must never be automatically replayed");
  assert.throws(() => current.queueTransaction(sid, tx => tx.assertMutable(accepted, { message: command.message, images: command.images })), /manual review/);
  const recovered = current.pending(sid).find(row => row.requestId === staged);
  assert.equal(recovered.status, "unconfirmed"); assert.equal(recovered.message, command.message); assert.deepEqual(recovered.images, command.images);
  assert.deepEqual(current.entryIds(sid), {});
  const fresh = randomUUID(); current.stage(sid, fresh, command); await current.run(sid, fresh, command, async () => { executions++; });
  assert.equal(executions, 1); assert.equal(current.receipt(sid, fresh).status, "accepted");
});

test("interrupted migration and existing locks never replace the source or publish partial data", t => {
  const { agent, privateRoot, legacy, sid } = fixture(t), id = randomUUID();
  legacy.stage(sid, id, { type: "prompt", message: "原文" });
  const target = join(privateRoot, promptPrivateStoreName(agent));
  let checks = 0;
  assert.throws(() => migrateLegacyPromptReceipts(agent, privateRoot, { dryRun: false, assertOffline: () => { if (++checks === 2) throw Error("writer resumed"); } }), /writer resumed/);
  assert.equal(existsSync(target), false); assert.equal(legacy.receipt(sid, id).status, "staged");
  assert.throws(() => createPromptDeliveryStore(agent, { privateRoot }), /migration/i);
  const lock = join(privateRoot, `.prompt-migration-${promptPrivateStoreName(agent)}.lock`); mkdirSync(lock, { mode: 0o700 });
  assert.throws(() => migrateLegacyPromptReceipts(agent, privateRoot, { dryRun: false, assertOffline: () => {} }));
  assert.equal(existsSync(lock), true, "a lock owned by another process must not be removed");
});

test("a source directory swap during migration fails closed", t => {
  const { agent, privateRoot, legacy, sid } = fixture(t), id = randomUUID();
  legacy.stage(sid, id, { type: "prompt", message: "原文" });
  const source = join(agent, "state", "prompt-deliveries-v1"), saved = source + ".held";
  let checks = 0;
  assert.throws(() => migrateLegacyPromptReceipts(agent, privateRoot, { dryRun: false, assertOffline: () => {
    if (++checks === 2) { renameSync(source, saved); mkdirSync(source, { mode: 0o700 }); }
  } }), /source changed/i);
  assert.equal(existsSync(join(privateRoot, promptPrivateStoreName(agent))), false);
  rmSync(source, { recursive: true, force: true }); renameSync(saved, source);
  assert.equal(legacy.receipt(sid, id).status, "staged");
});

test("a killed migration can be explicitly recovered offline and retried without replay", async t => {
  const { agent, privateRoot, legacy, sid } = fixture(t), id = randomUUID();
  legacy.stage(sid, id, { type: "prompt", message: "中断前原文" });
  const modulePath = fileURLToPath(new URL("./prompt-private-migration.ts", import.meta.url));
  const code = `import {createJiti} from 'jiti';const [file,agent,root]=process.argv.slice(1);const {migrateLegacyPromptReceipts}=await createJiti(import.meta.url,{tsconfigPaths:true}).import(file);let checks=0;migrateLegacyPromptReceipts(agent,root,{dryRun:false,assertOffline:()=>{if(++checks===2)process.kill(process.pid,'SIGKILL')}})`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", code, modulePath, agent, privateRoot], { cwd: process.cwd(), encoding: "utf8", timeout: 15000 });
  const lock = join(privateRoot, `.prompt-migration-${promptPrivateStoreName(agent)}.lock`);
  const target = join(privateRoot, promptPrivateStoreName(agent));
  assert.equal(child.signal, "SIGKILL");
  assert.equal(existsSync(target), false);
  assert.equal(legacy.receipt(sid, id).status, "staged");
  assert.equal(readdirSync(lock).length, 0, "SIGKILL should leave the original empty lock");

  let recoveryChecks = 0;
  recoverInterruptedPromptMigrationLock(agent, privateRoot, { assertOffline: () => { recoveryChecks++; } });
  assert.equal(recoveryChecks, 2, "recovery requires two caller-provided offline checks");
  assert.equal(existsSync(lock), false);
  assert.equal(existsSync(target), false, "recovery only releases the lock; it does not publish a destination");
  assert.equal(legacy.receipt(sid, id).status, "staged", "recovery must preserve the source receipt");

  let retryChecks = 0;
  migrateLegacyPromptReceipts(agent, privateRoot, { dryRun: false, assertOffline: () => { retryChecks++; } });
  assert.equal(retryChecks, 2);
  assert.equal(existsSync(target), true);
  assert.equal(legacy.receipt(sid, id).status, "staged");
  const current = createPromptDeliveryStore(agent, { privateRoot });
  assert.equal(current.receipt(sid, id).status, "unconfirmed");
  let executions = 0;
  await current.run(sid, id, { type: "prompt", message: "中断前原文" }, async () => { executions++; });
  assert.equal(executions, 0, "retry must never resend the old staged prompt");
});

test("recovery refuses a live writer, a non-empty lock, and an unsafe lock", async t => {
  const { agent, privateRoot } = fixture(t);
  const lock = join(privateRoot, `.prompt-migration-${promptPrivateStoreName(agent)}.lock`);
  const active = spawn(process.execPath, ["-e", `const fs=require('node:fs');fs.mkdirSync(process.argv[1],{mode:0o700});process.stdout.write('READY\\n');setInterval(()=>{},1000)`, lock], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve, reject) => {
    active.once("error", reject);
    active.stdout.once("data", resolve);
  });
  try {
    assert.throws(() => recoverInterruptedPromptMigrationLock(agent, privateRoot, { assertOffline: () => {
      if (active.exitCode === null && active.signalCode === null) throw new Error("active migration writer");
    } }), /active migration writer/);
    assert.equal(existsSync(lock), true, "an active lock must remain untouched");
  } finally {
    active.kill("SIGTERM");
    await once(active, "exit");
  }

  let offlineChecks = 0;
  writeFileSync(join(lock, "owner"), "active", { mode: 0o600 });
  assert.throws(() => recoverInterruptedPromptMigrationLock(agent, privateRoot, { assertOffline: () => { offlineChecks++; } }), /unsafe or non-empty/);
  assert.equal(existsSync(join(lock, "owner")), true, "non-empty lock contents must remain untouched");
  assert.equal(offlineChecks, 0, "malformed locks are rejected before offline authorization");

  rmSync(join(lock, "owner"));
  chmodSync(lock, 0o755);
  assert.throws(() => recoverInterruptedPromptMigrationLock(agent, privateRoot, { assertOffline: () => { offlineChecks++; } }), /unsafe or non-empty/);
  assert.equal(existsSync(lock), true, "an unsafe lock must remain untouched");
  assert.equal(offlineChecks, 0);
});
