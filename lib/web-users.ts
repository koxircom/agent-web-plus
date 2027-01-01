import {
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { compareSync as bcryptCompareSync } from "bcryptjs";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { normalizeSlashes } from "./allowed-roots";
import { isWindowsAbsolutePath } from "./paths";
import { hasParentDirectorySegment, isExistingPathWithinRoots, isPathWithinRoots } from "./path-security";
import {
  BUILTIN_PERMISSION_GROUP_PRESETS,
  type EffectiveUserPermissions,
  FEATURE_PERMISSION_LABELS,
  KNOWLEDGE_SCOPE_CATALOG,
  normalizeGroupPermissions,
  normalizeKnowledgeScopes,
  normalizePermissionOverrides,
  normalizeStringIdList,
  type PermissionGroupRecord,
  resolveEffectiveUserPermissions,
  type WebUserPermissionOverrides,
} from "./web-permissions";
import {
  createWebSessionToken,
  getSessionCookieCandidates,
  isValidBasicAuthorization,
  isValidWebPassword,
  isValidWebSessionToken,
  isWebPasswordEnabled,
  PI_WEB_SESSION_MAX_AGE,
  resolveSessionCookieName,
} from "./web-auth";

export type WebUserRole = "admin" | "member";

export interface OdooAccountBinding {
  uid: number;
  login: string;
  partnerName: string;
  email?: string;
  department?: string;
  jobTitle?: string;
  db?: string;
  openWebUiUserId?: string;
  source?: "open-webui" | "manual";
}

export interface WebUserRecord {
  id: string;
  username: string;
  displayName: string;
  role: WebUserRole;
  passwordHash: string;
  allowedRoots: string[];
  defaultCwd: string;
  department: string;
  externalAccount: string;
  odooBinding?: OdooAccountBinding | null;
  groupIds: string[];
  allowedModels: string[];
  allowedSkills: string[];
  knowledgeScopes: string[];
  permissions: WebUserPermissionOverrides;
  personalPromptRules: string;
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SanitizedWebUser {
  id: string;
  username: string;
  displayName: string;
  role: WebUserRole;
  allowedRoots: string[];
  defaultCwd: string;
  department: string;
  externalAccount: string;
  odooBinding?: OdooAccountBinding | null;
  groupIds: string[];
  allowedModels: string[];
  allowedSkills: string[];
  knowledgeScopes: string[];
  permissions: WebUserPermissionOverrides;
  personalPromptRules: string;
  effectivePermissions: EffectiveUserPermissions;
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
  isLegacyAdmin?: boolean;
}

export interface ResolvedWebUser extends SanitizedWebUser {}

interface WebUsersStoreData {
  version: 1 | 2;
  signingSecret: string;
  users: WebUserRecord[];
  groups: PermissionGroupRecord[];
  legacyAdminPersonalRules?: string;
  legacyAdminPasswordHash?: string;
}

const USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._@-]{1,63}$/;
const BCRYPT_HASH_RE = /^\$2[aby]\$\d{2}\$.{53}$/;
const MIN_PASSWORD_LENGTH = 6;
const MAX_PERSONAL_RULES_LENGTH = 4000;
const V2_TOKEN_RE = /^(v2\.([A-Za-z0-9_-]+)\.(\d+)\.([a-f0-9]{32}))\.([a-f0-9]{64})$/;

function resolveAgentDir(): string {
  const configured = process.env.PI_CODING_AGENT_DIR?.trim();
  return configured || path.join(homedir(), ".pi", "agent");
}

export function getWebUsersFilePath(): string {
  const configured = process.env.PI_WEB_USERS_FILE?.trim();
  return configured || path.join(resolveAgentDir(), "web-users.json");
}

function normalizeRootList(roots: unknown): string[] {
  if (!Array.isArray(roots)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of roots) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const normalized = normalizeSlashes(path.resolve(trimmed));
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function normalizeOptionalCwd(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  return normalizeSlashes(path.resolve(trimmed));
}

function normalizeShortText(value: unknown, maxLen = 80): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLen);
}

function normalizePersonalRules(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, MAX_PERSONAL_RULES_LENGTH);
}

export function normalizeOdooBinding(raw: unknown): OdooAccountBinding | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const uid = Number(obj.uid);
  const login = normalizeShortText(obj.login, 120);
  if (!Number.isInteger(uid) || uid <= 0 || !login) return null;
  const partnerName = normalizeShortText(obj.partnerName, 120) || login;
  const email = normalizeShortText(obj.email, 120);
  const department = normalizeShortText(obj.department, 80);
  const jobTitle = normalizeShortText(obj.jobTitle, 80);
  const db = normalizeShortText(obj.db, 80);
  const openWebUiUserId = normalizeShortText(obj.openWebUiUserId, 80);
  const source = obj.source === "open-webui" || obj.source === "manual" ? obj.source : undefined;
  return {
    uid,
    login,
    partnerName,
    ...(email ? { email } : {}),
    ...(department ? { department } : {}),
    ...(jobTitle ? { jobTitle } : {}),
    ...(db ? { db } : {}),
    ...(openWebUiUserId ? { openWebUiUserId } : {}),
    ...(source ? { source } : {}),
  };
}

function formatExternalAccountFromOdoo(binding: OdooAccountBinding | null, existingExternal: string): string {
  if (existingExternal) return existingExternal;
  return binding ? `${binding.login} (#${binding.uid})` : "";
}

