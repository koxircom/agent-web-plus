import assert from "node:assert/strict";
import test from "node:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const { createPromptDeliveryStore } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./prompt-delivery.ts");
const base = process.env.AWP_TEST_PRIVATE_ROOT;
if (!base) throw new Error("A dedicated trusted test root is required");

function fixture(t) {
  const outer = mkdtempSync(join(tmpdir(), "awp-receipt-agent-")); chmodSync(outer, 0o755);
  const agent = join(outer, "agent"); mkdirSync(agent, { mode: 0o755 }); mkdirSync(join(agent, "state"), { mode: 0o777 }); chmodSync(join(agent, "state"), 0o777);
  const privateRoot = mkdtempSync(join(base, "awp-receipt-test-")); chmodSync(privateRoot, 0o700);
  t.after(() => { rmSync(outer, { recursive: true, force: true }); rmSync(privateRoot, { recursive: true, force: true }); });
  return { agent, privateRoot };
}

test("private receipts survive restart and cannot be replaced by a separate uid", async t => {
  const { agent, privateRoot } = fixture(t), sid = randomUUID(), id = randomUUID(), command = { type: "prompt", message: "隔离消息" };
  const first = createPromptDeliveryStore(agent, { privateRoot });
  assert.equal(first.stage(sid, id, command).status, "staged");
  assert.equal(readdirSync(privateRoot).filter(name => name.startsWith("pi-web-prompt-deliveries-v1-")).length, 1, "the durable root must actually be inside the private directory");
  const alias = join(privateRoot, "agent-alias"); symlinkSync(agent, alias);
  assert.equal(createPromptDeliveryStore(alias, { privateRoot }).receipt(sid, id).status, "staged", "aliases of one agent must share the same deduplication root");
  const attacker = spawnSync(process.execPath, ["-e", "require('node:fs').renameSync(process.argv[1], process.argv[1]+'.held')", privateRoot], { uid: 65534, gid: 65534, encoding: "utf8" });
  assert.notEqual(attacker.status, 0, "another uid must not be able to replace the private root");
  const legacy = join(agent, "state", "prompt-deliveries-v1"), hash = value => createHash("sha256").update(value).digest("hex");
  const fake = spawnSync(process.execPath, ["-e", "const fs=require('node:fs'),p=require('node:path'),x=JSON.parse(fs.readFileSync(0,'utf8'));fs.mkdirSync(p.join(x.root,x.sid),{recursive:true});fs.writeFileSync(p.join(x.root,x.sid,x.id+'.json'),JSON.stringify(x.row))"], {
    uid: 65534, gid: 65534, input: JSON.stringify({ root: legacy, sid: hash(sid), id: hash(id), row: { requestId: id, fingerprint: hash(JSON.stringify([command.message, [], null, null])), at: Date.now(), receipt: { status: "accepted" }, command } }), encoding: "utf8",
  });
  assert.equal(fake.status, 0, "the fixture must reproduce a writable legacy ancestor");
  let executions = 0;
  await first.run(sid, id, command, async () => { executions++; });
  assert.equal(executions, 1, "a forged legacy receipt must not suppress the actual delivery");
  rmSync(legacy, { recursive: true, force: true });
  const restarted = createPromptDeliveryStore(agent, { privateRoot });
  await first.run(sid, id, command, async () => { executions++; });
  assert.equal(executions, 1); assert.equal(restarted.receipt(sid, id).status, "accepted");
});

test("legacy inbox and unsafe paths fail closed before a private store is initialized", t => {
  const { agent, privateRoot } = fixture(t);
  mkdirSync(join(agent, "state", "prompt-deliveries-v1"));
  assert.throws(() => createPromptDeliveryStore(agent, { privateRoot }), /migration/i);
  assert.throws(() => createPromptDeliveryStore(agent, { privateRoot: tmpdir() }), /private|unsafe|path/i);
  const link = join(privateRoot, "link"); symlinkSync(privateRoot, link);
  assert.throws(() => createPromptDeliveryStore(agent, { privateRoot: link }), /private|unsafe|path/i);
});

test("two processes cannot dispatch the same private staged request", async t => {
  const { agent, privateRoot } = fixture(t), sid = randomUUID(), id = randomUUID(), command = { type: "prompt", message: "同一隔离请求" };
  createPromptDeliveryStore(agent, { privateRoot }).stage(sid, id, command);
  const modulePath = fileURLToPath(new URL("./prompt-delivery.ts", import.meta.url)), marker = join(agent, "executed");
  const code = `import {createJiti} from 'jiti';import {appendFileSync} from 'node:fs';const [agent,root,sid,id,modulePath,marker]=process.argv.slice(1);const {createPromptDeliveryStore}=await createJiti(import.meta.url,{tsconfigPaths:true}).import(modulePath);await createPromptDeliveryStore(agent,{privateRoot:root}).run(sid,id,{type:'prompt',message:'同一隔离请求'},async()=>{appendFileSync(marker,'x');await new Promise(r=>setTimeout(r,100))})`;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code, agent, privateRoot, sid, id, modulePath, marker], { cwd: process.cwd(), stdio: ["ignore", "ignore", "pipe"] });
    let error = ""; child.stderr.on("data", part => { error += part; }); child.on("error", reject); child.on("exit", code => code === 0 ? resolve() : reject(Error(error)));
  });
  await Promise.all([run(), run()]);
  assert.equal(await (await import("node:fs/promises")).readFile(marker, "utf8"), "x");
});
