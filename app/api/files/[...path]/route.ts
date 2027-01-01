import { NextRequest, NextResponse } from "next/server";
import { registerFileWatch } from "@/lib/file-watch-registry";
import { pageStreamLabel, registerPageStream } from "@/lib/page-stream-registry";
import fs from "fs";
import path from "path";
import {
  getAllowedFileRootsForRequest,
  isExistingFilePathAllowed,
  isFilePathAllowed,
} from "@/lib/file-access";
import {
  DOCX_PREVIEW_MAX_BYTES,
  IMAGE_PREVIEW_MAX_BYTES,
  documentPreviewKind,
  getAudioMime,
  getDocumentMime,
  getFileExt,
  getImageMime,
  getVideoMime,
} from "@/lib/file-types";
import { resolveDirentIsDirectory } from "@/lib/file-dirent";
import { isFilePathReferencedBySession } from "@/lib/session-file-references";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { resolveRequestWebUser } from "@/lib/web-users";
import { canUserAccessSession } from "@/lib/web-session-access";
import {
  inspectUploadTargets,
  parseUploadConflictStrategy,
  replaceUploadFile,
  validateUploadFileNames,
  validateUploadPaths,
} from "@/lib/file-upload";
import { errorMessage } from "@/lib/errors";
import { createDirectory, deleteEntry, FileManageError, moveEntry, resolveManagedDirectory } from "@/lib/file-manage";
import { parseFormDataWithinLimit, RequestBodyTooLargeError } from "@/lib/bounded-form-data";
import { filePathFromApiSegments, samePath } from "@/lib/paths";
import { readTextPreviewChunk } from "@/lib/text-preview";
import { authorizeCodexOrRemoteWorkspaceRequest } from "@/lib/codex-workspace-access";
import { handleCodexFileGET, handleCodexFilePOST, resolveCodexWorkspaceConnectionId, shouldUseCodexWorkspace } from "@/lib/execution-engines/codex-files";

const IGNORED_NAMES = new Set([
  "node_modules", ".git", ".next", "dist", "build", "__pycache__",
  ".turbo", ".cache", "coverage", ".pytest_cache", ".mypy_cache",
  "target", "vendor", ".DS_Store", ".git",
]);

const IGNORED_SUFFIXES = [".pyc"];

const FILE_REQUEST_TYPES = ["list", "read", "download", "meta", "preview", "watch", "watch-meta"] as const;
type FileRequestType = typeof FILE_REQUEST_TYPES[number];
const FILE_REQUEST_TYPE_SET = new Set<string>(FILE_REQUEST_TYPES);
const MAX_UPLOAD_FILE_BYTES = 25 * 1024 * 1024;
const MAX_UPLOAD_TOTAL_BYTES = 100 * 1024 * 1024;
// Multipart boundaries and headers are not file bytes, but must be bounded too.
const MAX_UPLOAD_REQUEST_BYTES = MAX_UPLOAD_TOTAL_BYTES + 1024 * 1024;

const EXT_TO_LANGUAGE: Record<string, string> = {
  ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript",
  mjs: "javascript", cjs: "javascript", py: "python", rb: "ruby",
  go: "go", rs: "rust", java: "java", kt: "kotlin", swift: "swift",
  c: "c", cpp: "cpp", h: "c", hpp: "cpp", cs: "csharp",
  html: "html", htm: "html", css: "css", scss: "css", less: "css",
  json: "json", jsonl: "json", yaml: "yaml", yml: "yaml",
  toml: "toml", xml: "xml", md: "markdown", mdx: "markdown",
  sh: "bash", bash: "bash", zsh: "bash", fish: "bash",
  sql: "sql", graphql: "graphql", gql: "graphql",
  dockerfile: "dockerfile", tf: "hcl", hcl: "hcl",
  env: "bash", gitignore: "bash", txt: "text",
  pdf: "pdf", docx: "word",
};