function sanitizeUser(record: WebUserRecord, groups: readonly PermissionGroupRecord[] = []): SanitizedWebUser {
  const effectivePermissions = resolveEffectiveUserPermissions(record, groups);
  return {
    id: record.id,
    username: record.username,
    displayName: record.displayName,
    role: record.role,
    allowedRoots: [...record.allowedRoots],
    defaultCwd: record.defaultCwd,
    department: record.department,
    externalAccount: record.externalAccount,
    ...(record.odooBinding ? { odooBinding: { ...record.odooBinding } } : {}),
    groupIds: [...record.groupIds],
    allowedModels: [...record.allowedModels],
    allowedSkills: [...record.allowedSkills],
    knowledgeScopes: [...record.knowledgeScopes],
    permissions: { ...record.permissions },
    personalPromptRules: record.personalPromptRules,
    effectivePermissions,
    disabled: record.disabled,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function legacyAdminUser(personalRules = ""): ResolvedWebUser {
  const now = new Date(0).toISOString();
  const base = {
    id: "pi",
    username: "pi",
    displayName: "Pi Admin",
    role: "admin" as const,
    allowedRoots: [] as string[],
    defaultCwd: "",
    department: "",
    externalAccount: "",
    groupIds: [] as string[],
    allowedModels: [] as string[],
    allowedSkills: [] as string[],
    knowledgeScopes: KNOWLEDGE_SCOPE_CATALOG.map((s) => s.id),
    permissions: {},
    personalPromptRules: personalRules,
    disabled: false,
    createdAt: now,
    updatedAt: now,
    isLegacyAdmin: true,
  };
  return {
    ...base,
    effectivePermissions: resolveEffectiveUserPermissions(base, []),
  };
}

function normalizeGroupRecord(raw: unknown): PermissionGroupRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const g = raw as Record<string, unknown>;
  if (typeof g.id !== "string" || typeof g.name !== "string" || !g.name.trim()) return null;
  const now = new Date().toISOString();
  return {
    id: g.id.trim(),
    name: g.name.trim().slice(0, 64),
    description: normalizeShortText(g.description, 240),
    allowedRoots: normalizeRootList(g.allowedRoots),
    allowedModels: normalizeStringIdList(g.allowedModels),
    allowedSkills: normalizeStringIdList(g.allowedSkills),
    knowledgeScopes: normalizeKnowledgeScopes(g.knowledgeScopes, false),
    permissions: normalizeGroupPermissions(g.permissions),
    createdAt: typeof g.createdAt === "string" ? g.createdAt : now,
    updatedAt: typeof g.updatedAt === "string" ? g.updatedAt : now,
  };
}

declare global {
  var __piWebUsersStoreCache: Map<string, { sig: string; store: WebUsersStoreData }> | undefined;
}

function getWebUsersStoreCache(): Map<string, { sig: string; store: WebUsersStoreData }> {
  if (!globalThis.__piWebUsersStoreCache) {
    globalThis.__piWebUsersStoreCache = new Map();
  }
  return globalThis.__piWebUsersStoreCache;
}

export function clearWebUsersStoreCache(): void {
  globalThis.__piWebUsersStoreCache?.clear();
}

function cloneWebUserRecord(u: WebUserRecord): WebUserRecord {
  return {
    ...u,
    allowedRoots: [...u.allowedRoots],
    ...(u.odooBinding ? { odooBinding: { ...u.odooBinding } } : {}),
    groupIds: [...u.groupIds],
    allowedModels: [...u.allowedModels],
    allowedSkills: [...u.allowedSkills],
    knowledgeScopes: [...u.knowledgeScopes],
    permissions: { ...u.permissions },
  };
}

function clonePermissionGroupRecord(g: PermissionGroupRecord): PermissionGroupRecord {
  return {
    ...g,
    allowedRoots: [...g.allowedRoots],
    allowedModels: [...g.allowedModels],
    allowedSkills: [...g.allowedSkills],
    knowledgeScopes: [...g.knowledgeScopes],
    permissions: { ...g.permissions },
  };
}

function cloneStoreData(store: WebUsersStoreData): WebUsersStoreData {
  return {
    version: store.version,
    signingSecret: store.signingSecret,
    users: store.users.map(cloneWebUserRecord),
    groups: store.groups.map(clonePermissionGroupRecord),
    legacyAdminPersonalRules: store.legacyAdminPersonalRules,
    ...(store.legacyAdminPasswordHash ? { legacyAdminPasswordHash: store.legacyAdminPasswordHash } : {}),
  };
}

function readStoreRaw(): WebUsersStoreData | null {
  const filePath = path.resolve(getWebUsersFilePath());
  const cache = getWebUsersStoreCache();
  let sig = "";
  try {
    const st = statSync(filePath);
    sig = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch {
    cache.delete(filePath);
    return null;
  }
  const cached = cache.get(filePath);
  if (cached && cached.sig === sig) {
    return cloneStoreData(cached.store);
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<WebUsersStoreData>;
    const signingSecret = typeof parsed.signingSecret === "string" && parsed.signingSecret.length >= 32
      ? parsed.signingSecret
      : "";
    const groups = Array.isArray(parsed.groups)
      ? parsed.groups.map(normalizeGroupRecord).filter((g): g is PermissionGroupRecord => Boolean(g))
      : [];
    const users = Array.isArray(parsed.users)
      ? parsed.users.filter((u): u is WebUserRecord =>
          Boolean(u)
          && typeof u.id === "string"
          && typeof u.username === "string"
          && (u.role === "admin" || u.role === "member")
          && typeof u.passwordHash === "string",
        ).map((u) => ({
          id: u.id,
          username: u.username.trim().toLowerCase(),
          displayName: typeof u.displayName === "string" && u.displayName.trim() ? u.displayName.trim() : u.username,
          role: u.role,
          passwordHash: u.passwordHash,
          allowedRoots: normalizeRootList(u.allowedRoots),
          defaultCwd: normalizeOptionalCwd(u.defaultCwd),
          department: normalizeShortText((u as Partial<WebUserRecord>).department, 80),
          externalAccount: normalizeShortText((u as Partial<WebUserRecord>).externalAccount, 120),
          odooBinding: normalizeOdooBinding((u as Partial<WebUserRecord>).odooBinding),
          groupIds: normalizeStringIdList((u as Partial<WebUserRecord>).groupIds),
          allowedModels: normalizeStringIdList((u as Partial<WebUserRecord>).allowedModels),
          allowedSkills: normalizeStringIdList((u as Partial<WebUserRecord>).allowedSkills),
          knowledgeScopes: normalizeKnowledgeScopes((u as Partial<WebUserRecord>).knowledgeScopes, u.role === "admin"),
          permissions: normalizePermissionOverrides((u as Partial<WebUserRecord>).permissions),
          personalPromptRules: normalizePersonalRules((u as Partial<WebUserRecord>).personalPromptRules),
          disabled: Boolean(u.disabled),
          createdAt: typeof u.createdAt === "string" ? u.createdAt : new Date().toISOString(),
          updatedAt: typeof u.updatedAt === "string" ? u.updatedAt : new Date().toISOString(),
        }))
      : [];
    const store: WebUsersStoreData = {
      version: 2,
      signingSecret,
      users,
      groups,
      legacyAdminPersonalRules: normalizePersonalRules(parsed.legacyAdminPersonalRules),
      ...(isSupportedStoredPasswordHash(parsed.legacyAdminPasswordHash)
        ? { legacyAdminPasswordHash: parsed.legacyAdminPasswordHash }
        : {}),
    };
    cache.set(filePath, { sig, store: cloneStoreData(store) });
    return store;
  } catch {
    cache.delete(filePath);
    return null;
  }
}

function writeStore(data: WebUsersStoreData): void {
  const filePath = path.resolve(getWebUsersFilePath());
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const payload: WebUsersStoreData = {
    version: 2,
    signingSecret: data.signingSecret,
    users: data.users,
    groups: data.groups,
    ...(data.legacyAdminPersonalRules ? { legacyAdminPersonalRules: data.legacyAdminPersonalRules } : {}),
    ...(data.legacyAdminPasswordHash ? { legacyAdminPasswordHash: data.legacyAdminPasswordHash } : {}),
  };
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  renameSync(tmpPath, filePath);
  getWebUsersStoreCache().delete(filePath);
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // ignore chmod failures on filesystems without POSIX permissions
  }
}

function ensureStore(): WebUsersStoreData {
  const existing = readStoreRaw();
  if (existing && existing.signingSecret) return existing;
  const fresh: WebUsersStoreData = {
    version: 2,
    signingSecret: existing?.signingSecret || randomBytes(32).toString("hex"),
    users: existing?.users || [],
    groups: existing?.groups || [],
    legacyAdminPersonalRules: existing?.legacyAdminPersonalRules || "",
    ...(existing?.legacyAdminPasswordHash ? { legacyAdminPasswordHash: existing.legacyAdminPasswordHash } : {}),
  };
  writeStore(fresh);
  return fresh;
}

export function hashUserPassword(password: string, salt = randomBytes(16).toString("hex")): string {
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function isSupportedStoredPasswordHash(storedHash: unknown): storedHash is string {
  if (typeof storedHash !== "string" || !storedHash) return false;
  if (BCRYPT_HASH_RE.test(storedHash)) return true;
  const parts = storedHash.split("$");
  return parts.length === 3 && parts[0] === "scrypt" && Boolean(parts[1]) && Boolean(parts[2]);
}

export function verifyUserPasswordHash(password: string, storedHash: string): boolean {
  if (typeof password !== "string" || !password || typeof storedHash !== "string" || !storedHash) {
    return false;
  }
  if (BCRYPT_HASH_RE.test(storedHash)) {
    try {
      const normalized = storedHash.startsWith("$2y$") ? `$2b$${storedHash.slice(4)}` : storedHash;
      return bcryptCompareSync(password, normalized);
    } catch {
      return false;
    }
  }
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hexDigest] = parts;
  if (!salt || !hexDigest) return false;
  try {
    const expected = Buffer.from(hexDigest, "hex");
    const actual = scryptSync(password, salt, 64);
    if (expected.length !== actual.length) return false;
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function hasLegacyAdminPasswordOverride(): boolean {
  return Boolean(readStoreRaw()?.legacyAdminPasswordHash);
}

export function isMultiUserConfigured(): boolean {
  const store = readStoreRaw();
  return Boolean(store && store.users.some((u) => !u.disabled));
}

export function isAnyAuthEnabled(envPassword = process.env.PI_WEB_PASSWORD): boolean {
  return isWebPasswordEnabled(envPassword) || hasLegacyAdminPasswordOverride() || isMultiUserConfigured();
}

function deriveMultiUserSigningKey(envPassword: string | undefined, storeSecret: string): string {
  return createHmac("sha256", storeSecret || "pi-web-fallback-secret")
    .update(`pi-web-multiuser-v2:${envPassword || ""}`, "utf8")
    .digest("hex");
}

export function computePasswordVersion(passwordHash: string): string {
  return createHash("sha256").update(passwordHash, "utf8").digest("hex").slice(0, 16);
}

function signV2Payload(payload: string, key: string): string {
  return createHmac("sha256", key).update(`pi-web-session:${payload}`, "utf8").digest("hex");
}

export function verifyUserCredentials(
  usernameInput: string | undefined,
  password: string,
  envPassword = process.env.PI_WEB_PASSWORD,
): ResolvedWebUser | null {
  const username = (usernameInput ?? "").trim().toLowerCase();
  const store = readStoreRaw();
  if (!username || username === "pi") {
    if (store?.legacyAdminPasswordHash) {
      return verifyUserPasswordHash(password, store.legacyAdminPasswordHash)
        ? legacyAdminUser(store.legacyAdminPersonalRules ?? "")
        : null;
    }
    if (isValidWebPassword(password, envPassword)) {
      return legacyAdminUser(store?.legacyAdminPersonalRules ?? "");
    }
    return null;
  }
  if (!store) return null;
  const user = store.users.find((u) => u.username === username && !u.disabled);
  if (!user) return null;
  if (!verifyUserPasswordHash(password, user.passwordHash)) return null;
  return sanitizeUser(user, store.groups);
}

export function createWebSessionTokenForUser(
  user: ResolvedWebUser,
  envPassword = process.env.PI_WEB_PASSWORD,
  now = Date.now(),
  nonce = randomBytes(16).toString("hex"),
): string {
  const existingStore = readStoreRaw();
  if (user.isLegacyAdmin && !existingStore?.legacyAdminPasswordHash && isWebPasswordEnabled(envPassword)) {
    return createWebSessionToken(envPassword, now, nonce);
  }
  const store = ensureStore();
  const stored = user.isLegacyAdmin ? null : store.users.find((u) => u.id === user.id);
  const pv = user.isLegacyAdmin
    ? (store.legacyAdminPasswordHash ? computePasswordVersion(store.legacyAdminPasswordHash) : "")
    : (stored ? computePasswordVersion(stored.passwordHash) : "");
  const key = deriveMultiUserSigningKey(envPassword, store.signingSecret);
  const claims = Buffer.from(JSON.stringify({ id: user.id, u: user.username, r: user.role, pv }), "utf8").toString("base64url");
  const expiresAt = Math.floor(now / 1000) + PI_WEB_SESSION_MAX_AGE;
  const payload = `v2.${claims}.${expiresAt}.${nonce}`;
  return `${payload}.${signV2Payload(payload, key)}`;
}

export function verifyWebSessionTokenForUser(
  token: string | undefined,
  envPassword = process.env.PI_WEB_PASSWORD,
  now = Date.now(),
): ResolvedWebUser | null {
  if (!token) return null;
  const store = readStoreRaw();
  if (!store?.legacyAdminPasswordHash && isValidWebSessionToken(token, envPassword, now)) {
    return legacyAdminUser(store?.legacyAdminPersonalRules ?? "");
  }
  const match = V2_TOKEN_RE.exec(token);
  if (!match) return null;
  const [, payload, claimsB64, expStr, , sigHex] = match;
  const expiresAt = Number(expStr);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(now / 1000)) return null;

  if (!store || !store.signingSecret) return null;
  const key = deriveMultiUserSigningKey(envPassword, store.signingSecret);
  const expectedSig = signV2Payload(payload, key);
  try {
    if (!timingSafeEqual(Buffer.from(sigHex, "hex"), Buffer.from(expectedSig, "hex"))) {
      return null;
    }
  } catch {
    return null;
  }

  let claims: { id?: unknown; u?: unknown; r?: unknown; pv?: unknown };
  try {
    claims = JSON.parse(Buffer.from(claimsB64, "base64url").toString("utf8")) as {
      id?: unknown;
      u?: unknown;
      r?: unknown;
      pv?: unknown;
    };
  } catch {
    return null;
  }
  if (typeof claims.id !== "string" || typeof claims.u !== "string") return null;
  if (claims.id === "pi" && claims.u === "pi" && claims.r === "admin") {
    if (!store.legacyAdminPasswordHash) return null;
    if (typeof claims.pv !== "string" || claims.pv !== computePasswordVersion(store.legacyAdminPasswordHash)) {
      return null;
    }
    return legacyAdminUser(store.legacyAdminPersonalRules ?? "");
  }
  const user = store.users.find((u) => u.id === claims.id && u.username === claims.u && !u.disabled);
  if (!user || user.role !== claims.r) return null;
  if (typeof claims.pv !== "string" || claims.pv !== computePasswordVersion(user.passwordHash)) return null;
  return sanitizeUser(user, store.groups);
}

export function verifyAnyBasicAuthorization(
  authorization: string | null,
  envPassword = process.env.PI_WEB_PASSWORD,
): ResolvedWebUser | null {
  if (!authorization) return null;
  const store = readStoreRaw();
  if (!store?.legacyAdminPasswordHash && isValidBasicAuthorization(authorization, envPassword)) {
    return legacyAdminUser(store?.legacyAdminPersonalRules ?? "");
  }
  const match = /^Basic\s+(\S+)$/i.exec(authorization);
  if (!match) return null;
  let credentials: string;
  try {
    const decoded = Buffer.from(match[1], "base64");
    if (decoded.toString("base64") !== match[1]) return null;
    credentials = new TextDecoder("utf-8", { fatal: true }).decode(decoded);
  } catch {
    return null;
  }
  const separator = credentials.indexOf(":");
  if (separator === -1) return null;
  const username = credentials.slice(0, separator);
  const password = credentials.slice(separator + 1);
  if (!username) return null;
  if (username === "pi") {
    return store?.legacyAdminPasswordHash && verifyUserPasswordHash(password, store.legacyAdminPasswordHash)
      ? legacyAdminUser(store.legacyAdminPersonalRules ?? "")
      : null;
  }
  if (username.trim().toLowerCase() === "pi") return null;
  return verifyUserCredentials(username, password, envPassword);
}

function readCookieFromRequest(request: Request, cookieName: string): string | undefined {
  const nextReq = request as { cookies?: { get?: (name: string) => { value?: string } | undefined } };
  const fromNext = nextReq.cookies?.get?.(cookieName)?.value;
  if (fromNext) return fromNext;
  const raw = request.headers.get("cookie");
  if (!raw) return undefined;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === cookieName) {
      const v = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(v);
      } catch {
        return v;
      }
    }
  }
  return undefined;
}

