import { isToolCallEventType, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { applyHashlinePatch } from "./hashline-core";
import { readOmpFeaturesConfig } from "./omp-features-config";
import {
  buildCompactUnifiedDiff,
  createStagedEditProposal,
  hashFileContent,
  waitForStagedEditDecision,
  type StagedEditFileChange,
  type StagedEditProposal,
} from "./staged-edit-store";

export const STAGED_EDIT_EXTENSION_NAME = "pi-web-omp-staged-edit";

export interface CreateStagedEditExtensionOptions {
  agentDir?: string;
  sessionId: string | (() => string);
  cwd: string;
  onStagedProposal?: (proposal: StagedEditProposal) => void;
  onStagedResolved?: (proposal: StagedEditProposal) => void;
}

function resolveTarget(cwd: string, rawPath: string): { absPath: string; displayPath: string } {
  const cleaned = rawPath.startsWith("@") ? rawPath.slice(1) : rawPath;
  const absPath = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(cwd, cleaned);
  const displayPath = path.relative(cwd, absPath).replaceAll("\\", "/") || cleaned;
  return { absPath, displayPath };
}

async function readDiskOptional(absPath: string): Promise<string | null> {
  try {
    return await readFile(absPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw err;
  }
}

async function computePreviewFiles(
  cwd: string,
  toolName: string,
  input: Record<string, unknown>,
): Promise<StagedEditFileChange[] | null> {
  if (toolName === "write") {
    const rawPath = typeof input.path === "string" ? input.path : "";
    const afterContent = typeof input.content === "string" ? input.content : "";
    if (!rawPath) return null;
    const { absPath, displayPath } = resolveTarget(cwd, rawPath);
    const before = await readDiskOptional(absPath);
    return [{
      path: absPath,
      displayPath,
      originalHash: before === null ? null : hashFileContent(before),
      beforeContent: before ?? "",
      afterContent,
      unifiedDiff: buildCompactUnifiedDiff(displayPath, before ?? "", afterContent),
      isNew: before === null,
      isDelete: false,
    }];
  }

  if (toolName === "edit") {
    const rawPath = typeof input.path === "string" ? input.path : "";
    if (!rawPath) return null;
    const { absPath, displayPath } = resolveTarget(cwd, rawPath);
    const before = await readDiskOptional(absPath);
    if (before === null) return null;

    let after = before;
    const edits = Array.isArray(input.edits)
      ? input.edits
      : (typeof input.oldText === "string" && typeof input.newText === "string"
          ? [{ oldText: input.oldText, newText: input.newText }]
          : []);
    if (edits.length === 0) return null;

    for (const item of edits) {
      if (!item || typeof item !== "object") return null;
      const oldText = (item as { oldText?: unknown }).oldText;
      const newText = (item as { newText?: unknown }).newText;
      if (typeof oldText !== "string" || typeof newText !== "string") return null;
      const idx = after.indexOf(oldText);
      if (idx === -1) return null; // Let native `edit` return its normal mismatch error
      after = `${after.slice(0, idx)}${newText}${after.slice(idx + oldText.length)}`;
    }
    return [{
      path: absPath,
      displayPath,
      originalHash: hashFileContent(before),
      beforeContent: before,
      afterContent: after,
      unifiedDiff: buildCompactUnifiedDiff(displayPath, before, after),
      isNew: false,
      isDelete: false,
    }];
  }

  if (toolName === "hashline_edit") {
    const patch = typeof input.patch === "string" ? input.patch : "";
    if (!patch.trim()) return null;

    const beforeMap = new Map<string, string | null>();
    const changes: StagedEditFileChange[] = [];
    const readOnce = async (absPath: string) => {
      if (beforeMap.has(absPath)) return beforeMap.get(absPath)!;
      const content = await readDiskOptional(absPath);
      beforeMap.set(absPath, content);
      return content;
    };

    try {
      await applyHashlinePatch(patch, {
        resolvePath: (p) => resolveTarget(cwd, p).absPath,
        readFile: readOnce,
        writeFile: async (absPath, afterContent) => {
          const before = await readOnce(absPath);
          const displayPath = path.relative(cwd, absPath).replaceAll("\\", "/") || absPath;
          changes.push({
            path: absPath,
            displayPath,
            originalHash: before === null ? null : hashFileContent(before),
            beforeContent: before ?? "",
            afterContent,
            unifiedDiff: buildCompactUnifiedDiff(displayPath, before ?? "", afterContent),
            isNew: before === null,
            isDelete: false,
          });
        },
        deleteFile: async (absPath) => {
          const before = await readOnce(absPath);
          const displayPath = path.relative(cwd, absPath).replaceAll("\\", "/") || absPath;
          changes.push({
            path: absPath,
            displayPath,
            originalHash: before === null ? null : hashFileContent(before),
            beforeContent: before ?? "",
            afterContent: "",
            unifiedDiff: buildCompactUnifiedDiff(displayPath, before ?? "", ""),
            isNew: false,
            isDelete: true,
          });
        },
        moveFile: async (srcAbsPath, destAbsPath) => {
          const srcDisplay = path.relative(cwd, srcAbsPath) || srcAbsPath;
          const destDisplay = path.relative(cwd, destAbsPath) || destAbsPath;
          const beforeSrc = await readOnce(srcAbsPath);
          const beforeDest = await readOnce(destAbsPath);
          const movedContent = beforeSrc ?? "";
          if (!changes.some((c) => c.path === srcAbsPath)) {
            changes.push({
              path: srcAbsPath,
              displayPath: srcDisplay,
              originalHash: beforeSrc === null ? null : hashFileContent(beforeSrc),
              beforeContent: beforeSrc ?? "",
              afterContent: "",
              unifiedDiff: buildCompactUnifiedDiff(srcDisplay, beforeSrc ?? "", ""),
              isNew: false,
              isDelete: true,
            });
          }
          changes.push({
            path: destAbsPath,
            displayPath: destDisplay,
            originalHash: beforeDest === null ? null : hashFileContent(beforeDest),
            beforeContent: beforeDest ?? "",
            afterContent: movedContent,
            unifiedDiff: buildCompactUnifiedDiff(destDisplay, beforeDest ?? "", movedContent),
            isNew: beforeDest === null,
            isDelete: false,
          });
        },
      });
    } catch {
      return null; // Let native hashline_edit return exact conflict/parse error
    }
    return changes.length > 0 ? changes : null;
  }

  return null;
}

export function createStagedEditExtension(options: CreateStagedEditExtensionOptions): InlineExtension {
  return {
    name: STAGED_EDIT_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      let sessionOverride: boolean | null = null;

      const isEnabled = () => {
        if (sessionOverride !== null) return sessionOverride;
        return readOmpFeaturesConfig(options.agentDir).stagedEdits.enabled;
      };

      pi.registerCommand("staged", {
        description: "Toggle staged diff approval before writing files (/staged on|off|status)",
        handler: async (args, ctx) => {
          const arg = args.trim().toLowerCase();
          if (arg === "on") {
            sessionOverride = true;
            ctx.ui.notify("已在本会话开启暂存 Diff 卡片审批流", "info");
          } else if (arg === "off") {
            sessionOverride = false;
            ctx.ui.notify("已在本会话关闭暂存 Diff 卡片审批流", "info");
          } else {
            ctx.ui.notify(`暂存 Diff 审批: ${isEnabled() ? "开启" : "关闭"}`, "info");
          }
        },
      });

      pi.on("tool_call", async (event, ctx) => {
        if (!isEnabled()) return;
        const toolName = event.toolName;
        if (toolName !== "write" && toolName !== "edit" && toolName !== "hashline_edit") return;
        const input = (event.input && typeof event.input === "object" ? event.input : {}) as Record<string, unknown>;
        if (isToolCallEventType("write", event) && typeof event.input.path === "string" && event.input.path.includes("://")) {
          return;
        }

        const effectiveCwd = options.cwd || ctx.cwd;
        const files = await computePreviewFiles(effectiveCwd, toolName, input);
        if (!files || files.length === 0) return;

        if (!ctx.hasUI) {
          return {
            block: true,
            reason: "已开启暂存预览确认流，但当前无交互端可确认变更，已安全拦截写入。",
          };
        }

        const fileNames = files.map((f) => f.displayPath).join(", ");
        const resolvedSessionId = typeof options.sessionId === "function" ? options.sessionId() : options.sessionId;
        const proposal = createStagedEditProposal({
          sessionId: resolvedSessionId,
          cwd: effectiveCwd,
          toolName,
          summary: `${toolName}: ${fileNames}`,
          files,
        });

        options.onStagedProposal?.(proposal);
        const resolution = await waitForStagedEditDecision(proposal.id, ctx.signal);
        options.onStagedResolved?.(resolution.proposal);

        if (resolution.status === "accepted") {
          // Allow the underlying edit/write/hashline_edit tool to execute cleanly on disk.
          return;
        }
        return {
          block: true,
          reason: resolution.error || "暂存变更未通过确认，未修改磁盘文件。",
        };
      });
    },
  };
}
