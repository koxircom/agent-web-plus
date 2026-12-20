/**
 * Headless Pi Extension Tool Bridge (`lib/durable-extension-bridge.mjs`).
 *
 * Scans `<agentDir>/extensions/*.{ts,mts,mjs,js}` and loads user-defined Pi
 * extensions under per-file `try/catch` isolation via `jiti`, capturing
 * `pi.registerTool(toolDef)` into a Durable `awp-extensions` extension while
 * safely stubbing interactive/UI hooks (`registerCommand`, `on`, `setWidget`,
 * `registerShortcut`, etc.).
 *
 * Security & resilience invariants:
 * - Default-skips `mcp-bridge.*` (handled natively by `awp-mcp`).
 * - Supports `PI_WEB_DURABLE_DISABLE_EXTENSIONS` (`"1"`/`"true"` global kill-switch
 *   or comma-separated filename list).
 * - Refuses to override `RESERVED_BUILTIN_TOOL_NAMES` (`read`, `write`, `edit`,
 *   `bash`, `tool_search`) or tools already registered by MCP.
 * - Forces `replay: "unsafe"` on every bridged extension tool.
 * - Sanitizes all diagnostics/errors so host absolute paths and secrets are
 *   never leaked via `/capabilities` or `/health`.
 */

import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { normalizeMcpInputSchema } from "@earendil-works/pi-mcp";
import { createJiti } from "jiti";

import {
  RESERVED_BUILTIN_TOOL_NAMES,
  resolveDurableAgentDir,
  sanitizeMcpError,
} from "./durable-parity-bridge.mjs";

const SUPPORTED_EXTENSION_SUFFIXES = new Set([".ts", ".mts", ".mjs", ".js"]);
const DECLARATION_FILE_PATTERN = /\.d\.[cm]?ts$/i;
const HELPER_SCRIPT_PATTERN = /-(?:runner|worker)\.(?:ts|mts|mjs|js)$/i;
const MCP_BRIDGE_FILE_PATTERN = /^mcp-bridge\.(ts|mts|mjs|js)$/i;

let cachedExtensionAliases = null;

function getExtensionJitiAliases() {
  if (cachedExtensionAliases) return cachedExtensionAliases;
  const aliases = {};
  const tryResolveUrl = (specifier) => {
    try {
      return fileURLToPath(import.meta.resolve(specifier));
    } catch {
      return null;
    }
  };

  const agentEntry = tryResolveUrl("@earendil-works/pi-coding-agent");
  if (agentEntry) {
    aliases["@earendil-works/pi-coding-agent"] = agentEntry;
    aliases["@mariozechner/pi-coding-agent"] = agentEntry;

    const compatView = resolve(dirname(agentEntry), "core", "extensions", "pi-ai-extension-view.js");
    if (existsSync(compatView)) {
      aliases["@earendil-works/pi-ai"] = compatView;
      aliases["@mariozechner/pi-ai"] = compatView;
      aliases["@earendil-works/pi-ai/compat"] = compatView;
      aliases["@mariozechner/pi-ai/compat"] = compatView;
    }

    try {
      const req = createRequire(agentEntry);
      for (const tb of ["typebox", "typebox/compile", "typebox/value"]) {
        try {
          const resolved = req.resolve(tb);
          aliases[tb] = resolved;
          aliases[`@sinclair/${tb}`] = resolved;
        } catch {
          // Optional sub-entry unavailable.
        }
      }
    } catch {
      // Ignore require creation issues.
    }
  }

  for (const [earendilSpec, marioSpec] of [
    ["@earendil-works/pi-agent-core", "@mariozechner/pi-agent-core"],
    ["@earendil-works/pi-tui", "@mariozechner/pi-tui"],
    ["@earendil-works/pi-ai/models", "@mariozechner/pi-ai/models"],
    ["@earendil-works/pi-ai/oauth", "@mariozechner/pi-ai/oauth"],
    ["@earendil-works/pi-ai/providers/all", "@mariozechner/pi-ai/providers/all"],
  ]) {
    const resolved = tryResolveUrl(earendilSpec);
    if (resolved) {
      aliases[earendilSpec] = resolved;
      aliases[marioSpec] = resolved;
    }
  }

  cachedExtensionAliases = aliases;
  return aliases;
}

