import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface PhoneScreenBridgeConfig {
  baseUrl: string;
  token: string;
  source: "env" | "mcp-json";
}

export interface NormalizedPhoneAction {
  upstreamPath: string;
  body: Record<string, unknown>;
}

const ALLOWED_KEYS = new Set([
  "back",
  "home",
  "recents",
  "enter",
  "del",
  "volume_up",
  "volume_down",
  "power",
  "wakeup",
]);

const ALLOWED_TEXT_MODES = new Set(["auto", "ascii", "paste", "adbkeyboard"]);

export function isAllowedPhoneBridgeUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  if (host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]" || host === "host.docker.internal") {
    return true;
  }
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  return false;
}

export function normalizeBridgeBaseUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!isAllowedPhoneBridgeUrl(parsed.toString())) return null;
  let pathname = parsed.pathname.replace(/\/+$/, "");
  if (pathname.endsWith("/mcp")) {
    pathname = pathname.slice(0, -4);
  }
  return parsed.origin + pathname;
}

export function readEnvFileVar(filePath: string, keyName: string): string {
  try {
    const content = fs.readFileSync(filePath, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eqIdx = line.indexOf("=");
      if (eqIdx <= 0) continue;
      const k = line.slice(0, eqIdx).trim();
      if (k !== keyName) continue;
      let val = line.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      return val;
    }
  } catch {
    // Ignore unreadable env files
  }
  return "";
}

function candidateMcpJsonPaths(): string[] {
  const paths: string[] = [];
  const envDir = process.env.PI_CODING_AGENT_DIR?.trim();
  if (envDir) paths.push(path.join(envDir, "mcp.json"));
  const home = os.homedir();
  if (home) paths.push(path.join(home, ".pi", "agent", "mcp.json"));
  paths.push("/data/agent/mcp.json");
  return [...new Set(paths)];
}

function extractTokenFromMcpEntry(entry: Record<string, unknown>): string {
  if (typeof entry.bearerToken === "string" && entry.bearerToken.trim()) {
    return entry.bearerToken.trim();
  }
  const headers = entry.headers;
  if (headers && typeof headers === "object" && !Array.isArray(headers)) {
    const auth = (headers as Record<string, unknown>).Authorization ?? (headers as Record<string, unknown>).authorization;
    if (typeof auth === "string") {
      const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
      if (m?.[1]) return m[1].trim();
    }
  }
  const tokenEnv = typeof entry.bearerTokenEnv === "string" ? entry.bearerTokenEnv.trim() : "";
  if (tokenEnv && process.env[tokenEnv]?.trim()) {
    return process.env[tokenEnv]!.trim();
  }
  const tokenEnvFile = typeof entry.bearerTokenEnvFile === "string" ? entry.bearerTokenEnvFile.trim() : "";
  if (tokenEnvFile && tokenEnv) {
    const fromFile = readEnvFileVar(tokenEnvFile, tokenEnv);
    if (fromFile) return fromFile;
  }
  return "";
}

export function resolvePhoneScreenBridgeConfig(): PhoneScreenBridgeConfig | null {
  const envUrl = process.env.AWP_PHONE_BRIDGE_URL?.trim() || process.env.SCRCPY_BRIDGE_URL?.trim();
  const envToken = process.env.AWP_PHONE_BRIDGE_TOKEN?.trim() || process.env.SCRCPY_HTTP_TOKEN?.trim() || "";
  if (envUrl) {
    const baseUrl = normalizeBridgeBaseUrl(envUrl);
    if (baseUrl) {
      return { baseUrl, token: envToken, source: "env" };
    }
  }

  for (const mcpPath of candidateMcpJsonPaths()) {
    try {
      if (!fs.existsSync(mcpPath)) continue;
      const raw = JSON.parse(fs.readFileSync(mcpPath, "utf8")) as Record<string, unknown>;
      const servers = raw.mcpServers;
      if (!servers || typeof servers !== "object" || Array.isArray(servers)) continue;
      const entries = Object.entries(servers as Record<string, unknown>);
      const match = entries.find(([name, cfg]) => {
        if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return false;
        const url = typeof (cfg as Record<string, unknown>).url === "string" ? (cfg as Record<string, unknown>).url as string : "";
        return /scrcpy|phone/i.test(name) || /:30188(\/|$)/.test(url);
      });
      if (!match) continue;
      const cfg = match[1] as Record<string, unknown>;
      const rawUrl = typeof cfg.url === "string" ? cfg.url : "";
      const baseUrl = normalizeBridgeBaseUrl(rawUrl);
      if (!baseUrl) continue;
      const token = extractTokenFromMcpEntry(cfg) || envToken;
      return { baseUrl, token, source: "mcp-json" };
    } catch {
      // Try next candidate
    }
  }

  return null;
}