export interface ResolvedSessionCookieUser {
  user: ResolvedWebUser;
  cookieName: string;
  token: string;
  primaryCookieName: string;
  fromLegacyFallback: boolean;
}

export function resolveSessionCookieUser(
  request: Request | null | undefined,
  envPassword = process.env.PI_WEB_PASSWORD,
  now = Date.now(),
): ResolvedSessionCookieUser | null {
  if (!request) return null;
  const primaryCookieName = resolveSessionCookieName(request);
  const candidates = getSessionCookieCandidates(request);
  for (const cookieName of candidates) {
    const token = readCookieFromRequest(request, cookieName);
    if (!token) continue;
    const user = verifyWebSessionTokenForUser(token, envPassword, now);
    if (user) {
      return {
        user,
        cookieName,
        token,
        primaryCookieName,
        fromLegacyFallback: cookieName !== primaryCookieName,
      };
    }
  }
  return null;
}

export function hasExpiredSessionCookie(
  request: Request | null | undefined,
  envPassword = process.env.PI_WEB_PASSWORD,
): boolean {
  if (!request) return false;
  for (const cookieName of getSessionCookieCandidates(request)) {
    const token = readCookieFromRequest(request, cookieName);
    if (token && verifyWebSessionTokenForUser(token, envPassword, 0)) {
      return true;
    }
  }
  return false;
}