function getLanguage(filePath: string): string {
  const base = path.basename(filePath).toLowerCase();
  // Special full-name matches
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === ".env" || base.startsWith(".env.")) return "bash";
  if (base === "makefile" || base === "gnumakefile") return "makefile";
  const ext = base.split(".").pop() ?? "";
  return EXT_TO_LANGUAGE[ext] ?? "text";
}

function parseFileRequestType(value: string): FileRequestType | null {
  return FILE_REQUEST_TYPE_SET.has(value) ? (value as FileRequestType) : null;
}

function mapFilesystemErrnoResponse(error: unknown): NextResponse | null {
  const errCode = (error as NodeJS.ErrnoException | null)?.code;
  if (errCode === "ENOENT" || errCode === "ENOTDIR") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (errCode === "EACCES" || errCode === "EPERM") {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  if (errCode === "EISDIR") {
    return NextResponse.json({ error: "Not a file" }, { status: 400 });
  }
  return null;
}

async function getUploadDirectory(request: NextRequest, segments: string[]): Promise<
  { directory: string } | { response: NextResponse }
> {
  try {
    return { directory: resolveManagedDirectory(filePathFromApiSegments(segments), await getAllowedFileRootsForRequest(request)) };
  } catch (error) {
    if (error instanceof FileManageError) {
      return { response: NextResponse.json({ error: error.message }, { status: error.status }) };
    }
    throw error;
  }
}

const MANAGE_TYPES = new Set(["mkdir", "move", "delete"]);

async function manageEntry(request: NextRequest, segments: string[], type: string): Promise<NextResponse> {
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  const body = await request.json().catch(() => null) as { name?: unknown; destination?: unknown } | null;
  const target = filePathFromApiSegments(segments);
  const roots = await getAllowedFileRootsForRequest(request);
  try {
    if (type === "mkdir") {
      return NextResponse.json({ path: await createDirectory(target, body?.name, roots) });
    }
    if (type === "move") {
      if (typeof body?.destination !== "string" || !body.destination) {
        return NextResponse.json({ error: "destination must be a folder path" }, { status: 400 });
      }
      return NextResponse.json({ path: await moveEntry(target, body.destination, body.name, roots) });
    }
    await deleteEntry(target, roots);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof FileManageError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}

function parseUploadFileNames(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return null;
  return value;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }

  try {
    const { path: segments } = await params;
    const type = request.nextUrl.searchParams.get("type") ?? "upload";
    const sessionId = request.nextUrl.searchParams.get("sessionId");
    const requestedEngine = request.nextUrl.searchParams.get("engine") ?? request.nextUrl.searchParams.get("executionEngine");
    const rawConnectionId = request.nextUrl.searchParams.get("connectionId");
    if (rawConnectionId !== null && !rawConnectionId.trim()) return NextResponse.json({ error: "connectionId 无效" }, { status: 400 });
    const connectionId = resolveCodexWorkspaceConnectionId(sessionId, rawConnectionId);
    if (await shouldUseCodexWorkspace(sessionId, requestedEngine, connectionId)) {
      const targetFilePath = filePathFromApiSegments(segments);
      const denied = await authorizeCodexOrRemoteWorkspaceRequest(request, { targetPaths: [targetFilePath], sessionId });
      if (denied) return denied;
      return await handleCodexFilePOST(request, targetFilePath, connectionId);
    }
    if (MANAGE_TYPES.has(type)) return manageEntry(request, segments, type);
    const uploadDirectory = await getUploadDirectory(request, segments);
    if ("response" in uploadDirectory) return uploadDirectory.response;
    const { directory } = uploadDirectory;

    if (type === "upload-check") {
      const body = await request.json().catch(() => null) as { fileNames?: unknown; paths?: unknown } | null;
      const paths = parseUploadFileNames(body?.paths);
      if (paths) {
        const pathError = validateUploadPaths(paths);
        if (pathError) {
          return NextResponse.json({ error: pathError }, { status: 400 });
        }
        return NextResponse.json(inspectUploadTargets(directory, paths));
      }
      const fileNames = parseUploadFileNames(body?.fileNames);
      if (!fileNames) {
        return NextResponse.json({ error: "fileNames must be an array of strings" }, { status: 400 });
      }
      const validationError = validateUploadFileNames(fileNames);
      if (validationError) {
        return NextResponse.json({ error: validationError }, { status: 400 });
      }
      return NextResponse.json(inspectUploadTargets(directory, fileNames));
    }

    if (type !== "upload") {
      return NextResponse.json({ error: "Invalid upload request type" }, { status: 400 });
    }

    const strategy = parseUploadConflictStrategy(request.nextUrl.searchParams.get("conflict"));
    if (!strategy) {
      return NextResponse.json({ error: "Invalid conflict strategy" }, { status: 400 });
    }

    let formData: FormData;
    try {
      formData = await parseFormDataWithinLimit(request, MAX_UPLOAD_REQUEST_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return NextResponse.json({ error: "Uploads must total 100MB or less" }, { status: 413 });
      }
      throw error;
    }
    const files = formData.getAll("files").filter((entry): entry is File => typeof entry !== "string");
    if (files.some((file) => file.size > MAX_UPLOAD_FILE_BYTES)) {
      return NextResponse.json({ error: "Each upload must be 25MB or smaller" }, { status: 413 });
    }
    if (files.reduce((total, file) => total + file.size, 0) > MAX_UPLOAD_TOTAL_BYTES) {
      return NextResponse.json({ error: "Uploads must total 100MB or less" }, { status: 413 });
    }
    const fileNames = files.map((file) => file.name);
    const validationError = validateUploadFileNames(fileNames);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    const inspection = inspectUploadTargets(directory, fileNames);
    if (strategy === "error" && inspection.conflicts.length > 0) {
      return NextResponse.json({
        error: "One or more files already exist",
        conflicts: inspection.conflicts,
        nonReplaceable: inspection.nonReplaceable,
      }, { status: 409 });
    }

    const conflictSet = new Set(inspection.conflicts);
    const nonReplaceableSet = new Set(inspection.nonReplaceable);
    const uploaded: string[] = [];
    const skipped: string[] = [];
    const errors: Array<{ name: string; error: string }> = [];

    for (const file of files) {
      const destination = path.join(directory, file.name);
      if (conflictSet.has(file.name) && strategy === "skip") {
        skipped.push(file.name);
        continue;
      }
      if (conflictSet.has(file.name) && nonReplaceableSet.has(file.name)) {
        errors.push({ name: file.name, error: "Cannot replace a directory or symbolic link" });
        continue;
      }

      let bytes: Buffer;
      try {
        bytes = Buffer.from(await file.arrayBuffer());
      } catch (error) {
        errors.push({ name: file.name, error: error instanceof Error ? error.message : String(error) });
        continue;
      }

      try {
        if (conflictSet.has(file.name)) {
          replaceUploadFile(destination, bytes);
        } else {
          fs.writeFileSync(destination, bytes, { flag: "wx" });
        }
        uploaded.push(file.name);
      } catch (error) {
        errors.push({ name: file.name, error: error instanceof Error ? error.message : String(error) });
      }
    }

    return NextResponse.json(
      { uploaded, skipped, errors },
      { status: errors.length > 0 ? 207 : 200 },
    );
  } catch (error) {
    if (error instanceof RangeError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

function createFileBodyStream(filePath: string, range?: { start: number; end: number }): ReadableStream<Uint8Array> {
  const fileStream = fs.createReadStream(filePath, range);
  let closed = false;

  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        fileStream.on("data", (chunk: Buffer) => {
          if (closed) return;
          try {
            controller.enqueue(new Uint8Array(chunk));
            if ((controller.desiredSize ?? 0) <= 0) {
              fileStream.pause();
            }
          } catch {
            closed = true;
            fileStream.destroy();
          }
        });
        fileStream.once("end", () => {
          if (closed) return;
          closed = true;
          try {
            controller.close();
          } catch {
            // The browser may cancel media probes before the file stream ends.
          }
        });
        fileStream.once("error", (error) => {
          if (closed) return;
          closed = true;
          try {
            controller.error(error);
          } catch {
            // The response was already abandoned by the client.
          }
        });
      },
      pull() {
        if (!closed) {
          fileStream.resume();
        }
      },
      cancel() {
        closed = true;
        fileStream.destroy();
      },
    },
    {
      highWaterMark: 256 * 1024,
      size: (chunk) => chunk.byteLength,
    },
  );
}

function encodeHeaderValue(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) =>
    `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function getContentDisposition(filePath: string, asDownload = false): string {
  const disposition = asDownload ? "attachment" : "inline";
  const fileName = path.basename(filePath);
  const fallback = fileName.replace(/[^\x20-\x7E]|["\\;\r\n]/g, "_") || "download";
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeHeaderValue(fileName)}`;
}