export function buildBridgeHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
  return {
    ...(token ? { Authorization: "Bearer " + token } : {}),
    ...extra,
  };
}

function parseUnitCoord(raw: unknown, field: string): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 1) {
    throw new Error("Invalid coordinate " + field + ": expected number in [0, 1]");
  }
  return Math.round(raw * 10000) / 10000;
}

function parseBoundedInt(raw: unknown, min: number, max: number, fallback: number): number {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

export function normalizePhoneActionPayload(raw: unknown): NormalizedPhoneAction {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid action payload");
  }
  const obj = raw as Record<string, unknown>;
  const kind = typeof obj.kind === "string" ? obj.kind.trim().toLowerCase() : "";
  const serial = typeof obj.serial === "string" && obj.serial.trim() ? obj.serial.trim() : undefined;

  if (kind === "tap") {
    const x = parseUnitCoord(obj.x, "x");
    const y = parseUnitCoord(obj.y, "y");
    const holdMs = obj.holdMs !== undefined ? parseBoundedInt(obj.holdMs, 0, 5000, 0) : undefined;
    return {
      upstreamPath: "/api/tap",
      body: { ...(serial ? { serial } : {}), x, y, ...(holdMs ? { holdMs } : {}) },
    };
  }

  if (kind === "swipe") {
    const startX = parseUnitCoord(obj.startX, "startX");
    const startY = parseUnitCoord(obj.startY, "startY");
    const endX = parseUnitCoord(obj.endX, "endX");
    const endY = parseUnitCoord(obj.endY, "endY");
    const durationMs = parseBoundedInt(obj.durationMs, 40, 4000, 220);
    return {
      upstreamPath: "/api/swipe",
      body: { ...(serial ? { serial } : {}), startX, startY, endX, endY, durationMs },
    };
  }

  if (kind === "drag") {
    const startX = parseUnitCoord(obj.startX, "startX");
    const startY = parseUnitCoord(obj.startY, "startY");
    const endX = parseUnitCoord(obj.endX, "endX");
    const endY = parseUnitCoord(obj.endY, "endY");
    const holdBeforeMoveMs = parseBoundedInt(obj.holdBeforeMoveMs, 0, 3000, 80);
    const moveDurationMs = parseBoundedInt(obj.moveDurationMs, 60, 5000, 360);
    const holdAfterMoveMs = parseBoundedInt(obj.holdAfterMoveMs, 0, 2000, 60);
    return {
      upstreamPath: "/api/drag",
      body: {
        ...(serial ? { serial } : {}),
        startX,
        startY,
        endX,
        endY,
        holdBeforeMoveMs,
        moveDurationMs,
        holdAfterMoveMs,
      },
    };
  }

  if (kind === "key") {
    const key = typeof obj.key === "string" ? obj.key.trim().toLowerCase() : "";
    if (!ALLOWED_KEYS.has(key)) {
      throw new Error("Unsupported key: " + key);
    }
    return {
      upstreamPath: "/api/key",
      body: { ...(serial ? { serial } : {}), key },
    };
  }

  if (kind === "text") {
    const text = typeof obj.text === "string" ? obj.text : "";
    if (!text || text.length > 2000) {
      throw new Error("Invalid text: expected 1..2000 chars");
    }
    const rawMode = typeof obj.mode === "string" ? obj.mode.trim().toLowerCase() : "auto";
    const mode = ALLOWED_TEXT_MODES.has(rawMode) ? rawMode : "auto";
    return {
      upstreamPath: "/api/text",
      body: { ...(serial ? { serial } : {}), text, mode },
    };
  }

  if (kind === "dismiss_floating") {
    return {
      upstreamPath: "/api/dismiss-floating",
      body: { ...(serial ? { serial } : {}), all: true },
    };
  }

  throw new Error("Unsupported phone action kind: " + kind);
}