/**
 * Parses `PI_WEB_DURABLE_DISABLE_EXTENSIONS`:
 * - `"1"` / `"true"` => `{ disableAll: true, disabledNames: Set() }`
 * - `"0"` / `"false"` / empty => `{ disableAll: false, disabledNames: Set() }`
 * - comma-separated list => `{ disableAll: false, disabledNames: Set(trimmedEntries) }`
 */
export function parseDisabledExtensionsConfig(env = process.env) {
  const raw = env?.PI_WEB_DURABLE_DISABLE_EXTENSIONS;
  if (typeof raw !== "string") {
    return { disableAll: false, disabledNames: new Set() };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { disableAll: false, disabledNames: new Set() };
  }
  const lower = trimmed.toLowerCase();
  if (lower === "1" || lower === "true") {
    return { disableAll: true, disabledNames: new Set() };
  }
  if (lower === "0" || lower === "false") {
    return { disableAll: false, disabledNames: new Set() };
  }
  const disabledNames = new Set(
    trimmed
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  );
  return { disableAll: false, disabledNames };
}

/**
 * Returns `true` when `PI_WEB_DURABLE_DEFER_EXTENSION_TOOLS` is `"1"` or `"true"`.
 */
export function isExtensionToolsDeferred(env = process.env) {
  const raw = env?.PI_WEB_DURABLE_DEFER_EXTENSION_TOOLS;
  if (typeof raw !== "string") return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true";
}

function isDisabledFile(fileName, disabledNames) {
  if (disabledNames.size === 0) return false;
  if (disabledNames.has(fileName)) return true;
  const stem = basename(fileName, extname(fileName));
  return disabledNames.has(stem);
}

/**
 * Normalizes a TypeBox or plain JSON Schema object into a clean object JSON Schema
 * suitable for `@earendil-works/pi-durable` and LLM tool declarations.
 */
export function normalizeExtensionToolSchema(rawSchema) {
  if (!rawSchema || typeof rawSchema !== "object" || Array.isArray(rawSchema)) {
    return { type: "object", properties: {} };
  }
  try {
    const plain = JSON.parse(JSON.stringify(rawSchema));
    if (!plain || typeof plain !== "object" || Array.isArray(plain)) {
      return { type: "object", properties: {} };
    }
    const normalized = normalizeMcpInputSchema(plain);
    if (!normalized || typeof normalized !== "object" || normalized.type !== "object") {
      return { type: "object", properties: {} };
    }
    return normalized;
  } catch {
    return { type: "object", properties: {} };
  }
}

function sanitizeJsonDetails(value) {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
}