function streamFile(filePath: string, stat: fs.Stats, contentType: string, rangeHeader: string | null, asDownload = false): Response {
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Cache-Control": "no-cache",
    "Accept-Ranges": "bytes",
    "Content-Disposition": getContentDisposition(filePath, asDownload),
    "X-Content-Type-Options": "nosniff",
  };
  // SVG is the only preview type a browser executes as a document. A
  // repo-controlled SVG navigated to directly (for example through a link in
  // a transcript) would otherwise run script in the Agent Web Plus origin, where it
  // can call any /api route. These headers only affect document rendering;
  // <img> preview embedding ignores them.
  if (contentType === "image/svg+xml") {
    headers["Content-Security-Policy"] =
      "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
    headers["Referrer-Policy"] = "no-referrer";
  }

  if (!rangeHeader) {
    return new Response(createFileBodyStream(filePath), {
      headers: {
        ...headers,
        "Content-Length": String(stat.size),
      },
    });
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
  if (!match) {
    return new Response(null, {
      status: 416,
      headers: {
        ...headers,
        "Content-Range": `bytes */${stat.size}`,
      },
    });
  }

  let start = match[1] ? Number(match[1]) : 0;
  let end = match[2] ? Number(match[2]) : stat.size - 1;
  if (!match[1] && match[2]) {
    const suffixLength = Number(match[2]);
    start = Math.max(stat.size - suffixLength, 0);
    end = stat.size - 1;
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= stat.size) {
    return new Response(null, {
      status: 416,
      headers: {
        ...headers,
        "Content-Range": `bytes */${stat.size}`,
      },
    });
  }

  end = Math.min(end, stat.size - 1);
  const chunkSize = end - start + 1;
  return new Response(createFileBodyStream(filePath, { start, end }), {
    status: 206,
    headers: {
      ...headers,
      "Content-Length": String(chunkSize),
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
    },
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function wrapDocxPreviewHtml(bodyHtml: string, fileName: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light; }
  html, body { margin: 0; min-height: 100%; background: #eef1f5; color: #171717; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; padding: 28px; }
  main {
    box-sizing: border-box;
    max-width: 840px;
    min-height: calc(100vh - 56px);
    margin: 0 auto;
    padding: 56px 64px;
    background: #fff;
    box-shadow: 0 8px 28px rgba(15, 23, 42, 0.14);
  }
  .file-title {
    margin: 0 0 28px;
    padding-bottom: 10px;
    border-bottom: 1px solid #e5e7eb;
    color: #6b7280;
    font: 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    word-break: break-word;
  }
  h1, h2, h3, h4, h5, h6 { line-height: 1.3; margin: 1.1em 0 0.45em; color: #111827; }
  p { margin: 0.65em 0; line-height: 1.7; }
  table { border-collapse: collapse; max-width: 100%; margin: 1em 0; }
  th, td { border: 1px solid #d1d5db; padding: 6px 9px; vertical-align: top; }
  img { max-width: 100%; height: auto; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; }
  a { color: #2563eb; }
  @media (max-width: 720px) {
    body { padding: 0; background: #fff; }
    main { min-height: 100vh; padding: 28px 22px; box-shadow: none; }
  }
</style>
</head>
<body>
<main>
<div class="file-title">${escapeHtml(fileName)}</div>
${bodyHtml}
</main>
</body>
</html>`;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> }
) {
  try {
    const { path: segments } = await params;
    const filePath = filePathFromApiSegments(segments);
    const rawType = request.nextUrl.searchParams.get("type") ?? "list";
    const type = parseFileRequestType(rawType);
    if (!type) {
      return NextResponse.json({ error: "Invalid file request type" }, { status: 400 });
    }
    const sessionId = request.nextUrl.searchParams.get("sessionId");
    const requestedEngine = request.nextUrl.searchParams.get("engine") ?? request.nextUrl.searchParams.get("executionEngine");
    const rawConnectionId = request.nextUrl.searchParams.get("connectionId");
    if (rawConnectionId !== null && !rawConnectionId.trim()) return NextResponse.json({ error: "connectionId 无效" }, { status: 400 });
    const connectionId = resolveCodexWorkspaceConnectionId(sessionId, rawConnectionId);
    if (await shouldUseCodexWorkspace(sessionId, requestedEngine, connectionId)) {
      const denied = await authorizeCodexOrRemoteWorkspaceRequest(request, { targetPaths: [filePath], sessionId });
      if (denied) return denied;
      return await handleCodexFileGET(request, type, filePath, connectionId);
    }

    const webUser = resolveRequestWebUser(request);
    const allowedRoots = await getAllowedFileRootsForRequest(request);
    const allowedByRoot = isFilePathAllowed(filePath, allowedRoots);
    const sessionAccessOk = sessionId
      ? await canUserAccessSession(sessionId, webUser)
      : webUser?.role !== "member";
    const allowedBySessionReference =
      !allowedByRoot &&
      webUser?.role !== "member" &&
      type !== "list" &&
      sessionAccessOk &&
      await isFilePathReferencedBySession(filePath, sessionId);
    if (!allowedByRoot && !allowedBySessionReference) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    let stat: fs.Stats | undefined;
    try {
      stat = fs.statSync(filePath);
    } catch {
      if (type !== "watch") {
        if (type !== "watch-meta") {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
        }
      }
    }

    const existingAuthorizationPath = stat ? filePath : path.dirname(filePath);
    if (
      !allowedBySessionReference
      && !isExistingFilePathAllowed(existingAuthorizationPath, allowedRoots)
    ) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    if (type === "read") {
      if (!stat?.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      const imageMime = getImageMime(filePath);
      if (imageMime) {
        if (stat.size > IMAGE_PREVIEW_MAX_BYTES) {
          return NextResponse.json({ error: "Image too large (>10MB)" }, { status: 413 });
        }
        return streamFile(filePath, stat, imageMime, request.headers.get("range"));
      }
      const audioMime = getAudioMime(filePath);
      if (audioMime) {
        return streamFile(filePath, stat, audioMime, request.headers.get("range"));
      }
      const videoMime = getVideoMime(filePath);
      if (videoMime) {
        return streamFile(filePath, stat, videoMime, request.headers.get("range"));
      }
      const documentMime = getDocumentMime(filePath);
      if (documentMime) {
        return streamFile(filePath, stat, documentMime, request.headers.get("range"));
      }
      const rawOffset = request.nextUrl.searchParams.get("offset");
      if (rawOffset !== null && !/^\d+$/.test(rawOffset)) {
        return NextResponse.json({ error: "Invalid text preview offset" }, { status: 400 });
      }
      const offset = Number(rawOffset ?? 0);
      if (!Number.isSafeInteger(offset) || offset > stat.size) {
        return NextResponse.json({ error: "Invalid text preview offset" }, { status: 400 });
      }
      const chunk = readTextPreviewChunk(filePath, stat.size, offset);
      const language = getLanguage(filePath);
      return NextResponse.json({ ...chunk, language, size: stat.size });
    }

    if (type === "download") {
      if (!stat?.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      const mime = getImageMime(filePath) || getAudioMime(filePath) || getVideoMime(filePath) || getDocumentMime(filePath) || "application/octet-stream";
      return streamFile(filePath, stat, mime, request.headers.get("range"), true);
    }

    if (type === "watch-meta") {
      if (!stat) {
        return NextResponse.json({
          exists: false,
          size: 0,
          mtimeMs: 0,
          ctimeMs: 0,
          ino: 0,
        }, { status: 404 });
      }
      if (!stat.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      return NextResponse.json({
        exists: true,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
        ino: stat.ino,
      });
    }

    if (type === "meta") {
      if (!stat?.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      const imageMime = getImageMime(filePath);
      const audioMime = getAudioMime(filePath);
      const videoMime = getVideoMime(filePath);
      const documentMime = getDocumentMime(filePath);
      return NextResponse.json({
        size: stat.size,
        language: getLanguage(filePath),
        mime: imageMime || audioMime || videoMime || documentMime || "text/plain",
        previewKind: documentPreviewKind(filePath),
        version: `${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}:${stat.size}`,
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
        ino: stat.ino,
      });
    }

    if (type === "preview") {
      if (!stat?.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      if (getFileExt(filePath) !== "docx") {
        return NextResponse.json({ error: "Preview not available for this file type" }, { status: 400 });
      }
      if (stat.size > DOCX_PREVIEW_MAX_BYTES) {
        return NextResponse.json({ error: "DOCX too large for preview (>10MB)" }, { status: 413 });
      }

      const mammoth = await import("mammoth");
      const result = await mammoth.convertToHtml(
        { path: filePath },
        {
          externalFileAccess: false,
          convertImage: mammoth.images.dataUri,
        }
      );
      const html = wrapDocxPreviewHtml(result.value, path.basename(filePath));
      return new Response(html, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache",
          "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    if (type === "watch") {
      if (stat && !stat.isFile()) {
        return NextResponse.json({ error: "Not a file" }, { status: 400 });
      }
      let watcher: fs.FSWatcher | null = null;
      let pollTimer: NodeJS.Timeout | null = null;
      let closed = false;
      let inFlight = false;
      let lastMtimeMs = stat?.mtimeMs ?? 0;
      let lastCtimeMs = stat?.ctimeMs ?? 0;
      let lastIno = stat?.ino ?? 0;
      let lastSize = stat?.size ?? 0;
      let lastExists = stat !== undefined;
      let abortHandler: (() => void) | null = null;
      let cleanupStream: (() => void) | null = null;

      const isResourceFallbackError = (err: unknown): boolean => {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        return code === "ENOSPC" || code === "EMFILE" || code === "ENOSYS" || code === "ENOTSUP";
      };

      const stream = new ReadableStream({
        start(controller) {
          const releaseWatch = registerFileWatch();
          const releasePage = registerPageStream(pageStreamLabel("file-watch", request));
          const cleanup = () => {
            if (closed) return;
            closed = true;
            releaseWatch();
            releasePage();
            if (pollTimer) {
              clearInterval(pollTimer);
              pollTimer = null;
            }
            if (watcher) {
              try { watcher.removeAllListeners(); } catch { /* ignore */ }
              try { watcher.close(); } catch { /* ignore */ }
              watcher = null;
            }
            if (abortHandler && request.signal) {
              try {
                request.signal.removeEventListener("abort", abortHandler);
              } catch { /* ignore */ }
              abortHandler = null;
            }
            try {
              controller.close();
            } catch {
              // client disconnected or already closed
            }
          };
          cleanupStream = cleanup;

          const send = (eventName: string, data: Record<string, unknown>) => {
            if (closed) return;
            const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
            try {
              controller.enqueue(new TextEncoder().encode(payload));
            } catch {
              cleanup();
            }
          };

          const checkChange = async () => {
            if (closed || inFlight) return;
            inFlight = true;
            try {
              const s = await fs.promises.stat(filePath);
              if (closed) return;
              // Some platforms emit watch events for file reads/attribute
              // access. Ignore those or the client's refresh read loops.
              if (
                lastExists
                && s.mtimeMs === lastMtimeMs
                && s.ctimeMs === lastCtimeMs
                && s.ino === lastIno
                && s.size === lastSize
              ) return;
              lastExists = true;
              lastMtimeMs = s.mtimeMs;
              lastCtimeMs = s.ctimeMs;
              lastIno = s.ino;
              lastSize = s.size;
              send("change", { mtime: s.mtime.toISOString(), size: s.size });
            } catch (err: unknown) {
              if (closed) return;
              const code = (err as NodeJS.ErrnoException | null)?.code;
              if (code === "ENOENT" || code === "ENOTDIR") {
                if (!lastExists) return;
                lastExists = false;
                send("change", { mtime: new Date().toISOString(), size: 0 });
                return;
              }
              send("error", { message: "Failed to watch file" });
              cleanup();
            } finally {
              inFlight = false;
            }
          };

          if (request.signal) {
            if (request.signal.aborted) {
              cleanup();
              return;
            }
            abortHandler = () => {
              cleanup();
            };
            request.signal.addEventListener("abort", abortHandler, { once: true });
          }

          try {
            const watchedDirectory = path.dirname(filePath);
            watcher = fs.watch(watchedDirectory, (_eventType, changedName) => {
              if (
                changedName != null
                && !samePath(path.join(watchedDirectory, changedName.toString()), filePath)
              ) return;
              void checkChange();
            });
            watcher.on("error", (err) => {
              try { watcher?.removeAllListeners(); } catch { /* ignore */ }
              try { watcher?.close(); } catch { /* ignore */ }
              watcher = null;
              if (isResourceFallbackError(err)) {
                startPolling(false);
              } else {
                cleanup();
              }
            });
            // The client snapshots only after this event, so emit it after the
            // watcher exists to avoid dropping changes between those steps.
            send("connected", { filePath, mode: "watch" });
          } catch (err) {
            if (isResourceFallbackError(err)) {
              startPolling(true);
            } else {
              send("error", { message: "Failed to watch file" });
              cleanup();
            }
          }

          function startPolling(isInitial: boolean) {
            if (closed || pollTimer) return;
            pollTimer = setInterval(() => {
              void checkChange();
            }, 1000);
            if (typeof pollTimer.unref === "function") {
              pollTimer.unref();
            }
            if (isInitial) {
              send("connected", { filePath, mode: "poll" });
            }
          }
        },
        cancel() {
          try {
            cleanupStream?.();
          } catch { /* ignore */ }
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    }

    // type === "list"
    if (!stat?.isDirectory()) {
      return NextResponse.json({ error: "Not a directory" }, { status: 400 });
    }

    // Avoid per-entry stat calls for normal files and directories. Symlinks and
    // filesystems without directory type information use the stat fallback.
    const dirents = fs.readdirSync(filePath, { withFileTypes: true });
    const entries = dirents
      .filter((d) => !IGNORED_NAMES.has(d.name) && !IGNORED_SUFFIXES.some((s) => d.name.endsWith(s)))
      .flatMap((d) => {
        const isDir = resolveDirentIsDirectory(d, path.join(filePath, d.name));
        return isDir === null
          ? []
          : [{ name: d.name, isDir, size: 0, modified: "" }];
      })
      .sort((a, b) => {
        // Dirs first, then files, both alphabetically
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    return NextResponse.json({ entries, path: filePath });
  } catch (error) {
    if (error instanceof RangeError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const errnoResponse = mapFilesystemErrnoResponse(error);
    if (errnoResponse) return errnoResponse;
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
