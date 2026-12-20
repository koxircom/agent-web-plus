import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { isCwdAllowedForUser, type ResolvedWebUser } from "./web-users";

interface OwnersStore {
  version: 1;
  owners: Record<string, string>;
}

function resolveAgentDir(): string {
  const configured = process.env.PI_CODING_AGENT_DIR?.trim();
  return configured || path.join(homedir(), ".pi", "agent");
}

export function getWebSessionOwnersFilePath(): string {
  const configured = process.env.PI_WEB_SESSION_OWNERS_FILE?.trim();
  return configured || path.join(resolveAgentDir(), "web-session-owners.json");
}

export function getWebTerminalOwnersFilePath(): string {
  const configured = process.env.PI_WEB_TERMINAL_OWNERS_FILE?.trim();
  return configured || path.join(resolveAgentDir(), "web-terminal-owners.json");
}

declare global {
  var __piWebOwnersCache: Map<string, { sig: string; owners: Record<string, string> }> | undefined;
}

function getWebOwnersCache(): Map<string, { sig: string; owners: Record<string, string> }> {
  if (!globalThis.__piWebOwnersCache) {
    globalThis.__piWebOwnersCache = new Map();
  }
  return globalThis.__piWebOwnersCache;
}

export function clearWebOwnersCache(): void {
  globalThis.__piWebOwnersCache?.clear();
}

function readOwnersFile(filePath: string): Record<string, string> {
  const absPath = path.resolve(filePath);
  const cache = getWebOwnersCache();
  let sig = "";
  try {
    const st = statSync(absPath);
    sig = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch {
    cache.delete(absPath);
    return {};
  }
  const cached = cache.get(absPath);
  if (cached && cached.sig === sig) {
    return { ...cached.owners };
  }
  try {
    const parsed = JSON.parse(readFileSync(absPath, "utf8")) as Partial<OwnersStore>;
    if (!parsed || typeof parsed.owners !== "object" || parsed.owners === null || Array.isArray(parsed.owners)) {
      return {};
    }
    const clean: Record<string, string> = {};
    for (const [id, owner] of Object.entries(parsed.owners)) {
      if (id && typeof owner === "string" && owner.trim()) {
        clean[id] = owner.trim().toLowerCase();
      }
    }
    cache.set(absPath, { sig, owners: clean });
    return { ...clean };
  } catch {
    cache.delete(absPath);
    return {};
  }
}

function writeOwnersFile(filePath: string, owners: Record<string, string>): void {
  const absPath = path.resolve(filePath);
  mkdirSync(path.dirname(absPath), { recursive: true });
  const tmpPath = `${absPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmpPath, JSON.stringify({ version: 1, owners }, null, 2) + "\n", "utf8");
  renameSync(tmpPath, absPath);
  getWebOwnersCache().delete(absPath);
}

function recordOwnerInFile(filePath: string, id: string, username: string): void {
  const cleanId = id.trim();
  const cleanUser = username.trim().toLowerCase();
  if (!cleanId || !cleanUser) return;
  const owners = readOwnersFile(filePath);
  if (owners[cleanId] === cleanUser) return;
  owners[cleanId] = cleanUser;
  writeOwnersFile(filePath, owners);
}

function getOwnerFromFile(filePath: string, id: string): string | null {
  if (!id) return null;
  return readOwnersFile(filePath)[id] ?? null;
}

function deleteOwnerFromFile(filePath: string, id: string): void {
  if (!id) return;
  const owners = readOwnersFile(filePath);
  if (!(id in owners)) return;
  delete owners[id];
  writeOwnersFile(filePath, owners);
}

export function recordSessionOwner(sessionId: string, username: string): void {
  recordOwnerInFile(getWebSessionOwnersFilePath(), sessionId, username);
}

export function getSessionOwner(sessionId: string): string | null {
  return getOwnerFromFile(getWebSessionOwnersFilePath(), sessionId);
}

export function isSessionVisibleToUser(
  session: { id: string; cwd?: string },
  user: ResolvedWebUser | null | undefined,
  ownersMap?: Record<string, string>,
): boolean {
  if (!user || user.role === "admin") return true;
  const map = ownersMap ?? readOwnersFile(getWebSessionOwnersFilePath());
  const owner = map[session.id];
  if (owner) {
    return owner === user.username;
  }
  return Boolean(session.cwd && isCwdAllowedForUser(session.cwd, user));
}

export function filterSessionsForUser<T extends { id: string; cwd?: string }>(
  sessions: T[],
  user: ResolvedWebUser | null | undefined,
): T[] {
  if (!user || user.role === "admin") return sessions;
  const map = readOwnersFile(getWebSessionOwnersFilePath());
  return sessions.filter((session) => isSessionVisibleToUser(session, user, map));
}

export function recordTerminalOwner(terminalId: string, username: string): void {
  recordOwnerInFile(getWebTerminalOwnersFilePath(), terminalId, username);
}

export function getTerminalOwner(terminalId: string): string | null {
  return getOwnerFromFile(getWebTerminalOwnersFilePath(), terminalId);
}

export function deleteTerminalOwner(terminalId: string): void {
  deleteOwnerFromFile(getWebTerminalOwnersFilePath(), terminalId);
}

export function isTerminalVisibleToUser(
  terminalId: string,
  user: ResolvedWebUser | null | undefined,
  knownCwd?: string,
): boolean {
  if (!user || user.role === "admin") return true;
  const owner = getTerminalOwner(terminalId);
  if (owner) {
    return owner === user.username;
  }
  return Boolean(knownCwd && isCwdAllowedForUser(knownCwd, user));
}