export function resolveSessionUserFromCookieStore(
  cookieStore: { get(name: string): { value?: string } | undefined } | null | undefined,
  headerStore: { get(name: string): string | null } | null | undefined,
  envPassword = process.env.PI_WEB_PASSWORD,
): ResolvedWebUser | null {
  if (!cookieStore) return null;
  const candidates = getSessionCookieCandidates(
    headerStore ? { headers: headerStore } : null,
    { includeSecureVariant: true },
  );
  for (const cookieName of candidates) {
    const token = cookieStore.get(cookieName)?.value;
    if (!token) continue;
    const user = verifyWebSessionTokenForUser(token, envPassword);
    if (user) return user;
  }
  return null;
}

export function resolveRequestWebUser(
  request: Request | null | undefined,
  envPassword = process.env.PI_WEB_PASSWORD,
): ResolvedWebUser | null {
  if (!request) return null;
  const cookieMatch = resolveSessionCookieUser(request, envPassword);
  if (cookieMatch) return cookieMatch.user;
  return verifyAnyBasicAuthorization(request.headers.get("authorization"), envPassword);
}

export function resolveEffectiveUserPermissionsForUser(
  user: ResolvedWebUser,
): EffectiveUserPermissions {
  if (user.effectivePermissions) return user.effectivePermissions;
  const store = readStoreRaw();
  return resolveEffectiveUserPermissions(user, store?.groups ?? []);
}

