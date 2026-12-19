import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { OdooLanHandoff } from "./odoo-lan-types.ts";

export interface OdooWakeIntent extends OdooLanHandoff { resource: string }
export interface OdooWakeJournal {
  put(intent: OdooWakeIntent): void;
  list(instanceId: string, sessionId?: string): OdooWakeIntent[];
  remove(intent: OdooWakeIntent): void;
}

function valid(value: unknown): value is OdooWakeIntent {
  const row = value as OdooWakeIntent | undefined;
  return Boolean(row && typeof row.resource === "string" && /^[a-zA-Z0-9_.:-]{1,160}$/.test(row.resource)
    && typeof row.sessionId === "string" && row.sessionId.length > 0 && row.sessionId.length <= 200
    && typeof row.instanceId === "string" && row.instanceId.length > 0 && row.instanceId.length <= 200
    && typeof row.handoffId === "string" && row.handoffId.length > 0 && row.handoffId.length <= 200
    && typeof row.token === "string" && row.token.length > 0 && row.token.length <= 256
    && Number.isSafeInteger(row.generation) && row.generation > 0
    && typeof row.resumeTask === "string" && row.resumeTask.length > 0 && row.resumeTask.length <= 1200);
}
const identity = (row: OdooWakeIntent) => createHash("sha256")
  .update(JSON.stringify([row.instanceId, row.sessionId, row.resource, row.handoffId, row.generation])).digest("hex");

/** Durable delivery intent, NOT a second lock authority. Persist BEFORE acknowledging ownership. */
export function createOdooWakeJournal(directory: string): OdooWakeJournal {
  const read = (file: string): OdooWakeIntent => {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024) throw new Error("Odoo接力日志结构异常，未忽略未确认的交接");
    const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!valid(value) || path.basename(file) !== `${identity(value)}.json`) throw new Error("Odoo接力日志无法核验，保留现场并禁止盲目重放");
    return value;
  };
  return {
    put(intent) {
      if (!valid(intent)) throw new Error("无效的Odoo接力意图，未确认接收所有权");
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const file = path.join(directory, `${identity(intent)}.json`);
      if (fs.existsSync(file)) {
        const existing = read(file);
        if (existing.token !== intent.token || existing.resumeTask !== intent.resumeTask) throw new Error("Odoo接力日志凭据冲突，未覆盖旧意图");
        return;
      }
      const temporary = path.join(directory, `.${randomUUID()}.tmp`);
      let descriptor: number | undefined;
      try {
        descriptor = fs.openSync(temporary, "wx", 0o600);
        fs.fchmodSync(descriptor, 0o600);
        fs.writeFileSync(descriptor, JSON.stringify(intent));
        fs.fsyncSync(descriptor);
        fs.closeSync(descriptor); descriptor = undefined;
        fs.renameSync(temporary, file);
        if (process.platform !== "win32") {
          const dir = fs.openSync(directory, "r");
          try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
        }
      } finally {
        if (descriptor !== undefined) fs.closeSync(descriptor);
        try { fs.unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
    },
    list(instanceId, sessionId) {
      let files: string[];
      try { files = fs.readdirSync(directory); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
      const entries = files.filter(name => name.endsWith(".json"));
      if (entries.length > 1000) throw new Error("Odoo接力日志超过安全处理上限，需核查而非静默丢弃");
      return entries.map(name => read(path.join(directory, name)))
        .filter(row => row.instanceId === instanceId && (!sessionId || row.sessionId === sessionId));
    },
    remove(intent) {
      const file = path.join(directory, `${identity(intent)}.json`);
      try {
        const current = read(file);
        if (current.token !== intent.token) throw new Error("Odoo接力日志凭据已变化，未删除");
        fs.unlinkSync(file);
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    },
  };
}

const KEY = Symbol.for("agent-web-plus/odoo-wake-journals/v1");
const globals = globalThis as unknown as Record<symbol, unknown>;
const journals = (globals[KEY] ??= new Map<string, OdooWakeJournal>()) as Map<string, OdooWakeJournal>;
export function getOdooWakeJournal(): OdooWakeJournal {
  const directory = path.join(process.env.PI_CODING_AGENT_DIR || process.env.PI_AGENT_DIR
    || path.join(os.homedir(), ".pi", "agent"), "state", "odoo-lan-wakes");
  let journal = journals.get(directory);
  if (!journal) { journal = createOdooWakeJournal(directory); journals.set(directory, journal); }
  return journal;
}
