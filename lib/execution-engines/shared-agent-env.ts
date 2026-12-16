import { lstat, mkdir, readdir, readFile, readlink, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { globalMcpConfigPath } from "../mcp-config-read";
import type { CodexPiSharedProviderConfig } from "./codex-pi-shared-models";

export const AWP_SHARED_RULES_MARKER = "<!-- AWP-MANAGED-SHARED-RULES -->";
export const AWP_TOML_BEGIN_MARKER = "# BEGIN AWP-MANAGED-SHARED-CONFIG";
export const AWP_TOML_END_MARKER = "# END AWP-MANAGED-SHARED-CONFIG";

const MAX_APPEND_SYSTEM_INLINE_BYTES = 8_000;
const MAX_AGENTS_INLINE_BYTES = 7_000;
const MAX_CODEX_AGENTS_INLINE_BYTES = 16_000;
const MAX_MANAGED_ACP_RULES_BYTES = 18_000;
const MAX_MANAGED_CODEX_RULES_BYTES = 48_000;
const MAX_AGENTS_HEADINGS = 100;
const MAX_SSH_HOST_ALIASES = 30;
const SHARED_SKILLS_MANIFEST = ".awp-shared-skills.json";
const SHARED_MCP_MANIFEST = ".awp-shared-mcp.json";
const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface EnsureAcpSharedEnvOptions {
  acpHomeDir: string;
  agentDir?: string;
  realHomeDir?: string;
}

export interface AcpSharedEnvSyncResult {
  acpHomeDir: string;
  agentDir: string;
  realHomeDir: string;
  sshTarget: string | null;
  sshLinked: boolean;
  gitconfigLinked: boolean;
  ghConfigLinked: boolean;
  npmrcLinked: boolean;
  skillPaths: string[];
  skillsConfigWritten: boolean;
  mcpConfigWritten: boolean;
  mcpServerNames: string[];
  rulesWritten: boolean;
  pointerWritten: boolean;
}

export interface EnsureCodexSharedEnvOptions {
  codexHomeDir: string;
  agentDir?: string;
  realHomeDir?: string;
  baseUrl?: string;
  permissionPolicy?: "ask" | "bypass";
  defaultModel?: string;
  defaultReasoningEffort?: string;
  piModelProviders?: CodexPiSharedProviderConfig[];
}

export interface CodexSharedEnvSyncResult {
  codexHomeDir: string;
  agentDir: string;
  realHomeDir: string;
  sshTarget: string | null;
  sshHostAliases: string[];
  skillRoots: string[];
  linkedSkillCount: number;
  skillsChanged: boolean;
  rulesWritten: boolean;
  configWritten: boolean;
  mcpServerNames: string[];
  piSharedProviderNames: string[];
}

export interface ParsedHttpMcpServer {
  transport?: "http";
  name: string;
  url: string;
  headers: Record<string, string>;
  bearerTokenEnvVar?: string;
}

export interface ParsedStdioMcpServer {
  transport: "stdio";
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
}

export type ParsedSharedMcpServer =
  | ParsedStdioMcpServer
  | (ParsedHttpMcpServer & { transport: "http" });

function toPosixPath(value: string): string {
  return value.replace(/\\/g, "/");
}

function isSameOrAncestor(ancestor: string, target: string): boolean {
  const rel = relative(resolve(ancestor), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function stripBom(text: string): string {
  const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return withoutBom.replace(/\r\n/g, "\n");
}

function hasUnresolvedConfigTemplate(value: string): boolean {
  return /\$\{[^}]+\}/.test(value) || value.startsWith("!");
}

function clampUtf8ByLines(text: string, maxBytes: number, suffix = ""): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const suffixBytes = suffix ? Buffer.byteLength(suffix, "utf8") : 0;
  const budget = Math.max(0, maxBytes - suffixBytes);
  const lines = text.split("\n");
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    const piece = kept.length > 0 ? `\n${line}` : line;
    const pieceBytes = Buffer.byteLength(piece, "utf8");
    if (used + pieceBytes > budget) break;
    kept.push(line);
    used += pieceBytes;
  }
  return suffix ? `${kept.join("\n")}${suffix}` : kept.join("\n");
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function hasSshCredentialsOrConfig(dir: string): Promise<boolean> {
  try {
    const entries = await readdir(dir);
    for (const name of entries) {
      if (name === "config") return true;
      if (/\.pub$/i.test(name)) continue;
      if (/^id_[a-z0-9._-]+$/i.test(name) || /\.(pem|key)$/i.test(name)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function isKnownHostsOnlyDir(dir: string): Promise<boolean> {
  try {
    const entries = await readdir(dir);
    if (entries.length === 0) return true;
    return entries.every((name) => name === "known_hosts" || name === "known_hosts.old");
  } catch {
    return false;
  }
}

async function mergeKnownHostsIfSafe(sourceDir: string, targetDir: string): Promise<void> {
  try {
    const srcPath = join(sourceDir, "known_hosts");
    const dstPath = join(targetDir, "known_hosts");
    const srcRaw = await readFile(srcPath, "utf8").catch(() => "");
    const srcLines = srcRaw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"));
    if (srcLines.length === 0) return;

    const dstRaw = await readFile(dstPath, "utf8").catch(() => "");
    const existing = new Set(
      dstRaw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    );
    const additions = srcLines.filter((line) => !existing.has(line));
    if (additions.length === 0) return;
    const prefix = dstRaw.length > 0 && !dstRaw.endsWith("\n") ? "\n" : "";
    await writeFile(dstPath, `${dstRaw}${prefix}${additions.join("\n")}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {
    // Non-fatal: target known_hosts may be read-only.
  }
}

async function ensureSharedSymlink(
  linkPath: string,
  targetPath: string,
  kind: "dir" | "file",
  opts?: { replaceKnownHostsOnlyDir?: boolean },
): Promise<boolean> {
  const absLink = resolve(linkPath);
  const absTarget = resolve(targetPath);
  if (absLink === absTarget) return false;
  if (kind === "dir" && isSameOrAncestor(absTarget, absLink)) return false;

  const targetOk = kind === "dir" ? await isDirectory(absTarget) : await isFile(absTarget);
  if (!targetOk) return false;

  let existingStat: Awaited<ReturnType<typeof lstat>> | null = null;
  try {
    existingStat = await lstat(absLink);
  } catch {
    existingStat = null;
  }

  if (existingStat) {
    if (existingStat.isSymbolicLink()) {
      const currentRaw = await readlink(absLink).catch(() => "");
      const currentResolved = currentRaw ? resolve(dirname(absLink), currentRaw) : "";
      if (currentResolved === absTarget) return true;
      await rm(absLink, { force: true });
    } else if (kind === "dir" && existingStat.isDirectory()) {
      const entries = await readdir(absLink).catch(() => null);
      if (!entries) return false;
      if (entries.length === 0) {
        await rm(absLink, { recursive: true, force: true });
      } else if (opts?.replaceKnownHostsOnlyDir && (await isKnownHostsOnlyDir(absLink))) {
        await mergeKnownHostsIfSafe(absLink, absTarget);
        await rm(absLink, { recursive: true, force: true });
      } else {
        return false;
      }
    } else {
      return false;
    }
  }

  await mkdir(dirname(absLink), { recursive: true });
  const symlinkType = kind === "dir" ? (process.platform === "win32" ? "junction" : "dir") : "file";
  await symlink(absTarget, absLink, symlinkType);
  return true;
}

export async function resolvePreferredSshDir(realHomeDir: string, agentDir: string): Promise<string | null> {
  const realSshDir = join(realHomeDir, ".ssh");
  const agentSshDir = join(agentDir, "ssh");
  if ((await isDirectory(realSshDir)) && (await hasSshCredentialsOrConfig(realSshDir))) {
    return realSshDir;
  }
  if ((await isDirectory(agentSshDir)) && (await hasSshCredentialsOrConfig(agentSshDir))) {
    return agentSshDir;
  }
  if (await isDirectory(realSshDir)) {
    return realSshDir;
  }
  return null;
}

export async function extractSshHostAliases(sshDir: string): Promise<string[]> {
  try {
    const raw = await readFile(join(sshDir, "config"), "utf8");
    const aliases: string[] = [];
    const seen = new Set<string>();
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, "").trim();
      const match = /^Host\s+(.+)$/i.exec(line);
      if (!match) continue;
      for (const token of match[1].trim().split(/\s+/)) {
        if (!token || /[*?!=]/.test(token)) continue;
        if (!/^[A-Za-z0-9._:-]+$/.test(token)) continue;
        if (seen.has(token)) continue;
        seen.add(token);
        aliases.push(token);
        if (aliases.length >= MAX_SSH_HOST_ALIASES) return aliases;
      }
    }
    return aliases;
  } catch {
    return [];
  }
}

export function extractMarkdownHeadingIndex(markdown: string, maxHeadings = MAX_AGENTS_HEADINGS): string[] {
  const lines = stripBom(markdown).split(/\r?\n/);
  const out: string[] = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{1,3})\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const title = match[2].replace(/\s+#+\s*$/, "").trim();
    if (!title) continue;
    out.push(`- L${i + 1}: ${match[1]} ${title}`);
    if (out.length >= maxHeadings) break;
  }
  return out;
}

export async function resolveSharedSkillDirs(realHomeDir: string, agentDir: string): Promise<string[]> {
  const candidates = [
    join(realHomeDir, ".pi", "skills"),
    join(agentDir, "skills"),
    join(realHomeDir, ".agents", "skills"),
    join(realHomeDir, ".codex", "skills"),
  ];
  const resolvedPaths: string[] = [];
  const seenReal = new Set<string>();
  for (const candidate of candidates) {
    if (!(await isDirectory(candidate))) continue;
    const canonical = await realpath(candidate).catch(() => resolve(candidate));
    if (seenReal.has(canonical)) continue;
    seenReal.add(canonical);
    resolvedPaths.push(toPosixPath(resolve(candidate)));
  }
  return resolvedPaths;
}

export async function readPiSharedMcpServers(agentDir: string): Promise<ParsedSharedMcpServer[]> {
  try {
    const raw = await readFile(globalMcpConfigPath(agentDir), "utf8").catch(() => "");
    if (!raw.trim()) return [];
    const parsed = JSON.parse(stripBom(raw)) as { mcpServers?: Record<string, unknown> } | null;
    const servers = parsed?.mcpServers;
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) return [];
    const out: ParsedSharedMcpServer[] = [];
    for (const [rawName, entry] of Object.entries(servers)) {
      const name = rawName.trim();
      if (!name || !entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const rec = entry as Record<string, unknown>;
      if (rec.disabled === true || rec.enabled === false) continue;

      const transport = typeof rec.transport === "string"
        ? rec.transport.trim().toLowerCase()
        : typeof rec.type === "string"
          ? rec.type.trim().toLowerCase()
          : "";
      const rawCommand = typeof rec.command === "string" ? rec.command.trim() : "";
      const rawUrl = typeof rec.url === "string"
        ? rec.url.trim()
        : typeof rec.serverUrl === "string"
          ? rec.serverUrl.trim()
          : "";

      const isStdio = transport === "stdio" || (!transport && rawCommand.length > 0);
      const isHttp =
        transport === "http" ||
        transport === "streamable-http" ||
        transport === "sse" ||
        (!transport && (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")));

      if (isStdio) {
        if (!rawCommand || hasUnresolvedConfigTemplate(rawCommand)) continue;
        const args: string[] = [];
        let hasInvalidArg = false;
        if (Array.isArray(rec.args)) {
          for (const item of rec.args) {
            if (typeof item !== "string") continue;
            if (hasUnresolvedConfigTemplate(item)) {
              hasInvalidArg = true;
              break;
            }
            args.push(item);
          }
        }
        if (hasInvalidArg) continue;

        let cwd: string | undefined;
        if (typeof rec.cwd === "string" && rec.cwd.trim()) {
          const trimmedCwd = rec.cwd.trim();
          if (hasUnresolvedConfigTemplate(trimmedCwd)) continue;
          cwd = trimmedCwd;
        }

        const env: Record<string, string> = {};
        if (rec.env && typeof rec.env === "object" && !Array.isArray(rec.env)) {
          for (const [ek, ev] of Object.entries(rec.env as Record<string, unknown>)) {
            if (typeof ev === "string" && !hasUnresolvedConfigTemplate(ev)) {
              env[ek] = ev;
            }
          }
        }
        out.push({
          transport: "stdio",
          name,
          command: rawCommand,
          args,
          env,
          ...(cwd ? { cwd } : {}),
        });
        continue;
      }

      if (isHttp) {
        if (!rawUrl || (!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://"))) continue;
        if (hasUnresolvedConfigTemplate(rawUrl)) continue;
        const headers: Record<string, string> = {};
        if (rec.headers && typeof rec.headers === "object" && !Array.isArray(rec.headers)) {
          for (const [hk, hv] of Object.entries(rec.headers as Record<string, unknown>)) {
            if (typeof hv === "string" && !hasUnresolvedConfigTemplate(hv)) {
              headers[hk] = hv;
            }
          }
        }
        const rawBearerEnv =
          typeof rec.bearerTokenEnv === "string"
            ? rec.bearerTokenEnv.trim()
            : typeof rec.bearerTokenEnvVar === "string"
              ? rec.bearerTokenEnvVar.trim()
              : typeof rec.bearer_token_env_var === "string"
                ? rec.bearer_token_env_var.trim()
                : "";
        const bearerTokenEnvVar = rawBearerEnv && ENV_VAR_NAME_RE.test(rawBearerEnv) ? rawBearerEnv : undefined;
        out.push({
          transport: "http",
          name,
          url: rawUrl,
          headers,
          ...(bearerTokenEnvVar ? { bearerTokenEnvVar } : {}),
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function readPiSharedHttpMcpServers(agentDir: string): Promise<ParsedHttpMcpServer[]> {
  const all = await readPiSharedMcpServers(agentDir);
  return all.filter((srv): srv is ParsedHttpMcpServer & { transport: "http" } => srv.transport === "http");
}

async function writeManagedFileIfChanged(filePath: string, content: string): Promise<boolean> {
  const existing = await readFile(filePath, "utf8").catch(() => null);
  if (existing !== null) {
    if (!existing.includes(AWP_SHARED_RULES_MARKER)) {
      return false;
    }
    if (existing === content) return false;
  }
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf8");
  return true;
}

async function syncAcpSkillsJson(
  configDir: string,
  sharedSkillDirs: string[],
): Promise<{ written: boolean; skillPaths: string[] }> {
  const skillsJsonPath = join(configDir, "skills.json");
  const desiredPaths = [...sharedSkillDirs, ".pi/skills"];

  let existingRaw: string | null = null;
  let parsed: Record<string, unknown> = {};
  try {
    existingRaw = await readFile(skillsJsonPath, "utf8");
    const obj = JSON.parse(stripBom(existingRaw)) as unknown;
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      parsed = { ...(obj as Record<string, unknown>) };
    }
  } catch {
    existingRaw = null;
    parsed = {};
  }

  const rawEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
  const mergedEntries: Array<Record<string, unknown>> = [];
  const existingPathSet = new Set<string>();

  for (const item of rawEntries) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.path === "string" && rec.path.trim()) {
      const normalized = toPosixPath(rec.path.trim());
      if (!existingPathSet.has(normalized)) {
        existingPathSet.add(normalized);
        mergedEntries.push({ ...rec, path: normalized });
      }
    }
  }

  for (const desired of desiredPaths) {
    const normalized = toPosixPath(desired);
    if (!existingPathSet.has(normalized)) {
      existingPathSet.add(normalized);
      mergedEntries.push({ path: normalized });
    }
  }

  const nextPayload: Record<string, unknown> = {
    ...parsed,
    entries: mergedEntries,
  };
  const nextRaw = `${JSON.stringify(nextPayload, null, 2)}\n`;
  if (existingRaw === nextRaw) {
    return { written: false, skillPaths: desiredPaths };
  }
  await mkdir(configDir, { recursive: true });
  await writeFile(skillsJsonPath, nextRaw, "utf8");
  return { written: true, skillPaths: desiredPaths };
}

function toAcpMcpConfigEntry(srv: ParsedSharedMcpServer): Record<string, unknown> {
  if (srv.transport === "stdio") {
    const entry: Record<string, unknown> = {
      command: srv.command,
      ...(srv.args.length > 0 ? { args: srv.args } : {}),
      ...(Object.keys(srv.env).length > 0 ? { env: srv.env } : {}),
      disabled: false,
    };
    return entry;
  }
  return {
    serverUrl: srv.url,
    ...(Object.keys(srv.headers).length > 0 ? { headers: srv.headers } : {}),
    disabled: false,
  };
}

async function syncAcpMcpConfigJson(
  configDir: string,
  agentDir: string,
): Promise<{ written: boolean; mcpServerNames: string[] }> {
  const mcpJsonPath = join(configDir, "mcp_config.json");
  const manifestPath = join(configDir, SHARED_MCP_MANIFEST);
  const desiredServers = await readPiSharedMcpServers(agentDir);

  let prevManaged: string[] = [];
  const prevManifestRaw = await readFile(manifestPath, "utf8").catch(() => null);
  if (prevManifestRaw) {
    try {
      const parsedManifest = JSON.parse(stripBom(prevManifestRaw)) as { managed?: unknown };
      if (Array.isArray(parsedManifest?.managed)) {
        prevManaged = parsedManifest.managed.filter((item): item is string => typeof item === "string" && item.length > 0);
      }
    } catch {
      prevManaged = [];
    }
  }

  if (desiredServers.length === 0 && prevManaged.length === 0) {
    return { written: false, mcpServerNames: [] };
  }

  const existingRaw = await readFile(mcpJsonPath, "utf8").catch(() => null);
  let parsed: Record<string, unknown> = {};
  if (existingRaw !== null && stripBom(existingRaw).trim().length > 0) {
    try {
      const obj = JSON.parse(stripBom(existingRaw)) as unknown;
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
        return { written: false, mcpServerNames: [] };
      }
      parsed = { ...(obj as Record<string, unknown>) };
    } catch {
      // Preserve corrupted/hand-edited non-empty file instead of clobbering it.
      return { written: false, mcpServerNames: [] };
    }
  }

  const existingServersRaw = parsed.mcpServers;
  const existingServers: Record<string, unknown> =
    existingServersRaw && typeof existingServersRaw === "object" && !Array.isArray(existingServersRaw)
      ? { ...(existingServersRaw as Record<string, unknown>) }
      : {};

  const prevManagedSet = new Set(prevManaged);
  const desiredByName = new Map(desiredServers.map((srv) => [srv.name, srv]));
  const nextServers: Record<string, unknown> = { ...existingServers };

  // Remove previously AWP-managed servers that were disabled or deleted from Pi mcp.json.
  for (const oldName of prevManaged) {
    if (!desiredByName.has(oldName)) {
      delete nextServers[oldName];
    }
  }

  const managedNow: string[] = [];
  for (const srv of desiredServers) {
    const alreadyOwnedByUser =
      Object.prototype.hasOwnProperty.call(existingServers, srv.name) && !prevManagedSet.has(srv.name);
    if (alreadyOwnedByUser) {
      // Never overwrite user-defined MCP servers in Antigravity mcp_config.json.
      continue;
    }
    nextServers[srv.name] = toAcpMcpConfigEntry(srv);
    managedNow.push(srv.name);
  }

  managedNow.sort();
  const nextPayload: Record<string, unknown> = {
    ...parsed,
    mcpServers: nextServers,
  };
  const nextRaw = `${JSON.stringify(nextPayload, null, 2)}\n`;
  const nextManifestRaw = `${JSON.stringify({ schemaVersion: 1, managed: managedNow }, null, 2)}\n`;

  let written = false;
  if (existingRaw === null || stripBom(existingRaw) !== nextRaw) {
    await mkdir(configDir, { recursive: true });
    await writeFile(mcpJsonPath, nextRaw, { encoding: "utf8", mode: 0o600 });
    written = true;
  }
  if (prevManifestRaw !== nextManifestRaw) {
    await mkdir(configDir, { recursive: true });
    await writeFile(manifestPath, nextManifestRaw, "utf8");
  }

  return { written, mcpServerNames: managedNow };
}

async function buildSharedRulesMarkdown(params: {
  engineLabel: "Antigravity (ACP)" | "Built-in Codex";
  agentDir: string;
  sshTarget: string | null;
  sshLinkedOrNative: boolean;
  gitconfigAvailable: boolean;
  ghConfigAvailable: boolean;
  skillPaths: string[];
  codexMemoriesDir?: string | null;
  codexHomeDir?: string;
  acpHomeDir?: string;
  maxAgentsInlineBytes: number;
  maxTotalBytes: number;
  sizeCapHint: string;
}): Promise<string> {
  const {
    engineLabel,
    agentDir,
    sshTarget,
    sshLinkedOrNative,
    gitconfigAvailable,
    ghConfigAvailable,
    skillPaths,
    codexMemoriesDir,
    codexHomeDir = join(agentDir, "codex-native-home"),
    acpHomeDir = join(agentDir, "antigravity-home"),
    maxAgentsInlineBytes,
    maxTotalBytes,
    sizeCapHint,
  } = params;

  const sections: string[] = [
    AWP_SHARED_RULES_MARKER,
    `# AWP Shared Environment, Rules & Memory (Pi Agent <-> Antigravity <-> Built-in Codex)`,
    "",
    `This ${engineLabel} runtime shares workspaces, SSH/Git tooling, skills, global rules, MCP, and long-term memory with all other engines in Agent Web Plus.`,
    "",
    "## Shared Paths & Tooling",
    `- **Pi Agent Root (\`PI_CODING_AGENT_DIR\`)**: \`${toPosixPath(agentDir)}\` (shared \`scripts/\`, \`learning/\`, \`AGENTS.md\`, \`APPEND_SYSTEM.md\`; engine login credentials are NOT shared)`,
    "",
    "## Engine Login Isolation (引擎登录账号隔离)",
    "- 各执行引擎的登录账号与凭据严格独立，仅在本引擎内使用；严禁跨引擎读取、复制、同步或复用登录凭据/会话 token。",
    `- **Pi Agent**: 登录凭据仅保存在 \`${toPosixPath(join(agentDir, "auth.json"))}\`（Pi 自有凭据存储），仅用于 Pi Agent。`,
    `- **Built-in Codex**: 登录凭据仅保存在 \`${toPosixPath(join(codexHomeDir, "auth.json"))}\`（CODEX_HOME），仅用于 Codex。`,
    `- **Antigravity (agy)**: 登录凭据仅保存在 \`${toPosixPath(join(acpHomeDir, ".gemini", "antigravity-cli"))}\`（oauth_creds.json / google_accounts.json 等），仅用于 Antigravity。`,
    "- 共享的工作区、SSH、Git、Skills、规则与记忆不包含任何引擎登录账号。",
  ];

  if (sshTarget && sshLinkedOrNative) {
    const aliases = await extractSshHostAliases(sshTarget);
    const aliasHint = aliases.length > 0 ? ` — configured \`Host\` aliases: ${aliases.map((a) => `\`${a}\``).join(", ")}` : "";
    sections.push(`- **Shared SSH**: \`~/.ssh\` -> \`${toPosixPath(sshTarget)}\`${aliasHint}`);
  }
  const agentSshDir = join(agentDir, "ssh");
  if ((await isDirectory(agentSshDir)) && (!sshTarget || resolve(agentSshDir) !== resolve(sshTarget))) {
    sections.push(`- **Auxiliary Pi SSH Keys**: \`${toPosixPath(agentSshDir)}\``);
  }
  if (gitconfigAvailable) {
    sections.push("- **Shared Git Config**: `~/.gitconfig`");
  }
  if (ghConfigAvailable) {
    sections.push("- **Shared GitHub CLI Auth**: `~/.config/gh`");
  }
  if (skillPaths.length > 0) {
    sections.push(`- **Shared Skills**: ${skillPaths.map((p) => `\`${p}\``).join(", ")}`);
  }

  sections.push(
    "",
    "## Shared Memory & Knowledge Base",
    "- **Workspace LLM Wiki**: When `<cwd>/.llm-wiki/wiki/index.md` exists, inspect relevant pages first for project history, architecture, and known pitfalls. When resolving recurring bugs, user corrections, or reusable conventions, record concise updates back into `<cwd>/.llm-wiki/` so Pi Agent, Antigravity, and Built-in Codex stay in sync.",
    `- **Global Learning Store**: \`${toPosixPath(join(agentDir, "learning"))}\` stores Pi Agent's cross-session learning records (\`projects/\`, \`reviewed/\`); read on demand when investigating recurring workflows.`,
  );
  if (codexMemoriesDir) {
    sections.push(`- **Built-in Codex Memory Store**: \`${toPosixPath(codexMemoriesDir)}\` stores persistent Codex memories across sessions; inspect when cross-referencing prior Codex work.`);
  }
  sections.push(
    "- **Large Workspace Rules**: Workspace `AGENTS.md` / `GEMINI.md` files apply automatically; if a workspace `AGENTS.md` exceeds rule inline limits, read its remaining sections directly from disk as needed.",
  );

  const appendSystemPath = join(agentDir, "APPEND_SYSTEM.md");
  const appendRaw = await readFile(appendSystemPath, "utf8").catch(() => "");
  const appendTrimmed = stripBom(appendRaw).trim();
  if (appendTrimmed) {
    const inlined = clampUtf8ByLines(
      appendTrimmed,
      MAX_APPEND_SYSTEM_INLINE_BYTES,
      `\n\n*(Truncated; read full file at \`${toPosixPath(appendSystemPath)}\`)*`,
    );
    sections.push("", "## Shared System Policy (from APPEND_SYSTEM.md)", "", inlined);
  }

  const agentsPath = join(agentDir, "AGENTS.md");
  const agentsRaw = await readFile(agentsPath, "utf8").catch(() => "");
  const agentsTrimmed = stripBom(agentsRaw).trim();
  if (agentsTrimmed) {
    const agentsBytes = Buffer.byteLength(agentsTrimmed, "utf8");
    if (agentsBytes <= maxAgentsInlineBytes) {
      sections.push("", "## Shared Global Rules (from AGENTS.md)", "", agentsTrimmed);
    } else {
      const headings = extractMarkdownHeadingIndex(agentsTrimmed);
      sections.push(
        "",
        `## Shared Global Rules Index (\`${toPosixPath(agentsPath)}\`, ${Math.round(agentsBytes / 1024)} KB)`,
        "",
        "Read the matching line range from `AGENTS.md` before executing deployment, host access, or workflow tasks covered below:",
        "",
        ...(headings.length > 0 ? headings : [`- Read \`${toPosixPath(agentsPath)}\` directly for global operational rules.`]),
      );
    }
  }

  const assembled = `${sections.join("\n").trimEnd()}\n`;
  return clampUtf8ByLines(
    assembled,
    maxTotalBytes,
    `\n\n*(Truncated to stay within ${sizeCapHint}; see \`${toPosixPath(agentDir)}\`)*\n`,
  );
}

export async function ensureAcpSharedEnvironment(options: EnsureAcpSharedEnvOptions): Promise<AcpSharedEnvSyncResult> {
  const acpHomeDir = resolve(options.acpHomeDir);
  const agentDir = resolve(options.agentDir || getAgentDir());
  const realHomeDir = resolve(options.realHomeDir || process.env.HOME || homedir());

  await mkdir(acpHomeDir, { recursive: true });

  let sshTarget: string | null = null;
  let sshLinked = false;
  let gitconfigLinked = false;
  let ghConfigLinked = false;
  let npmrcLinked = false;

  if (realHomeDir !== acpHomeDir) {
    sshTarget = await resolvePreferredSshDir(realHomeDir, agentDir);
    if (sshTarget) {
      sshLinked = await ensureSharedSymlink(join(acpHomeDir, ".ssh"), sshTarget, "dir", {
        replaceKnownHostsOnlyDir: true,
      }).catch(() => false);
    }
    gitconfigLinked = await ensureSharedSymlink(
      join(acpHomeDir, ".gitconfig"),
      join(realHomeDir, ".gitconfig"),
      "file",
    ).catch(() => false);
    ghConfigLinked = await ensureSharedSymlink(
      join(acpHomeDir, ".config", "gh"),
      join(realHomeDir, ".config", "gh"),
      "dir",
    ).catch(() => false);
    npmrcLinked = await ensureSharedSymlink(
      join(acpHomeDir, ".npmrc"),
      join(realHomeDir, ".npmrc"),
      "file",
    ).catch(() => false);
  } else {
    const agentSshDir = join(agentDir, "ssh");
    if ((await isDirectory(agentSshDir)) && (await hasSshCredentialsOrConfig(agentSshDir))) {
      sshTarget = agentSshDir;
      sshLinked = await ensureSharedSymlink(join(acpHomeDir, ".ssh"), agentSshDir, "dir", {
        replaceKnownHostsOnlyDir: true,
      }).catch(() => false);
    }
  }

  const geminiDir = join(acpHomeDir, ".gemini");
  await mkdir(join(geminiDir, "antigravity", "conversations"), { recursive: true }).catch(() => {});
  const geminiConfigDir = join(geminiDir, "config");
  const sharedSkillDirs = await resolveSharedSkillDirs(realHomeDir, agentDir);
  const { written: skillsConfigWritten, skillPaths } = await syncAcpSkillsJson(geminiConfigDir, sharedSkillDirs);
  const { written: mcpConfigWritten, mcpServerNames } = await syncAcpMcpConfigJson(geminiConfigDir, agentDir);

  const codexMemoriesCandidate = join(agentDir, "codex-native-home", "memories");
  const codexMemoriesDir = (await isDirectory(codexMemoriesCandidate)) ? codexMemoriesCandidate : null;

  const geminiMd = await buildSharedRulesMarkdown({
    engineLabel: "Antigravity (ACP)",
    agentDir,
    sshTarget,
    sshLinkedOrNative: sshLinked,
    gitconfigAvailable: gitconfigLinked,
    ghConfigAvailable: ghConfigLinked,
    skillPaths,
    codexMemoriesDir,
    acpHomeDir,
    maxAgentsInlineBytes: MAX_AGENTS_INLINE_BYTES,
    maxTotalBytes: MAX_MANAGED_ACP_RULES_BYTES,
    sizeCapHint: "Antigravity's 24 KB rule limit",
  });
  const rulesWritten = await writeManagedFileIfChanged(join(geminiConfigDir, "GEMINI.md"), geminiMd);

  const pointerMd = [
    AWP_SHARED_RULES_MARKER,
    "# AWP Shared Global Rules (Pointer)",
    "",
    "All shared Pi Agent / Antigravity / Built-in Codex rules, memory paths, skills, and SSH/Git bridges are consolidated in `~/.gemini/config/GEMINI.md`.",
    "",
  ].join("\n");
  const pointerWritten = await writeManagedFileIfChanged(join(geminiDir, "GEMINI.md"), pointerMd);

  return {
    acpHomeDir,
    agentDir,
    realHomeDir,
    sshTarget,
    sshLinked,
    gitconfigLinked,
    ghConfigLinked,
    npmrcLinked,
    skillPaths,
    skillsConfigWritten,
    mcpConfigWritten,
    mcpServerNames,
    rulesWritten,
    pointerWritten,
  };
}

async function syncCodexSharedSkillSymlinks(
  codexSkillsDir: string,
  skillRoots: string[],
): Promise<{ linkedSkillCount: number; changed: boolean }> {
  await mkdir(codexSkillsDir, { recursive: true });
  const manifestPath = join(codexSkillsDir, SHARED_SKILLS_MANIFEST);

  // Discover all skill directories (direct child folders containing SKILL.md) across roots in priority order.
  const desired = new Map<string, string>();
  const resolvedCodexSkills = await realpath(codexSkillsDir).catch(() => resolve(codexSkillsDir));

  for (const root of skillRoots) {
    const resolvedRoot = await realpath(root).catch(() => resolve(root));
    if (resolvedRoot === resolvedCodexSkills) continue;
    const entries = await readdir(root).catch(() => []);
    for (const name of entries) {
      if (!name || name.startsWith(".")) continue;
      if (desired.has(name)) continue;
      const skillDir = join(root, name);
      if (!(await isDirectory(skillDir))) continue;
      if (!(await isFile(join(skillDir, "SKILL.md")))) continue;
      desired.set(name, resolve(skillDir));
    }
  }

  let prevManaged: string[] = [];
  const prevRaw = await readFile(manifestPath, "utf8").catch(() => null);
  if (prevRaw) {
    try {
      const parsed = JSON.parse(stripBom(prevRaw)) as { managed?: unknown };
      if (Array.isArray(parsed?.managed)) {
        prevManaged = parsed.managed.filter((item): item is string => typeof item === "string" && item.length > 0);
      }
    } catch {
      prevManaged = [];
    }
  }

  let changed = false;
  const managedNow: string[] = [];

  for (const [name, targetPath] of desired.entries()) {
    const linkPath = join(codexSkillsDir, name);
    let existing: Awaited<ReturnType<typeof lstat>> | null = null;
    try {
      existing = await lstat(linkPath);
    } catch {
      existing = null;
    }

    if (existing) {
      if (existing.isSymbolicLink()) {
        const curRaw = await readlink(linkPath).catch(() => "");
        const curResolved = curRaw ? resolve(dirname(linkPath), curRaw) : "";
        if (curResolved === targetPath) {
          managedNow.push(name);
          continue;
        }
        await rm(linkPath, { force: true });
      } else {
        // User-owned real directory inside CODEX_HOME/skills: preserve without clobbering.
        continue;
      }
    }

    const symlinkType = process.platform === "win32" ? "junction" : "dir";
    await symlink(targetPath, linkPath, symlinkType).catch(() => {});
    managedNow.push(name);
    changed = true;
  }

  // Clean up previously managed symlinks whose source skill was removed.
  const desiredSet = new Set(desired.keys());
  for (const oldName of prevManaged) {
    if (desiredSet.has(oldName)) continue;
    const oldPath = join(codexSkillsDir, oldName);
    const st = await lstat(oldPath).catch(() => null);
    if (st?.isSymbolicLink()) {
      await rm(oldPath, { force: true }).catch(() => {});
      changed = true;
    }
  }

  managedNow.sort();
  const nextManifest = `${JSON.stringify({ schemaVersion: 1, managed: managedNow }, null, 2)}\n`;
  if (prevRaw !== nextManifest) {
    await writeFile(manifestPath, nextManifest, "utf8");
    changed = true;
  }

  return { linkedSkillCount: managedNow.length, changed };
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function tomlKeySegment(name: string): string {
  return /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name);
}

function stripManagedTomlBlock(raw: string): string {
  const normalized = stripBom(raw);
  const startIdx = normalized.indexOf(AWP_TOML_BEGIN_MARKER);
  const endIdx = normalized.indexOf(AWP_TOML_END_MARKER);
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = normalized.slice(0, startIdx).trimEnd();
    const after = normalized.slice(endIdx + AWP_TOML_END_MARKER.length).trimStart();
    if (before && after) return `${before}\n\n${after}`;
    return before || after;
  }
  return normalized.trimEnd();
}

async function syncCodexConfigToml(params: {
  codexHomeDir: string;
  agentDir: string;
  baseUrl?: string;
  permissionPolicy?: "ask" | "bypass";
  defaultModel?: string;
  defaultReasoningEffort?: string;
  piModelProviders?: CodexPiSharedProviderConfig[];
}): Promise<{ written: boolean; mcpServerNames: string[]; piSharedProviderNames: string[] }> {
  const { codexHomeDir, agentDir, baseUrl, permissionPolicy, defaultModel, defaultReasoningEffort, piModelProviders } = params;
  const configPath = join(codexHomeDir, "config.toml");
  const existingRaw = await readFile(configPath, "utf8").catch(() => null);
  const userBase = existingRaw !== null ? stripManagedTomlBlock(existingRaw) : "";

  const mcpServers = await readPiSharedMcpServers(agentDir);
  const trimmedBaseUrl = (baseUrl || "").trim();

  // Top-level keys MUST appear before any [table] headers in TOML!
  // Split existing user content into top-level keys vs [table] sections so TOML stays 100% valid.
  const hasTopKey = (key: string) => new RegExp(`^\\s*${key}\\s*=`, "m").test(userBase);
  const hasSection = (section: string) => new RegExp(`^\\s*\\[${section.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]`, "m").test(userBase);

  const managedTopLines: string[] = [];
  if (!hasTopKey("project_doc_max_bytes")) {
    managedTopLines.push("project_doc_max_bytes = 65536");
  }
  if (trimmedBaseUrl && !hasTopKey("model_provider")) {
    managedTopLines.push('model_provider = "awp_custom"');
  }
  if (permissionPolicy === "bypass") {
    if (!hasTopKey("approval_policy")) managedTopLines.push('approval_policy = "never"');
    if (!hasTopKey("sandbox_mode")) managedTopLines.push('sandbox_mode = "danger-full-access"');
  } else if (permissionPolicy === "ask") {
    if (!hasTopKey("approval_policy")) managedTopLines.push('approval_policy = "on-request"');
    if (!hasTopKey("sandbox_mode")) managedTopLines.push('sandbox_mode = "workspace-write"');
  }
  if (defaultModel?.trim() && !defaultModel.trim().startsWith("pi/") && !hasTopKey("model")) {
    managedTopLines.push(`model = ${tomlString(defaultModel.trim())}`);
  }
  if (defaultReasoningEffort?.trim() && !hasTopKey("model_reasoning_effort")) {
    managedTopLines.push(`model_reasoning_effort = ${tomlString(defaultReasoningEffort.trim())}`);
  }

  const managedTableBlocks: string[] = [];
  if (!hasSection("features")) {
    managedTableBlocks.push("[features]\nmemories = true");
  }
  if (!hasSection("memories")) {
    managedTableBlocks.push("[memories]\ngenerate_memories = true\nuse_memories = true");
  }
  if (trimmedBaseUrl && !hasSection("model_providers.awp_custom")) {
    managedTableBlocks.push([
      "[model_providers.awp_custom]",
      'name = "AWP Custom OpenAI Endpoint"',
      `base_url = ${tomlString(trimmedBaseUrl)}`,
      'wire_api = "responses"',
      'env_key = "AWP_CODEX_API_KEY"',
      "requires_openai_auth = false",
    ].join("\n"));
  }
  const piSharedProviderNames: string[] = [];
  for (const prov of piModelProviders ?? []) {
    const seg = tomlKeySegment(prov.codexProviderId);
    if (hasSection(`model_providers.${seg}`) || hasSection(`model_providers.${prov.codexProviderId}`)) continue;
    const blockLines = [
      `[model_providers.${seg}]`,
      `name = ${tomlString(prov.displayName)}`,
      `base_url = ${tomlString(prov.baseUrl)}`,
      'wire_api = "responses"',
      `env_key = ${tomlString(prov.envKey)}`,
      "requires_openai_auth = false",
    ];
    const headerEntries = Object.entries(prov.httpHeaders ?? {});
    if (headerEntries.length > 0) {
      const pairs = headerEntries.map(([k, v]) => `${tomlKeySegment(k)} = ${tomlString(v)}`).join(", ");
      blockLines.push(`http_headers = { ${pairs} }`);
    }
    managedTableBlocks.push(blockLines.join("\n"));
    piSharedProviderNames.push(prov.piProvider);
  }
  const syncedMcpNames: string[] = [];
  for (const srv of mcpServers) {
    const seg = tomlKeySegment(srv.name);
    if (hasSection(`mcp_servers.${seg}`) || hasSection(`mcp_servers.${srv.name}`)) continue;
    if (srv.transport === "stdio") {
      const blockLines = [
        `[mcp_servers.${seg}]`,
        `command = ${tomlString(srv.command)}`,
      ];
      if (srv.args.length > 0) {
        blockLines.push(`args = [${srv.args.map((arg) => tomlString(arg)).join(", ")}]`);
      }
      if (srv.cwd) {
        blockLines.push(`cwd = ${tomlString(srv.cwd)}`);
      }
      const envEntries = Object.entries(srv.env);
      if (envEntries.length > 0) {
        blockLines.push("");
        blockLines.push(`[mcp_servers.${seg}.env]`);
        for (const [ek, ev] of envEntries) {
          blockLines.push(`${tomlKeySegment(ek)} = ${tomlString(ev)}`);
        }
      }
      managedTableBlocks.push(blockLines.join("\n"));
      syncedMcpNames.push(srv.name);
      continue;
    }

    const blockLines = [
      `[mcp_servers.${seg}]`,
      `url = ${tomlString(srv.url)}`,
    ];
    if (srv.bearerTokenEnvVar) {
      blockLines.push(`bearer_token_env_var = ${tomlString(srv.bearerTokenEnvVar)}`);
    }
    const headerEntries = Object.entries(srv.headers);
    if (headerEntries.length > 0) {
      const pairs = headerEntries.map(([k, v]) => `${tomlKeySegment(k)} = ${tomlString(v)}`).join(", ");
      blockLines.push(`http_headers = { ${pairs} }`);
    }
    managedTableBlocks.push(blockLines.join("\n"));
    syncedMcpNames.push(srv.name);
  }

  // Place top-level managed keys BEFORE any user [table] headers, and managed tables inside the marker block.
  const firstTableMatch = /^\s*\[/m.exec(userBase);
  const userTop = firstTableMatch ? userBase.slice(0, firstTableMatch.index).trimEnd() : userBase.trimEnd();
  const userTables = firstTableMatch ? userBase.slice(firstTableMatch.index).trim() : "";

  const parts: string[] = [];
  if (managedTopLines.length > 0 || managedTableBlocks.length > 0) {
    const managedTopBlock = managedTopLines.length > 0
      ? [AWP_TOML_BEGIN_MARKER, ...managedTopLines, ...(userTop ? [] : []), AWP_TOML_END_MARKER].join("\n")
      : "";
    // To keep ONE single clean marker pair while remaining 100% valid TOML:
    // Put userTop first, then managedTopLines (still top-level!), then managedTableBlocks, then userTables!
    const topPrefix = userTop ? `${userTop}\n\n` : "";
    const managedBody = [
      AWP_TOML_BEGIN_MARKER,
      ...managedTopLines,
      ...(managedTopLines.length > 0 && managedTableBlocks.length > 0 ? [""] : []),
      managedTableBlocks.join("\n\n"),
      AWP_TOML_END_MARKER,
    ].join("\n");
    void managedTopBlock;
    parts.push(`${topPrefix}${managedBody}`);
    if (userTables) parts.push(userTables);
  } else if (userBase) {
    parts.push(userBase);
  }

  const nextRaw = `${parts.join("\n\n").trimEnd()}\n`;
  if (existingRaw !== null && stripBom(existingRaw) === nextRaw) {
    return { written: false, mcpServerNames: syncedMcpNames, piSharedProviderNames };
  }
  await mkdir(codexHomeDir, { recursive: true });
  await writeFile(configPath, nextRaw, { encoding: "utf8", mode: 0o600 });
  return { written: true, mcpServerNames: syncedMcpNames, piSharedProviderNames };
}

export async function ensureCodexSharedEnvironment(
  options: EnsureCodexSharedEnvOptions,
): Promise<CodexSharedEnvSyncResult> {
  const codexHomeDir = resolve(options.codexHomeDir);
  const agentDir = resolve(options.agentDir || getAgentDir());
  const realHomeDir = resolve(options.realHomeDir || process.env.HOME || homedir());

  await mkdir(codexHomeDir, { recursive: true });
  const memoriesDir = join(codexHomeDir, "memories");
  await mkdir(memoriesDir, { recursive: true }).catch(() => {});

  const sshTarget = await resolvePreferredSshDir(realHomeDir, agentDir);
  const sshHostAliases = sshTarget ? await extractSshHostAliases(sshTarget) : [];
  const gitconfigAvailable = await isFile(join(realHomeDir, ".gitconfig"));
  const ghConfigAvailable = await isDirectory(join(realHomeDir, ".config", "gh"));

  const skillRoots = await resolveSharedSkillDirs(realHomeDir, agentDir);
  const { linkedSkillCount, changed: skillsChanged } = await syncCodexSharedSkillSymlinks(
    join(codexHomeDir, "skills"),
    skillRoots,
  );

  const agentsMd = await buildSharedRulesMarkdown({
    engineLabel: "Built-in Codex",
    agentDir,
    sshTarget,
    sshLinkedOrNative: Boolean(sshTarget),
    gitconfigAvailable,
    ghConfigAvailable,
    skillPaths: [...skillRoots, ".pi/skills"],
    codexMemoriesDir: memoriesDir,
    codexHomeDir,
    maxAgentsInlineBytes: MAX_CODEX_AGENTS_INLINE_BYTES,
    maxTotalBytes: MAX_MANAGED_CODEX_RULES_BYTES,
    sizeCapHint: "Codex's 64 KB project_doc_max_bytes",
  });
  const rulesWritten = await writeManagedFileIfChanged(join(codexHomeDir, "AGENTS.md"), agentsMd);

  const { written: configWritten, mcpServerNames, piSharedProviderNames } = await syncCodexConfigToml({
    codexHomeDir,
    agentDir,
    baseUrl: options.baseUrl,
    permissionPolicy: options.permissionPolicy,
    defaultModel: options.defaultModel,
    defaultReasoningEffort: options.defaultReasoningEffort,
    piModelProviders: options.piModelProviders,
  });

  return {
    codexHomeDir,
    agentDir,
    realHomeDir,
    sshTarget,
    sshHostAliases,
    skillRoots,
    linkedSkillCount,
    skillsChanged,
    rulesWritten,
    configWritten,
    mcpServerNames,
    piSharedProviderNames,
  };
}

export async function resolveWorkspaceExtraSkillRoots(cwd: string, sharedSkillRoots: string[]): Promise<string[]> {
  const candidates = [
    join(cwd, ".pi", "skills"),
    join(cwd, ".agents", "skills"),
  ];
  const existingShared = new Set<string>();
  for (const root of sharedSkillRoots) {
    existingShared.add(await realpath(root).catch(() => resolve(root)));
  }
  const extra: string[] = [];
  for (const cand of candidates) {
    if (!(await isDirectory(cand))) continue;
    const canonical = await realpath(cand).catch(() => resolve(cand));
    if (existingShared.has(canonical)) continue;
    // Skip if every skill in cand already has a basename match only when canonical matches shared;
    // otherwise include as an extra skill root for codex app-server.
    existingShared.add(canonical);
    extra.push(canonical);
  }
  void basename;
  return extra;
}