export function getMemberWhitelistRoots(user: ResolvedWebUser): Set<string> {
  const roots = new Set<string>();
  for (const r of user.allowedRoots) {
    if (r) roots.add(normalizeSlashes(r));
  }
  if (user.defaultCwd) {
    roots.add(normalizeSlashes(user.defaultCwd));
  }
  const effective = resolveEffectiveUserPermissionsForUser(user);
  for (const r of effective.allowedRoots) {
    if (r) roots.add(normalizeSlashes(r));
  }
  return roots;
}

export function filterAllowedRootsForUser(
  roots: Set<string>,
  user: ResolvedWebUser | null | undefined,
): Set<string> {
  if (!user || user.role === "admin") return roots;
  const whitelist = getMemberWhitelistRoots(user);
  if (whitelist.size === 0) return new Set<string>();
  const filtered = new Set<string>();
  for (const root of roots) {
    if (isPathWithinRoots(root, whitelist)) {
      filtered.add(root);
    }
  }
  for (const allowed of whitelist) {
    if (existsSync(allowed)) {
      filtered.add(allowed);
    }
  }
  return filtered;
}

export function isCwdAllowedForUser(
  targetCwd: string,
  user: ResolvedWebUser | null | undefined,
): boolean {
  if (!user || user.role === "admin") return true;
  if (!targetCwd || hasParentDirectorySegment(targetCwd)) return false;
  const whitelist = getMemberWhitelistRoots(user);
  if (whitelist.size === 0) return false;
  const resolved = isWindowsAbsolutePath(targetCwd) ? path.win32.resolve(targetCwd) : path.resolve(targetCwd);
  if (!isPathWithinRoots(resolved, whitelist)) return false;
  if (!isWindowsAbsolutePath(targetCwd) && existsSync(resolved)) {
    return isExistingPathWithinRoots(resolved, whitelist);
  }
  return true;
}

export function listSanitizedWebUsers(): SanitizedWebUser[] {
  const store = readStoreRaw();
  if (!store) return [];
  return store.users.map((u) => sanitizeUser(u, store.groups));
}

export function listPermissionGroups(): PermissionGroupRecord[] {
  const store = readStoreRaw();
  if (!store) return [];
  return store.groups.map((g) => ({
    ...g,
    allowedRoots: [...g.allowedRoots],
    allowedModels: [...g.allowedModels],
    allowedSkills: [...g.allowedSkills],
    knowledgeScopes: [...g.knowledgeScopes],
    permissions: { ...g.permissions },
  }));
}

export function createPermissionGroup(input: {
  name: unknown;
  description?: unknown;
  allowedRoots?: unknown;
  allowedModels?: unknown;
  allowedSkills?: unknown;
  knowledgeScopes?: unknown;
  permissions?: unknown;
}): PermissionGroupRecord {
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 64) : "";
  if (!name) throw new Error("权限组名称不能为空");
  const store = ensureStore();
  if (store.groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) {
    throw new Error(`权限组「${name}」已存在`);
  }
  const now = new Date().toISOString();
  const record: PermissionGroupRecord = {
    id: `grp_${randomBytes(6).toString("hex")}`,
    name,
    description: normalizeShortText(input.description, 240),
    allowedRoots: normalizeRootList(input.allowedRoots),
    allowedModels: normalizeStringIdList(input.allowedModels),
    allowedSkills: normalizeStringIdList(input.allowedSkills),
    knowledgeScopes: normalizeKnowledgeScopes(input.knowledgeScopes, false),
    permissions: normalizeGroupPermissions(input.permissions),
    createdAt: now,
    updatedAt: now,
  };
  store.groups.push(record);
  writeStore(store);
  return record;
}

export function updatePermissionGroup(
  id: string,
  patch: {
    name?: unknown;
    description?: unknown;
    allowedRoots?: unknown;
    allowedModels?: unknown;
    allowedSkills?: unknown;
    knowledgeScopes?: unknown;
    permissions?: unknown;
  },
): PermissionGroupRecord {
  const store = ensureStore();
  const target = store.groups.find((g) => g.id === id);
  if (!target) throw new Error("未找到目标权限组");
  if (typeof patch.name === "string" && patch.name.trim()) {
    const nextName = patch.name.trim().slice(0, 64);
    if (store.groups.some((g) => g.id !== id && g.name.toLowerCase() === nextName.toLowerCase())) {
      throw new Error(`权限组「${nextName}」已存在`);
    }
    target.name = nextName;
  }
  if (patch.description !== undefined) target.description = normalizeShortText(patch.description, 240);
  if (patch.allowedRoots !== undefined) target.allowedRoots = normalizeRootList(patch.allowedRoots);
  if (patch.allowedModels !== undefined) target.allowedModels = normalizeStringIdList(patch.allowedModels);
  if (patch.allowedSkills !== undefined) target.allowedSkills = normalizeStringIdList(patch.allowedSkills);
  if (patch.knowledgeScopes !== undefined) target.knowledgeScopes = normalizeKnowledgeScopes(patch.knowledgeScopes, false);
  if (patch.permissions !== undefined) target.permissions = normalizeGroupPermissions(patch.permissions, target.permissions);
  target.updatedAt = new Date().toISOString();
  writeStore(store);
  return target;
}

