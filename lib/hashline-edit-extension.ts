import { defineTool, type InlineExtension } from "@earendil-works/pi-coding-agent";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Type } from "typebox";
import {
  applyHashlinePatch,
  computeFileSnapshotTag,
  computeLineHash,
  HASHLINE_COMPACT_GUIDE,
  normalizeToLF,
  splitAddressableLines,
  stripBom,
  type HashlineFileIO,
} from "./hashline-core";
import { readOmpFeaturesConfig } from "./omp-features-config";

export const HASHLINE_EDIT_EXTENSION_NAME = "pi-web-omp-hashline-edit";
const MAX_TAGGABLE_FILE_BYTES = 512 * 1024;

export interface CreateHashlineEditExtensionOptions {
  agentDir?: string;
  cwd: string;
}

const HashlineEditParamsSchema = Type.Object({
  patch: Type.String({
    description: "Hashline patch text containing [PATH#TAG] sections and PUT/CUT/REM/MV operations.",
  }),
});

function resolveSafePath(cwd: string, targetPath: string): string {
  const cleaned = targetPath.startsWith("@") ? targetPath.slice(1) : targetPath;
  return path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(cwd, cleaned);
}

export function createNodeHashlineIO(cwd: string): HashlineFileIO {
  return {
    resolvePath: (p) => resolveSafePath(cwd, p),
    readFile: async (absPath) => {
      try {
        return await readFile(absPath, "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
        throw err;
      }
    },
    writeFile: async (absPath, content) => {
      await mkdir(path.dirname(absPath), { recursive: true });
      await writeFile(absPath, content, "utf8");
    },
    deleteFile: async (absPath) => {
      await unlink(absPath);
    },
    moveFile: async (srcPath, destPath) => {
      await mkdir(path.dirname(destPath), { recursive: true });
      await rename(srcPath, destPath);
    },
  };
}

export function createHashlineEditExtension(options: CreateHashlineEditExtensionOptions): InlineExtension {
  return {
    name: HASHLINE_EDIT_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      // Annotate `read` outputs with real full-file [PATH#TAG] and per-line hashes when Hashline mode is enabled.
      pi.on("tool_result", async (event) => {
        const cfg = readOmpFeaturesConfig(options.agentDir);
        if (!cfg.hashlineEdit.enabled) return;
        if (event.toolName !== "read" || event.isError) return;
        const inputPath = typeof event.input?.path === "string" ? event.input.path : "";
        if (!inputPath || inputPath.includes("://")) return;
        if (event.content.some((b) => b.type !== "text")) return;

        try {
          const absPath = resolveSafePath(options.cwd, inputPath);
          const fileStat = await stat(absPath);
          if (!fileStat.isFile() || fileStat.size > MAX_TAGGABLE_FILE_BYTES) return;
          const diskContent = await readFile(absPath, "utf8");
          if (diskContent.includes("\u0000")) return;

          const tag = computeFileSnapshotTag(diskContent);
          const { text } = stripBom(diskContent);
          const allLines = splitAddressableLines(normalizeToLF(text));

          const startOffset = typeof event.input?.offset === "number" && event.input.offset >= 1
            ? Math.trunc(event.input.offset)
            : 1;
          const limit = typeof event.input?.limit === "number" && event.input.limit >= 0
            ? Math.trunc(event.input.limit)
            : allLines.length;
          const sliceEnd = Math.min(allLines.length, startOffset - 1 + Math.min(limit, 500));

          const out: string[] = [`[${inputPath}#${tag}]`];
          for (let idx = startOffset - 1; idx < sliceEnd; idx += 1) {
            const lineText = allLines[idx]!;
            out.push(`${idx + 1}#${computeLineHash(lineText)}:${lineText}`);
          }
          if (sliceEnd < allLines.length) {
            out.push(`[Showing lines ${startOffset}-${sliceEnd} of ${allLines.length}. Use offset=${sliceEnd + 1} for more.]`);
          }
          return {
            content: [{ type: "text" as const, text: out.join("\n") }],
          };
        } catch {
          return;
        }
      });

      pi.registerTool(defineTool({
        name: "hashline_edit",
        label: "Hashline Edit",
        description: `Edit or create files using optimistic line-hash anchors ([PATH#TAG], PUT/CUT/REM/MV). Rejects stale edits when file content changed on disk.\n\n${HASHLINE_COMPACT_GUIDE}`,
        promptSnippet: "Edit files with optimistic [PATH#TAG] line-hash anchors",
        parameters: HashlineEditParamsSchema,
        async execute(
          _toolCallId,
          params,
        ): Promise<{ content: Array<{ type: "text"; text: string }>; details: { disabled: boolean }; isError?: boolean }> {
          const cfg = readOmpFeaturesConfig(options.agentDir);
          if (!cfg.hashlineEdit.enabled) {
            return {
              content: [{
                type: "text",
                text: "hashline_edit 当前未在设置中启用（可在设置 -> 增强能力中开启）。请继续使用常规 edit/write 工具。",
              }],
              details: { disabled: true },
              isError: true,
            };
          }
          const io = createNodeHashlineIO(options.cwd);
          const applied = await applyHashlinePatch(params.patch, io);
          const lines: string[] = [];
          if (applied.appliedFiles.length > 0) {
            const tags = applied.appliedFiles
              .map((f) => `${f}#${applied.newTags[f] ?? "DONE"}`)
              .join(", ");
            lines.push(`Updated: ${tags}`);
          }
          if (applied.deletedFiles.length > 0) {
            lines.push(`Deleted: ${applied.deletedFiles.join(", ")}`);
          }
          if (applied.movedFiles.length > 0) {
            lines.push(`Moved: ${applied.movedFiles.map((m) => `${m.from} -> ${m.to}`).join(", ")}`);
          }
          return {
            content: [{ type: "text", text: lines.join("\n") || "No changes applied." }],
            details: { disabled: false, ...applied },
          };
        },
      }));
    },
  };
}