function normalizeOutputBlocks(content) {
  const out = [];
  for (const item of content) {
    if (typeof item === "string") {
      out.push({ type: "text", text: item });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    if (item.type === "text" && typeof item.text === "string") {
      out.push({ type: "text", text: item.text });
    } else if (item.type === "image" && typeof item.data === "string" && typeof item.mimeType === "string") {
      out.push({ type: "image", data: item.data, mimeType: item.mimeType });
    } else if (typeof item.text === "string") {
      out.push({ type: "text", text: item.text });
    } else {
      try {
        out.push({ type: "text", text: JSON.stringify(item) });
      } catch {
        out.push({ type: "text", text: String(item) });
      }
    }
  }
  return out.length > 0 ? out : [{ type: "text", text: "" }];
}

/**
 * Adapts a Pi extension `AgentToolResult` (`{ content, details, isError }`) or
 * arbitrary return value into a Durable `ToolExecutionResult` (`{ output, details, isError }`).
 */
export function adaptExtensionToolResult(rawResult) {
  if (rawResult === null || rawResult === undefined) {
    return { output: [{ type: "text", text: "" }] };
  }
  if (typeof rawResult === "string") {
    return { output: [{ type: "text", text: rawResult }] };
  }
  if (typeof rawResult !== "object") {
    return { output: [{ type: "text", text: String(rawResult) }] };
  }

  let output;
  if (Array.isArray(rawResult.output)) {
    output = normalizeOutputBlocks(rawResult.output);
  } else if (typeof rawResult.output === "string") {
    output = [{ type: "text", text: rawResult.output }];
  } else if (Array.isArray(rawResult.content)) {
    output = normalizeOutputBlocks(rawResult.content);
  } else if (typeof rawResult.content === "string") {
    output = [{ type: "text", text: rawResult.content }];
  } else {
    try {
      output = [{ type: "text", text: JSON.stringify(rawResult, null, 2) }];
    } catch {
      output = [{ type: "text", text: String(rawResult) }];
    }
  }

  const details = rawResult.details !== undefined ? sanitizeJsonDetails(rawResult.details) : undefined;
  return {
    output,
    ...(details !== undefined ? { details } : {}),
    ...(rawResult.isError ? { isError: true } : {}),
  };
}

function createHeadlessUiShim() {
  return {
    select: async () => undefined,
    confirm: async () => false,
    input: async () => undefined,
    editor: async () => undefined,
    custom: async () => undefined,
    notify: () => {},
    setStatus: () => {},
    setWidget: () => {},
    setTitle: () => {},
    setHeader: () => {},
    setFooter: () => {},
    setEditorText: () => {},
    getEditorText: () => "",
    setWorkingMessage: () => {},
    pasteToEditor: () => {},
    setToolsExpanded: () => {},
    getToolsExpanded: () => false,
    onTerminalInput: () => () => {},
  };
}

function createHeadlessExtensionApiShim(onRegisterTool) {
  const flagValues = new Map();
  const noop = () => {};
  const noopUnsub = () => noop;
  const uiShim = createHeadlessUiShim();

  return {
    hasUI: false,
    ui: uiShim,
    events: {
      on: noopUnsub,
      emit: noop,
    },
    on: noopUnsub,
    registerTool(toolDef) {
      if (toolDef && typeof toolDef === "object") {
        onRegisterTool(toolDef);
      }
    },
    registerCommand: noop,
    registerShortcut: noop,
    registerFlag(name, options) {
      if (typeof name === "string" && options && "default" in options) {
        flagValues.set(name, options.default);
      }
    },
    getFlag(name) {
      return flagValues.get(name);
    },
    registerMessageRenderer: noop,
    registerMarkdownTransformer: noop,
    registerEntryRenderer: noop,
    registerToolRenderer: noop,
    setWidget: noop,
    setStatus: noop,
    sendMessage: noop,
    sendUserMessage: noop,
    appendEntry: noop,
    setSessionName: noop,
    getSessionName: () => undefined,
    setLabel: noop,
    exec: async () => ({
      stdout: "",
      stderr: "pi.exec is disabled during headless extension registration",
      code: 1,
      killed: false,
    }),
    getActiveTools: () => [],
    getAllTools: () => [],
    getSettings: () => ({}),
    setActiveTools: noop,
    getCommands: () => [],
    setModel: async () => false,
    getThinkingLevel: () => "off",
    setThinkingLevel: noop,
    registerProvider: noop,
    unregisterProvider: noop,
    registerMcpServer: noop,
    registerVirtualModel: noop,
    unregisterVirtualModel: noop,
  };
}

function listCandidateExtensionFiles(extensionsDir) {
  if (!existsSync(extensionsDir)) return [];
  try {
    if (!statSync(extensionsDir).isDirectory()) return [];
  } catch {
    return [];
  }

  let entries;
  try {
    entries = readdirSync(extensionsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const files = [];
  for (const entry of entries) {
    const fileName = entry.name;
    if (!fileName || fileName.startsWith(".")) continue;
    if (DECLARATION_FILE_PATTERN.test(fileName)) continue;
    if (HELPER_SCRIPT_PATTERN.test(fileName)) continue;
    const ext = extname(fileName).toLowerCase();
    if (!SUPPORTED_EXTENSION_SUFFIXES.has(ext)) continue;

    const fullPath = join(extensionsDir, fileName);
    try {
      if (statSync(fullPath).isFile()) {
        files.push({ fileName, fullPath });
      }
    } catch {
      // Ignore inaccessible entries.
    }
  }

  files.sort((a, b) => (a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0));
  return files;
}

/**
 * Creates the Durable Extension Bridge that discovers `<agentDir>/extensions/*.{ts,mts,mjs,js}`,
 * isolates each file with `jiti` + headless `ExtensionAPI` shim, registers valid tools under
 * `awp-extensions` with forced `replay: "unsafe"`, and exposes sanitized status snapshots.
 */
export function createDurableExtensionBridge(options = {}) {
  const baseEnv = options.env ?? process.env;
  const agentDir = options.agentDir
    ? resolve(options.agentDir)
    : resolveDurableAgentDir(baseEnv);
  const reservedTools = new Set([
    ...RESERVED_BUILTIN_TOOL_NAMES,
    ...(options.reservedToolNames ? [...options.reservedToolNames] : []),
  ]);

  let registeredTools = [];
  let extensionSnapshots = [];
  let lastDisabled = parseDisabledExtensionsConfig(baseEnv).disableAll;

  async function reload(reloadOptions = {}) {
    registeredTools = [];
    extensionSnapshots = [];

    const effectiveEnv = reloadOptions.env ?? baseEnv;
    const disableCfg = parseDisabledExtensionsConfig(effectiveEnv);
    lastDisabled = disableCfg.disableAll;
    if (lastDisabled) {
      return getExtensionsStatus();
    }

    const extensionsDir = join(agentDir, "extensions");
    const candidateFiles = listCandidateExtensionFiles(extensionsDir);
    if (candidateFiles.length === 0) {
      return getExtensionsStatus();
    }

    const deferTools = isExtensionToolsDeferred(effectiveEnv);
    const mcpToolNames = new Set(reloadOptions.mcpToolNames ?? []);
    const seenToolNames = new Set();

    const jiti = createJiti(import.meta.url, {
      moduleCache: false,
      fsCache: false,
      interopDefault: true,
      alias: getExtensionJitiAliases(),
    });

    for (const { fileName, fullPath } of candidateFiles) {
      if (MCP_BRIDGE_FILE_PATTERN.test(fileName)) {
        extensionSnapshots.push({
          name: fileName,
          status: "skipped",
          toolCount: 0,
          deferredToolCount: 0,
          tools: [],
          reason: "handled by native awp-mcp",
        });
        continue;
      }

      if (isDisabledFile(fileName, disableCfg.disabledNames)) {
        extensionSnapshots.push({
          name: fileName,
          status: "disabled",
          toolCount: 0,
          deferredToolCount: 0,
          tools: [],
          reason: "disabled via PI_WEB_DURABLE_DISABLE_EXTENSIONS",
        });
        continue;
      }

      const capturedToolDefs = [];
      const originalProcessExit = process.exit;
      try {
        process.exit = ((code = 0) => {
          throw new Error(`Extension attempted process.exit(${code}) during load`);
        });
        const mod = await jiti.import(fullPath);
        const factory =
          typeof mod === "function"
            ? mod
            : (typeof mod?.default === "function" ? mod.default : null);

        if (!factory) {
          extensionSnapshots.push({
            name: fileName,
            status: "skipped",
            toolCount: 0,
            deferredToolCount: 0,
            tools: [],
            reason: "no default extension factory exported",
          });
          continue;
        }

        const apiShim = createHeadlessExtensionApiShim((toolDef) => {
          capturedToolDefs.push(toolDef);
        });
        await factory(apiShim);
      } catch (error) {
        const sanitized = sanitizeMcpError(error);
        console.warn(`[awp-extensions] Failed to load extension "${fileName}": ${sanitized}`);
        extensionSnapshots.push({
          name: fileName,
          status: "error",
          toolCount: 0,
          deferredToolCount: 0,
          tools: [],
          error: sanitized,
        });
        continue;
      } finally {
        process.exit = originalProcessExit;
      }

      const fileToolSummaries = [];
      for (const toolDef of capturedToolDefs) {
        const rawName = typeof toolDef?.name === "string" ? toolDef.name.trim() : "";
        if (!rawName || typeof toolDef?.execute !== "function") {
          continue;
        }
        if (reservedTools.has(rawName)) {
          console.warn(`[awp-extensions] Refusing to override built-in tool "${rawName}" from "${fileName}".`);
          continue;
        }
        if (mcpToolNames.has(rawName)) {
          console.warn(`[awp-extensions] Skipping tool "${rawName}" from "${fileName}" because it collides with an MCP tool.`);
          continue;
        }
        if (seenToolNames.has(rawName)) {
          console.warn(`[awp-extensions] Skipping duplicate tool "${rawName}" from "${fileName}".`);
          continue;
        }

        seenToolNames.add(rawName);
        const description =
          typeof toolDef.description === "string" && toolDef.description.trim()
            ? toolDef.description.trim()
            : `Extension tool ${rawName} from ${fileName}`;
        const label =
          typeof toolDef.label === "string" && toolDef.label.trim()
            ? toolDef.label.trim()
            : rawName;
        const parameters = normalizeExtensionToolSchema(toolDef.parameters);
        const isDeferred = deferTools;

        const registeredTool = defineTool({
          name: rawName,
          label,
          description,
          parameters,
          ...(typeof toolDef.prepareArguments === "function"
            ? { prepareArguments: (args) => toolDef.prepareArguments(args) }
            : {}),
          ...(toolDef.executionMode === "sequential" || toolDef.executionMode === "parallel"
            ? { executionMode: toolDef.executionMode }
            : {}),
          replay: "unsafe",
          ...(isDeferred ? { deferred: true } : {}),
          async execute(args, api, context) {
            let cwd = process.cwd();
            try {
              const agent = await api?.agent?.(context);
              if (typeof agent?.cwd === "string" && agent.cwd.trim()) {
                cwd = agent.cwd.trim();
              } else if (typeof api?.env?.cwd === "string" && api.env.cwd.trim()) {
                cwd = api.env.cwd.trim();
              }
            } catch {
              // Fall back to process.cwd().
            }

            const callId =
              typeof api?.callId === "string" && api.callId
                ? api.callId
                : randomUUID();
            const onUpdate = (partial) => {
              if (!partial || typeof partial !== "object") return;
              if (partial.details !== undefined && typeof api?.details === "function") {
                void api.details(sanitizeJsonDetails(partial.details), context).catch(() => {});
              }
            };
            const execCtx = {
              cwd,
              hasUI: false,
            };

            try {
              const rawResult = await toolDef.execute(
                callId,
                args && typeof args === "object" ? args : {},
                context?.abortSignal,
                onUpdate,
                execCtx,
              );
              return adaptExtensionToolResult(rawResult);
            } catch (err) {
              const msg = sanitizeMcpError(err);
              return {
                output: [{ type: "text", text: `Extension tool [${rawName}] error: ${msg}` }],
                isError: true,
              };
            }
          },
        });

        registeredTools.push(registeredTool);
        fileToolSummaries.push({
          name: rawName,
          description,
          replay: "unsafe",
          deferred: isDeferred,
        });
      }

      extensionSnapshots.push({
        name: fileName,
        status: "loaded",
        toolCount: fileToolSummaries.length,
        deferredToolCount: fileToolSummaries.filter((t) => t.deferred).length,
        tools: fileToolSummaries,
      });
    }

    return getExtensionsStatus();
  }

  function buildExtension() {
    return defineExtension({
      name: "awp-extensions",
      tools: [...registeredTools],
    });
  }

  function getExtensionsStatus() {
    const loadedCount = extensionSnapshots.filter((ext) => ext.status === "loaded").length;
    const deferredToolCount = registeredTools.filter((t) => t.deferred === true).length;
    return {
      disabled: lastDisabled,
      extensionCount: loadedCount,
      toolCount: registeredTools.length,
      deferredToolCount,
      extensions: extensionSnapshots.map((ext) => ({
        ...ext,
        tools: ext.tools.map((t) => ({ ...t })),
      })),
    };
  }

  return {
    reload,
    buildExtension,
    getExtensionsStatus,
  };
}