export function deletePermissionGroup(id: string): void {
  const store = ensureStore();
  const idx = store.groups.findIndex((g) => g.id === id);
  if (idx === -1) throw new Error("未找到目标权限组");
  const [deletedGroup] = store.groups.splice(idx, 1);
  for (const user of store.users) {
    if (user.groupIds.includes(id)) {
      user.groupIds = user.groupIds.filter((gid) => gid !== id);
      // If deleting this group leaves a member with zero groups, carry forward
      // any explicit `false` restrictions from the deleted group so removing a
      // restrictive group never silently escalates the member to full defaults.
      if (user.role === "member" && user.groupIds.length === 0 && deletedGroup?.permissions) {
        const nextOverrides: WebUserPermissionOverrides = { ...(user.permissions ?? {}) };
        for (const { key } of FEATURE_PERMISSION_LABELS) {
          if (deletedGroup.permissions[key] === false && typeof nextOverrides[key] !== "boolean") {
            nextOverrides[key] = false;
          }
        }
        user.permissions = nextOverrides;
      }
    }
  }
  writeStore(store);
}

export function applyPresetPermissionGroups(): PermissionGroupRecord[] {
  const store = ensureStore();
  const now = new Date().toISOString();
  for (const preset of BUILTIN_PERMISSION_GROUP_PRESETS) {
    if (store.groups.some((g) => g.name.toLowerCase() === preset.name.toLowerCase())) continue;
    store.groups.push({
      id: `grp_preset_${preset.key}`,
      name: preset.name,
      description: preset.description,
      allowedRoots: [],
      allowedModels: [...preset.allowedModels],
      allowedSkills: [...preset.allowedSkills],
      knowledgeScopes: [...preset.knowledgeScopes],
      permissions: { ...preset.permissions },
      createdAt: now,
      updatedAt: now,
    });
  }
  writeStore(store);
  return listPermissionGroups();
}

function validateUsername(raw: unknown): string {
  const username = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (
    !USERNAME_RE.test(username)
    || username.endsWith(".")
    || username.endsWith("@")
    || username.includes("..")
    || username.includes("@@")
  ) {
    throw new Error("用户名需为 2-64 位字母、数字、点、下划线、短横线或合法邮箱格式");
  }
  if (username.includes("@")) {
    const parts = username.split("@");
    if (parts.length !== 2) {
      throw new Error("邮箱登录名格式不正确");
    }
    const [localPart, domainPart] = parts;
    if (
      !localPart
      || !domainPart
      || localPart.endsWith(".")
      || domainPart.startsWith(".")
      || domainPart.startsWith("-")
      || domainPart.endsWith("-")
      || !domainPart.includes(".")
    ) {
      throw new Error("邮箱登录名格式不正确");
    }
  }
  if (username === "pi") {
    throw new Error("用户名 pi 为系统保留主管理员账号");
  }
  return username;
}

function validatePassword(raw: unknown): string {
  if (typeof raw !== "string" || raw.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`密码至少需要 ${MIN_PASSWORD_LENGTH} 位字符`);
  }
  return raw;
}

function hasOtherEnabledAdmin(users: WebUserRecord[], excludeId: string, envPassword = process.env.PI_WEB_PASSWORD): boolean {
  if (isWebPasswordEnabled(envPassword) || hasLegacyAdminPasswordOverride()) return true;
  return users.some((u) => u.id !== excludeId && !u.disabled && u.role === "admin");
}

function filterValidGroupIds(raw: unknown, groups: readonly PermissionGroupRecord[]): string[] {
  const validIds = new Set(groups.map((g) => g.id));
  return normalizeStringIdList(raw).filter((id) => validIds.has(id));
}

export function createWebUser(input: {
  username: unknown;
  displayName?: unknown;
  password: unknown;
  role?: unknown;
  allowedRoots?: unknown;
  defaultCwd?: unknown;
  department?: unknown;
  externalAccount?: unknown;
  odooBinding?: unknown;
  groupIds?: unknown;
  allowedModels?: unknown;
  allowedSkills?: unknown;
  knowledgeScopes?: unknown;
  permissions?: unknown;
  personalPromptRules?: unknown;
}): SanitizedWebUser {
  const username = validateUsername(input.username);
  const password = validatePassword(input.password);
  const role: WebUserRole = input.role === "admin" ? "admin" : "member";
  const allowedRoots = normalizeRootList(input.allowedRoots);
  const defaultCwd = normalizeOptionalCwd(input.defaultCwd);
  const store = ensureStore();
  const groupIds = filterValidGroupIds(input.groupIds, store.groups);
  const effectiveRootsFromGroups = store.groups
    .filter((g) => groupIds.includes(g.id))
    .flatMap((g) => g.allowedRoots);
  const unionRoots = new Set([...allowedRoots, ...effectiveRootsFromGroups]);
  if (role === "member" && defaultCwd && unionRoots.size > 0 && !isPathWithinRoots(defaultCwd, unionRoots)) {
    throw new Error("默认工作区目录必须位于该成员允许的目录白名单内");
  }
  if (store.users.some((u) => u.username === username)) {
    throw new Error(`用户名 ${username} 已存在`);
  }
  const now = new Date().toISOString();
  const odooBinding = normalizeOdooBinding(input.odooBinding);
  const externalAccount = formatExternalAccountFromOdoo(odooBinding, normalizeShortText(input.externalAccount, 120));
  const record: WebUserRecord = {
    id: `u_${randomBytes(8).toString("hex")}`,
    username,
    displayName: typeof input.displayName === "string" && input.displayName.trim() ? input.displayName.trim() : username,
    role,
    passwordHash: hashUserPassword(password),
    allowedRoots,
    defaultCwd,
    department: normalizeShortText(input.department, 80) || odooBinding?.department || "",
    externalAccount,
    ...(odooBinding ? { odooBinding } : {}),
    groupIds,
    allowedModels: normalizeStringIdList(input.allowedModels),
    allowedSkills: normalizeStringIdList(input.allowedSkills),
    knowledgeScopes: normalizeKnowledgeScopes(input.knowledgeScopes, role === "admin"),
    permissions: normalizePermissionOverrides(input.permissions),
    personalPromptRules: normalizePersonalRules(input.personalPromptRules),
    disabled: false,
    createdAt: now,
    updatedAt: now,
  };
  store.users.push(record);
  writeStore(store);
  return sanitizeUser(record, store.groups);
}

