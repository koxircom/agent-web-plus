import { closeSync, constants, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { configuredWorkgroupHandoffStoreOptions, createWorkgroupHandoffStore, getWorkgroupHandoffStorePath } from "./workgroup-handoff-store";

const visible = new Set(["parking", "parked", "delivering", "needs_review"]);
function openStore(agentDir: string) {
  const options = configuredWorkgroupHandoffStoreOptions(agentDir);
  const storePath = getWorkgroupHandoffStorePath(agentDir, options.privateRoot);
  return existsSync(storePath) ? createWorkgroupHandoffStore(options) : null;
}
/** Read-only recovery list; avoids reading potentially large image backups. */
export function listWorkgroupHandoffReviews(agentDir: string, sourceSessionId: string) {
  const store = openStore(agentDir);
  if (!store) return [];
  return store.listHandoffs().filter(row => row.sourceSessionId === sourceSessionId && visible.has(row.state)).slice(-20).map(row => ({
    operationId: row.operationId, targetSessionId: row.targetSessionId, state: row.state,
  }));
}
/** Only the original owning session can inspect a retained task. Never replays. */
export function readWorkgroupHandoffReview(agentDir: string, sourceSessionId: string, operationId: string) {
  const store = openStore(agentDir);
  const row = store?.getHandoff(operationId);
  if (!row || row.sourceSessionId !== sourceSessionId || !visible.has(row.state)) return null;
  const payload = store!.readPayload(operationId);
  return { message: payload.text, imageCount: payload.images.length };
}

/** The session marker identifies a possible worker for manual inspection only.
 * Session files are not trusted proof of execution and are never used to replay. */
export async function readWorkgroupHandoffTarget(agentDir: string, sourceSessionId: string, operationId: string,
  resolve: (id: string) => Promise<string | null> = async id => (await import("./session-reader")).resolveSessionPath(id)) {
  const row = openStore(agentDir)?.getHandoff(operationId);
  if (!row || row.sourceSessionId !== sourceSessionId || !visible.has(row.state)) return null;
  const file = await resolve(row.targetSessionId);
  if (!file) return null;
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    if (!fstatSync(fd).isFile()) return null;
    // The marker is written at session creation, before any handed-off message.
    // Read a bounded prefix so a large or malformed session cannot block review.
    const bytes = Buffer.alloc(256 * 1024);
    const count = readSync(fd, bytes, 0, bytes.length, 0);
    const lines = bytes.subarray(0, count).toString("utf8").split("\n");
    if (lines.length < 2) return null;
    const header = JSON.parse(lines[0]);
    if (header?.type !== "session" || header.id !== row.targetSessionId) return null;
    for (const line of lines.slice(1, -1)) {
      let entry: { type?: unknown; customType?: unknown; data?: { version?: unknown; masterSessionId?: unknown; targetSessionId?: unknown } };
      try { entry = JSON.parse(line); } catch { return null; }
      if (entry.type === "custom" && entry.customType === "pi-web-workgroup-handoff"
        && entry.data?.version === 1 && entry.data.masterSessionId === sourceSessionId
        && entry.data.targetSessionId === row.targetSessionId) return row.targetSessionId;
    }
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
  return null;
}

/** Download one original image only after checking the same source owner. */
export function readWorkgroupHandoffImage(agentDir: string, sourceSessionId: string, operationId: string, index: number) {
  if (!Number.isSafeInteger(index) || index < 0) return null;
  const store = openStore(agentDir);
  const row = store?.getHandoff(operationId);
  if (!row || row.sourceSessionId !== sourceSessionId || !visible.has(row.state)) return null;
  const image = store!.readPayload(operationId).images[index];
  return image ? { bytes: Buffer.from(image.data, "base64"), mimeType: image.mimeType } : null;
}