export function upsertImportedWebUser(input: {
  username: unknown;
  displayName?: unknown;
  password?: unknown;
  passwordHash?: unknown;
  role?: unknown;
  allowedRoots?: unknown;
  defaultCwd?: unknown;
  disabled?: unknown;
  department?: unknown;
  externalAccount?: unknown;
  odooBinding?: unknown;
  groupIds?: unknown;
  allowedModels?: unknown;
  allowedSkills?: unknown;
  knowledgeScopes?: unknown;
  permissions?: unknown;
  personalPromptRules?: unknown;
}): SanitizedWebUser {
  const username = validateUsername(input.username);
  const store = ensureStore();
  const existing = store.users.find((u) => u.username === username);
  const role: WebUserRole = input.role === "admin" || input.role === "member"
    ? input.role
    : (existing?.role ?? "member");

  let nextHash = existing?.passwordHash ?? "";
  if (input.passwordHash !== undefined) {
    if (!isSupportedStoredPasswordHash(input.passwordHash)) {
      throw new Error(`导入账号 ${username} 的 passwordHash 格式不支持`);
    }
    nextHash = input.passwordHash;
  } else if (typeof input.password === "string" && input.password.length > 0) {
    nextHash = hashUserPassword(validatePassword(input.password));
  }
  if (!nextHash) {
    throw new Error(`导入账号 ${username} 缺少有效的 passwordHash 或 password`);
  }

  const allowedRoots = input.allowedRoots !== undefined
    ? normalizeRootList(input.allowedRoots)
    : (existing?.allowedRoots ?? []);
  const defaultCwd = input.defaultCwd !== undefined
    ? normalizeOptionalCwd(input.defaultCwd)
    : (existing?.defaultCwd ?? "");
  const groupIds = input.groupIds !== undefined
    ? filterValidGroupIds(input.groupIds, store.groups)
    : (existing?.groupIds ?? []);
  const effectiveRootsFromGroups = store.groups
    .filter((g) => groupIds.includes(g.id))
    .flatMap((g) => g.allowedRoots);
  const unionRoots = new Set([...allowedRoots, ...effectiveRootsFromGroups]);
  if (role === "member" && defaultCwd && unionRoots.size > 0 && !isPathWithinRoots(defaultCwd, unionRoots)) {
    throw new Error("默认工作区目录必须位于该成员允许的目录白名单内");
  }

  const odooBinding = input.odooBinding !== undefined
    ? normalizeOdooBinding(input.odooBinding)
    : (existing?.odooBinding ?? null);
  const rawExternal = input.externalAccount !== undefined
    ? normalizeShortText(input.externalAccount, 120)
    : (existing?.externalAccount ?? "");
  const externalAccount = formatExternalAccountFromOdoo(odooBinding, rawExternal);
  const now = new Date().toISOString();

  if (existing) {
    existing.displayName = typeof input.displayName === "string" && input.displayName.trim()
      ? input.displayName.trim()
      : existing.displayName;
    existing.role = role;
    existing.passwordHash = nextHash;
    existing.allowedRoots = allowedRoots;
    existing.defaultCwd = defaultCwd;
    existing.department = input.department !== undefined
      ? (normalizeShortText(input.department, 80) || odooBinding?.department || "")
      : existing.department;
    existing.externalAccount = externalAccount;
    existing.odooBinding = odooBinding;
    existing.groupIds = groupIds;
    if (input.allowedModels !== undefined) existing.allowedModels = normalizeStringIdList(input.allowedModels);
    if (input.allowedSkills !== undefined) existing.allowedSkills = normalizeStringIdList(input.allowedSkills);
    if (input.knowledgeScopes !== undefined) {
      existing.knowledgeScopes = normalizeKnowledgeScopes(input.knowledgeScopes, role === "admin");
    }
    if (input.permissions !== undefined) existing.permissions = normalizePermissionOverrides(input.permissions);
    if (input.personalPromptRules !== undefined) {
      existing.personalPromptRules = normalizePersonalRules(input.personalPromptRules);
    }
    if (typeof input.disabled === "boolean") existing.disabled = input.disabled;
    existing.updatedAt = now;
    writeStore(store);
    return sanitizeUser(existing, store.groups);
  }

  const record: WebUserRecord = {
    id: `u_${randomBytes(8).toString("hex")}`,
    username,
    displayName: typeof input.displayName === "string" && input.displayName.trim() ? input.displayName.trim() : username,
    role,
    passwordHash: nextHash,
    allowedRoots,
    defaultCwd,
    department: normalizeShortText(input.department, 80) || odooBinding?.department || "",
    externalAccount,
    ...(odooBinding ? { odooBinding } : {}),
    groupIds,
    allowedModels: normalizeStringIdList(input.allowedModels),
    allowedSkills: normalizeStringIdList(input.allowedSkills),
    knowledgeScopes: normalizeKnowledgeScopes(input.knowledgeScopes, role === "admin"),
    permissions: normalizePermissionOverrides(input.permissions),
    personalPromptRules: normalizePersonalRules(input.personalPromptRules),
    disabled: Boolean(input.disabled),
    createdAt: now,
    updatedAt: now,
  };
  store.users.push(record);
  writeStore(store);
  return sanitizeUser(record, store.groups);
}

export function updateWebUser(
  id: string,
  patch: {
    displayName?: unknown;
    password?: unknown;
    role?: unknown;
    allowedRoots?: unknown;
    defaultCwd?: unknown;
    disabled?: unknown;
    department?: unknown;
    externalAccount?: unknown;
    odooBinding?: unknown;
    groupIds?: unknown;
    allowedModels?: unknown;
    allowedSkills?: unknown;
    knowledgeScopes?: unknown;
    permissions?: unknown;
    personalPromptRules?: unknown;
  },
  envPassword = process.env.PI_WEB_PASSWORD,
): SanitizedWebUser {
  const store = ensureStore();
  const target = store.users.find((u) => u.id === id);
  if (!target) {
    throw new Error("未找到目标用户");
  }
  const nextRole: WebUserRole = patch.role === "admin" || patch.role === "member" ? patch.role : target.role;
  const nextDisabled = typeof patch.disabled === "boolean" ? patch.disabled : target.disabled;
  if ((nextRole !== "admin" || nextDisabled) && target.role === "admin" && !hasOtherEnabledAdmin(store.users, id, envPassword)) {
    throw new Error("系统至少需保留一个启用中的管理员账号或配置 AGENT_WEB_PASSWORD");
  }
  const nextAllowedRoots = patch.allowedRoots !== undefined ? normalizeRootList(patch.allowedRoots) : target.allowedRoots;
  const nextDefaultCwd = patch.defaultCwd !== undefined ? normalizeOptionalCwd(patch.defaultCwd) : target.defaultCwd;
  const nextGroupIds = patch.groupIds !== undefined ? filterValidGroupIds(patch.groupIds, store.groups) : target.groupIds;
  const effectiveRootsFromGroups = store.groups
    .filter((g) => nextGroupIds.includes(g.id))
    .flatMap((g) => g.allowedRoots);
  const unionRoots = new Set([...nextAllowedRoots, ...effectiveRootsFromGroups]);
  if (nextRole === "member" && nextDefaultCwd && unionRoots.size > 0 && !isPathWithinRoots(nextDefaultCwd, unionRoots)) {
    throw new Error("默认工作区目录必须位于该成员允许的目录白名单内");
  }
  if (typeof patch.password === "string" && patch.password.length > 0) {
    validatePassword(patch.password);
    target.passwordHash = hashUserPassword(patch.password);
  }
  if (typeof patch.displayName === "string" && patch.displayName.trim()) {
    target.displayName = patch.displayName.trim();
  }
  if (patch.department !== undefined) target.department = normalizeShortText(patch.department, 80);
  if (patch.odooBinding !== undefined) target.odooBinding = normalizeOdooBinding(patch.odooBinding);
  if (patch.externalAccount !== undefined) {
    target.externalAccount = formatExternalAccountFromOdoo(
      target.odooBinding ?? null,
      normalizeShortText(patch.externalAccount, 120),
    );
  } else if (patch.odooBinding !== undefined && target.odooBinding && !target.externalAccount) {
    target.externalAccount = formatExternalAccountFromOdoo(target.odooBinding, "");
  }
  if (patch.allowedModels !== undefined) target.allowedModels = normalizeStringIdList(patch.allowedModels);
  if (patch.allowedSkills !== undefined) target.allowedSkills = normalizeStringIdList(patch.allowedSkills);
  if (patch.knowledgeScopes !== undefined) target.knowledgeScopes = normalizeKnowledgeScopes(patch.knowledgeScopes, nextRole === "admin");
  if (patch.permissions !== undefined) target.permissions = normalizePermissionOverrides(patch.permissions);
  if (patch.personalPromptRules !== undefined) target.personalPromptRules = normalizePersonalRules(patch.personalPromptRules);
  target.role = nextRole;
  target.disabled = nextDisabled;
  target.allowedRoots = nextAllowedRoots;
  target.defaultCwd = nextDefaultCwd;
  target.groupIds = nextGroupIds;
  target.updatedAt = new Date().toISOString();
  writeStore(store);
  return sanitizeUser(target, store.groups);
}

export function changeOwnWebUserPassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
): SanitizedWebUser {
  const store = ensureStore();
  const target = store.users.find((u) => u.id === userId && !u.disabled);
  if (!target) {
    throw new Error("当前账号不存在或已被禁用");
  }
  if (!verifyUserPasswordHash(currentPassword, target.passwordHash)) {
    throw new Error("当前密码不正确");
  }
  validatePassword(newPassword);
  if (currentPassword === newPassword) {
    throw new Error("新密码不能与当前密码相同");
  }
  target.passwordHash = hashUserPassword(newPassword);
  target.updatedAt = new Date().toISOString();
  writeStore(store);
  return sanitizeUser(target, store.groups);
}

/** Persist a password change for the legacy `pi` main admin account (`PI_WEB_PASSWORD`). */
export function changeLegacyAdminPassword(
  currentPassword: string,
  newPassword: string,
  envPassword = process.env.PI_WEB_PASSWORD,
): ResolvedWebUser {
  const store = ensureStore();
  const currentValid = store.legacyAdminPasswordHash
    ? verifyUserPasswordHash(currentPassword, store.legacyAdminPasswordHash)
    : isValidWebPassword(currentPassword, envPassword);
  if (!currentValid) {
    throw new Error("当前密码不正确");
  }
  validatePassword(newPassword);
  if (currentPassword === newPassword) {
    throw new Error("新密码不能与当前密码相同");
  }
  store.legacyAdminPasswordHash = hashUserPassword(newPassword);
  writeStore(store);
  return legacyAdminUser(store.legacyAdminPersonalRules ?? "");
}

export function updateOwnPersonalRules(
  user: ResolvedWebUser,
  personalPromptRules: unknown,
): SanitizedWebUser {
  const effective = resolveEffectiveUserPermissionsForUser(user);
  if (user.role === "member" && !effective.permissions.allowPersonalMemory) {
    throw new Error("当前账号未开通个人规则与偏好编辑权限");
  }
  const clean = normalizePersonalRules(personalPromptRules);
  const store = ensureStore();
  if (user.isLegacyAdmin) {
    store.legacyAdminPersonalRules = clean;
    writeStore(store);
    return legacyAdminUser(clean);
  }
  const target = store.users.find((u) => u.id === user.id && !u.disabled);
  if (!target) {
    throw new Error("当前账号不存在或已被禁用");
  }
  target.personalPromptRules = clean;
  target.updatedAt = new Date().toISOString();
  writeStore(store);
  return sanitizeUser(target, store.groups);
}

export function deleteWebUser(id: string, envPassword = process.env.PI_WEB_PASSWORD): void {
  const store = ensureStore();
  const idx = store.users.findIndex((u) => u.id === id);
  if (idx === -1) {
    throw new Error("未找到目标用户");
  }
  const target = store.users[idx];
  if (target.role === "admin" && !target.disabled && !hasOtherEnabledAdmin(store.users, id, envPassword)) {
    throw new Error("无法删除最后一个启用中的管理员账号");
  }
  store.users.splice(idx, 1);
  writeStore(store);
}
