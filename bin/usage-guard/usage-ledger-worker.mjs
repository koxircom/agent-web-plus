import { createRequire as workerCreateRequire } from "node:module"; const require = workerCreateRequire(import.meta.url);
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});
var __commonJS = (cb, mod) => function __require2() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// lib/windows-private-config-store.cjs
var require_windows_private_config_store = __commonJS({
  "lib/windows-private-config-store.cjs"(exports, module) {
    "use strict";
    var { spawn: spawn2 } = __require("node:child_process");
    var { randomUUID } = __require("node:crypto");
    var { AsyncLocalStorage } = __require("node:async_hooks");
    var { StringDecoder } = __require("node:string_decoder");
    var fs4 = __require("node:fs");
    var path7 = __require("node:path");
    var CONFIG_FILES = /* @__PURE__ */ new Set(["execution-engines.json", "codex-connections.json", "acp-settings.json"]);
    var MAX_CONFIG_BYTES = 8 * 1024 * 1024;
    var HELPER_RELATIVE_PATH = path7.join("bin", "windows-private-config-store.ps1");
    var lockContext = new AsyncLocalStorage();
    var HELPER_REQUEST_TIMEOUT_MS = 3e4;
    var persistentHelper = null;
    var helperEpoch = 0;
    var transactionQueue = Promise.resolve();
    process.once("exit", () => {
      const helper = persistentHelper;
      if (helper && !helper.closed && helper.child.exitCode === null) {
        try {
          helper.child.kill();
        } catch {
        }
      }
    });
    function storageError(code, message) {
      const error = new Error(message);
      error.name = "WindowsPrivateConfigStoreError";
      error.code = code;
      return error;
    }
    function resolveRuntime() {
      if (process.platform !== "win32") {
        throw storageError("WINDOWS_ONLY", "Windows \u79C1\u5BC6\u914D\u7F6E\u5B58\u50A8\u53EA\u80FD\u5728 Windows \u4E0A\u4F7F\u7528");
      }
      const packageRoot = process.cwd();
      const helperPath = path7.resolve(packageRoot, HELPER_RELATIVE_PATH);
      if (!fs4.existsSync(helperPath)) {
        throw storageError("WINDOWS_CONFIG_HELPER_MISSING", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u7F3A\u5931\uFF0C\u5DF2\u62D2\u7EDD\u8BBF\u95EE\u914D\u7F6E");
      }
      const systemRoot = process.env.SystemRoot || "C:\\Windows";
      const powershellPath = path7.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      if (!fs4.existsSync(powershellPath)) {
        throw storageError("WINDOWS_CONFIG_HELPER_UNAVAILABLE", "Windows PowerShell 5.1 \u4E0D\u53EF\u7528\uFF0C\u5DF2\u62D2\u7EDD\u8BBF\u95EE\u914D\u7F6E");
      }
      return { packageRoot, helperPath, powershellPath };
    }
    function processArguments(helperPath) {
      return [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "RemoteSigned",
        "-File",
        helperPath
      ];
    }
    function parseHelperError(stderr, fallbackCode, fallbackMessage) {
      const match = /AWP_CONFIG_ERROR:([A-Z_]+):/.exec(stderr);
      if (match) {
        const code = match[1];
        const knownMessages = {
          CONFIG_DIRECTORY_MISSING: "\u914D\u7F6E\u76EE\u5F55\u4E0D\u5B58\u5728\uFF0C\u5DF2\u62D2\u7EDD\u8BBF\u95EE\u914D\u7F6E",
          CONFIG_NOT_REGULAR_FILE: "\u914D\u7F6E\u8DEF\u5F84\u7C7B\u578B\u4E0D\u6B63\u786E\uFF0C\u5DF2\u62D2\u7EDD\u8BBF\u95EE\u914D\u7F6E",
          CONFIG_SYMLINK: "\u914D\u7F6E\u8DEF\u5F84\u5305\u542B\u91CD\u89E3\u6790\u70B9\uFF0C\u5DF2\u62D2\u7EDD\u8BBF\u95EE\u914D\u7F6E",
          CONFIG_OWNER_MISMATCH: "\u914D\u7F6E\u6240\u6709\u8005\u4E0E\u5F53\u524D Windows \u7528\u6237\u4E0D\u4E00\u81F4",
          CONFIG_PERMISSIONS_TOO_WIDE: "\u914D\u7F6E ACL \u6388\u6743\u8303\u56F4\u8FC7\u5BBD\uFF0C\u5DF2\u62D2\u7EDD\u8BBF\u95EE\u914D\u7F6E",
          CONFIG_TOO_LARGE: "\u914D\u7F6E\u6587\u4EF6\u8D85\u8FC7\u5B89\u5168\u8BFB\u5199\u4E0A\u9650",
          CONFIG_WRITE_FAILED: "\u914D\u7F6E\u6570\u636E\u672A\u5B8C\u6574\u5199\u5165\uFF0C\u539F\u6587\u4EF6\u4FDD\u6301\u4E0D\u53D8",
          CONFIG_FLUSH_FAILED: "\u914D\u7F6E\u5185\u5BB9\u6301\u4E45\u5316\u5931\u8D25\uFF0C\u539F\u6587\u4EF6\u4FDD\u6301\u4E0D\u53D8",
          CONFIG_REPLACE_FAILED: "Windows \u539F\u5B50\u66FF\u6362\u914D\u7F6E\u6587\u4EF6\u5931\u8D25",
          COMMIT_RESULT_UNCERTAIN: "\u914D\u7F6E\u66FF\u6362\u7ED3\u679C\u5F85\u786E\u8BA4\uFF0C\u8BF7\u5148\u91CD\u65B0\u8BFB\u53D6\uFF0C\u4E0D\u8981\u81EA\u52A8\u91CD\u8BD5",
          LOCK_BUSY: "Windows \u914D\u7F6E\u9501\u7B49\u5F85\u8D85\u65F6",
          INVALID_STORAGE_PATH: "\u914D\u7F6E\u8DEF\u5F84\u4E0D\u53D7\u652F\u6301",
          SAFE_OPEN_UNAVAILABLE: "\u65E0\u6CD5\u5B89\u5168\u6838\u9A8C Windows \u914D\u7F6E\u6587\u4EF6"
        };
        return storageError(code, knownMessages[code] || "Windows \u79C1\u5BC6\u914D\u7F6E\u64CD\u4F5C\u5931\u8D25");
      }
      return storageError(fallbackCode, fallbackMessage);
    }
    function collectOutput(child) {
      const stderr = [];
      let stderrBytes = 0;
      child.stderr.on("data", (chunk) => {
        stderrBytes += chunk.length;
        if (stderrBytes < 65536) stderr.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
      });
      return {
        stderrText: () => Buffer.concat(stderr).toString("utf8")
      };
    }
    function normalizedAgentDir(agentDir) {
      if (typeof agentDir !== "string" || !agentDir.trim()) {
        throw storageError("INVALID_STORAGE_PATH", "\u914D\u7F6E\u76EE\u5F55\u4E0D\u53EF\u7528");
      }
      const resolved = path7.resolve(agentDir).replace(/[\\/]+$/, "");
      return process.platform === "win32" ? resolved.toLowerCase() : resolved;
    }
    function activeLockContext(agentDir) {
      const context = lockContext.getStore();
      if (!context) {
        throw storageError("WINDOWS_CONFIG_LOCK_REQUIRED", "\u79C1\u5BC6\u914D\u7F6E\u8BFB\u5199\u5FC5\u987B\u5728 Windows \u914D\u7F6E\u9501\u4E2D\u6267\u884C");
      }
      if (context.closed || context.ending || context.manager?.current !== context) {
        throw context.lossError || storageError("WINDOWS_CONFIG_LOCK_LOST", "Windows \u914D\u7F6E\u9501\u5DF2\u5931\u6548\uFF0C\u5DF2\u62D2\u7EDD\u7EE7\u7EED\u8BBF\u95EE\u914D\u7F6E");
      }
      if (normalizedAgentDir(agentDir) !== context.agentDirKey) {
        throw storageError("INVALID_STORAGE_PATH", "\u79C1\u5BC6\u914D\u7F6E\u8BF7\u6C42\u76EE\u5F55\u4E0E\u5F53\u524D\u9501\u76EE\u5F55\u4E0D\u4E00\u81F4");
      }
      return context;
    }
    function lockLossError(context) {
      return context.writeDispatched ? storageError("COMMIT_RESULT_UNCERTAIN", "\u914D\u7F6E\u5199\u5165\u7ED3\u679C\u5F85\u786E\u8BA4\uFF0C\u8BF7\u5148\u91CD\u65B0\u8BFB\u53D6\uFF0C\u4E0D\u8981\u81EA\u52A8\u91CD\u8BD5") : storageError("WINDOWS_CONFIG_LOCK_LOST", "Windows \u914D\u7F6E\u9501\u8F85\u52A9\u7A0B\u5E8F\u610F\u5916\u9000\u51FA\uFF0C\u5DF2\u62D2\u7EDD\u7EE7\u7EED\u8BBF\u95EE\u914D\u7F6E");
    }
    function operationError(response) {
      const code = typeof response?.error?.code === "string" && /^[A-Z_]+$/.test(response.error.code) ? response.error.code : "WINDOWS_CONFIG_HELPER_FAILED";
      const message = typeof response?.error?.message === "string" ? response.error.message : "Windows \u79C1\u5BC6\u914D\u7F6E\u64CD\u4F5C\u5931\u8D25";
      return storageError(code, message);
    }
    function setHelperReferenced(helper, referenced) {
      const method = referenced ? "ref" : "unref";
      for (const handle of [helper.child, helper.child.stdin, helper.child.stdout, helper.child.stderr]) {
        if (typeof handle?.[method] === "function") handle[method]();
      }
    }
    function helperFailureError(helper) {
      return helper.failureError || parseHelperError(
        helper.output.stderrText(),
        "WINDOWS_CONFIG_HELPER_RESTARTED",
        "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u5DF2\u9000\u51FA\uFF0C\u5F53\u524D\u53CA\u6392\u961F\u4E8B\u52A1\u5DF2\u62D2\u7EDD\u6267\u884C"
      );
    }
    function contextLossError(context) {
      return context.lossError || lockLossError(context);
    }
    function markPersistentHelperClosed(helper, code, signal, error = null) {
      if (helper.closed) return;
      helper.closed = true;
      helper.closeInfo = { code, signal, error };
      if (!helper.intentionalClose) helperEpoch += 1;
      if (persistentHelper === helper) persistentHelper = null;
      const context = helper.current;
      if (context && !context.closed) {
        context.closed = true;
        context.lossError = lockLossError(context);
        context.resolveClose(context.lossError);
      }
      const fallback = context ? contextLossError(context) : helperFailureError(helper);
      if (!helper.ready) helper.rejectReady(fallback);
      for (const [id, pending] of helper.pending) {
        clearTimeout(pending.timer);
        const pendingContext = pending.context;
        pending.reject(pendingContext ? contextLossError(pendingContext) : fallback);
        helper.pending.delete(id);
      }
      helper.resolveClose(helper.closeInfo);
    }
    function failPersistentHelper(helper, error) {
      if (helper.closed) return;
      helper.failureError = error;
      try {
        helper.child.kill();
      } catch {
      }
    }
    function startPersistentHelper(runtime, deadline, queueEpoch) {
      let child;
      try {
        child = spawn2(runtime.powershellPath, processArguments(runtime.helperPath), {
          cwd: runtime.packageRoot,
          env: { ...process.env, AWP_CONFIG_PERSISTENT_MODE: "1" },
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"]
        });
      } catch {
        helperEpoch += 1;
        throw storageError("WINDOWS_CONFIG_HELPER_UNAVAILABLE", "\u65E0\u6CD5\u542F\u52A8 Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F");
      }
      const helper = {
        child,
        closed: false,
        ready: false,
        intentionalClose: false,
        failureError: null,
        current: null,
        pending: /* @__PURE__ */ new Map(),
        sequence: 0,
        stdoutBuffer: "",
        decoder: new StringDecoder("utf8"),
        output: collectOutput(child),
        closeInfo: null
      };
      let resolveReady;
      let rejectReady;
      helper.readyPromise = new Promise((resolve2, reject) => {
        resolveReady = resolve2;
        rejectReady = reject;
      });
      helper.resolveReady = resolveReady;
      helper.rejectReady = rejectReady;
      let resolveClose;
      helper.closePromise = new Promise((resolve2) => {
        resolveClose = resolve2;
      });
      helper.resolveClose = resolveClose;
      let spawnError = null;
      const processLine = (line) => {
        const normalized = line.trim();
        if (!helper.ready) {
          if (normalized === "READY") {
            helper.ready = true;
            resolveReady();
            return;
          }
          failPersistentHelper(helper, storageError("WINDOWS_CONFIG_HELPER_FAILED", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u63E1\u624B\u65E0\u6548"));
          return;
        }
        let response;
        try {
          response = JSON.parse(normalized);
        } catch {
          failPersistentHelper(helper, storageError("WINDOWS_CONFIG_HELPER_FAILED", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u8FD4\u56DE\u4E86\u65E0\u6548\u7ED3\u679C"));
          return;
        }
        const pending = helper.pending.get(response?.id);
        if (!pending || pending.transactionId && response.transactionId !== pending.transactionId) {
          failPersistentHelper(helper, storageError("WINDOWS_CONFIG_HELPER_FAILED", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u54CD\u5E94\u6807\u8BC6\u65E0\u6548"));
          return;
        }
        helper.pending.delete(response.id);
        clearTimeout(pending.timer);
        if (response.ok === true) pending.resolve(response);
        else pending.reject(operationError(response));
      };
      child.stdout.on("data", (chunk) => {
        helper.stdoutBuffer += helper.decoder.write(chunk);
        if (helper.stdoutBuffer.length > MAX_CONFIG_BYTES * 2) {
          failPersistentHelper(helper, storageError("WINDOWS_CONFIG_HELPER_FAILED", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u8F93\u51FA\u8D85\u8FC7\u5B89\u5168\u4E0A\u9650"));
          return;
        }
        while (true) {
          const newline = helper.stdoutBuffer.indexOf("\n");
          if (newline < 0) break;
          const line = helper.stdoutBuffer.slice(0, newline);
          helper.stdoutBuffer = helper.stdoutBuffer.slice(newline + 1);
          processLine(line);
        }
      });
      child.once("error", (spawnFailure) => {
        spawnError = spawnFailure;
        if (typeof child.pid !== "number") markPersistentHelperClosed(helper, null, null, spawnFailure);
      });
      child.once("exit", (exitCode, signal) => markPersistentHelperClosed(helper, exitCode, signal, spawnError));
      child.once("close", (exitCode, signal) => markPersistentHelperClosed(helper, exitCode, signal, spawnError));
      child.stdout.once("end", () => {
        if (!helper.closed) failPersistentHelper(helper, storageError("WINDOWS_CONFIG_HELPER_FAILED", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u8F93\u51FA\u610F\u5916\u5173\u95ED"));
      });
      child.stdin.on("error", () => {
        if (!helper.closed) failPersistentHelper(helper, storageError("WINDOWS_CONFIG_HELPER_FAILED", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u8F93\u5165\u901A\u9053\u5DF2\u5173\u95ED"));
      });
      const remainingMs = Math.max(1, deadline - Date.now());
      const readyTimer = setTimeout(() => {
        if (!helper.ready && !helper.closed) {
          failPersistentHelper(helper, storageError("WINDOWS_CONFIG_HELPER_TIMEOUT", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u542F\u52A8\u8D85\u65F6"));
        }
      }, remainingMs);
      helper.readyPromise.finally(() => clearTimeout(readyTimer)).catch(() => {
      });
      return helper;
    }
    async function getPersistentHelper(deadline, queueEpoch) {
      if (queueEpoch !== helperEpoch) {
        throw storageError("WINDOWS_CONFIG_HELPER_RESTARTED", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u5F02\u5E38\u9000\u51FA\uFF1B\u5DF2\u62D2\u7EDD\u8BE5\u6392\u961F\u4E8B\u52A1");
      }
      let helper = persistentHelper;
      if (helper && (helper.closed || helper.child.exitCode !== null || helper.child.signalCode !== null)) {
        if (!helper.closed) markPersistentHelperClosed(helper, helper.child.exitCode, helper.child.signalCode);
        throw storageError("WINDOWS_CONFIG_HELPER_RESTARTED", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u5F02\u5E38\u9000\u51FA\uFF1B\u5DF2\u62D2\u7EDD\u8BE5\u4E8B\u52A1");
      }
      if (!helper) {
        const runtime = resolveRuntime();
        helper = startPersistentHelper(runtime, deadline, queueEpoch);
        persistentHelper = helper;
      }
      await helper.readyPromise;
      if (helper.closed || queueEpoch !== helperEpoch) {
        throw helperFailureError(helper);
      }
      setHelperReferenced(helper, false);
      return helper;
    }
    function sendHelperRequest(helper, request, context = null) {
      if (helper.closed) return Promise.reject(context ? contextLossError(context) : helperFailureError(helper));
      if (context && (context.closed || context.ending && request.command !== "end" || helper.current !== context)) {
        return Promise.reject(contextLossError(context));
      }
      const id = ++helper.sequence;
      const payload = JSON.stringify({ ...request, id });
      const timeoutMs = request.command === "begin" ? Math.max(100, (request.timeoutMs || 1) + 500) : HELPER_REQUEST_TIMEOUT_MS;
      let promise;
      promise = new Promise((resolve2, reject) => {
        const timer = setTimeout(() => {
          const failure = context ? contextLossError(context) : storageError("WINDOWS_CONFIG_HELPER_TIMEOUT", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u8BF7\u6C42\u8D85\u65F6");
          failPersistentHelper(helper, failure);
        }, timeoutMs);
        helper.pending.set(id, {
          transactionId: request.transactionId || null,
          operation: request.operation || request.command,
          context,
          resolve: resolve2,
          reject,
          timer
        });
        try {
          helper.child.stdin.write(payload + "\n", "utf8", (error) => {
            if (error) failPersistentHelper(helper, context ? contextLossError(context) : helperFailureError(helper));
          });
        } catch {
          failPersistentHelper(helper, context ? contextLossError(context) : helperFailureError(helper));
        }
      });
      return promise;
    }
    function requestOnLock(context, request) {
      if (context.closed || context.ending || context.manager.closed || context.manager.current !== context) {
        return Promise.reject(contextLossError(context));
      }
      if (request.operation === "write") context.writeDispatched = true;
      const operation = sendHelperRequest(context.manager, {
        ...request,
        transactionId: context.transactionId
      }, context).then((response) => response.result);
      context.inflight.add(operation);
      operation.then(
        () => context.inflight.delete(operation),
        () => context.inflight.delete(operation)
      );
      return operation;
    }
    function validateConfigName(fileName) {
      if (!CONFIG_FILES.has(fileName)) {
        throw storageError("INVALID_STORAGE_PATH", "\u79C1\u5BC6\u914D\u7F6E\u6587\u4EF6\u540D\u4E0D\u53D7\u652F\u6301");
      }
    }
    async function readPrivateConfigFile(agentDir, fileName) {
      if (process.platform !== "win32") throw storageError("WINDOWS_ONLY", "Windows \u79C1\u5BC6\u914D\u7F6E\u5B58\u50A8\u53EA\u80FD\u5728 Windows \u4E0A\u4F7F\u7528");
      validateConfigName(fileName);
      const context = activeLockContext(agentDir);
      const result = await requestOnLock(context, { operation: "read", agentDir, fileName });
      if (!result || typeof result.exists !== "boolean") {
        throw storageError("WINDOWS_CONFIG_HELPER_FAILED", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u8FD4\u56DE\u4E86\u65E0\u6548\u7ED3\u679C");
      }
      if (!result.exists) return { exists: false, contents: "" };
      if (typeof result.contentsBase64 !== "string") {
        throw storageError("WINDOWS_CONFIG_HELPER_FAILED", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u8FD4\u56DE\u4E86\u65E0\u6548\u7ED3\u679C");
      }
      const bytes = Buffer.from(result.contentsBase64, "base64");
      if (bytes.length > MAX_CONFIG_BYTES) {
        throw storageError("CONFIG_TOO_LARGE", "\u914D\u7F6E\u6587\u4EF6\u8D85\u8FC7\u5B89\u5168\u8BFB\u53D6\u4E0A\u9650");
      }
      try {
        return { exists: true, contents: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
      } catch {
        throw storageError("CONFIG_INVALID_ENCODING", "\u914D\u7F6E\u6587\u4EF6\u4E0D\u662F\u6709\u6548 UTF-8\uFF0C\u539F\u6587\u4EF6\u5DF2\u4FDD\u7559");
      }
    }
    async function writePrivateConfigFile(agentDir, fileName, contents) {
      if (process.platform !== "win32") throw storageError("WINDOWS_ONLY", "Windows \u79C1\u5BC6\u914D\u7F6E\u5B58\u50A8\u53EA\u80FD\u5728 Windows \u4E0A\u4F7F\u7528");
      validateConfigName(fileName);
      const context = activeLockContext(agentDir);
      if (typeof contents !== "string") {
        throw storageError("INVALID_INPUT", "\u914D\u7F6E\u5185\u5BB9\u5FC5\u987B\u662F\u6587\u672C");
      }
      const bytes = Buffer.from(contents, "utf8");
      if (bytes.length > MAX_CONFIG_BYTES) {
        throw storageError("CONFIG_TOO_LARGE", "\u914D\u7F6E\u6570\u636E\u8D85\u8FC7\u5B89\u5168\u5199\u5165\u4E0A\u9650");
      }
      const baseName = fileName.slice(0, -".json".length);
      const tempFileName = `.${baseName}.json.${randomUUID()}.tmp`;
      await requestOnLock(context, {
        operation: "write",
        agentDir,
        fileName,
        tempFileName,
        contentsBase64: bytes.toString("base64")
      });
    }
    function remainingLockWait(deadline) {
      const remaining = Math.floor(deadline - Date.now());
      if (remaining <= 0) throw storageError("LOCK_BUSY", "Windows \u914D\u7F6E\u9501\u7B49\u5F85\u8D85\u65F6");
      return remaining;
    }
    async function runPrivateConfigTransaction(agentDir, work, deadline, queueEpoch) {
      if (queueEpoch !== helperEpoch) {
        throw storageError("WINDOWS_CONFIG_HELPER_RESTARTED", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u5F02\u5E38\u9000\u51FA\uFF1B\u5DF2\u62D2\u7EDD\u8BE5\u6392\u961F\u4E8B\u52A1");
      }
      const manager = await getPersistentHelper(deadline, queueEpoch);
      const context = {
        manager,
        transactionId: randomUUID(),
        agentDirKey: normalizedAgentDir(agentDir),
        closed: false,
        ending: false,
        locked: false,
        writeDispatched: false,
        lossError: null,
        inflight: /* @__PURE__ */ new Set()
      };
      let resolveClose;
      context.closePromise = new Promise((resolve2) => {
        resolveClose = resolve2;
      });
      context.resolveClose = resolveClose;
      manager.current = context;
      setHelperReferenced(manager, true);
      try {
        const timeoutMs = remainingLockWait(deadline);
        const begin = await sendHelperRequest(manager, {
          command: "begin",
          transactionId: context.transactionId,
          agentDir,
          timeoutMs
        }, context);
        if (begin.result?.state !== "locked") {
          failPersistentHelper(manager, storageError("WINDOWS_CONFIG_HELPER_FAILED", "Windows \u914D\u7F6E\u9501\u8F85\u52A9\u7A0B\u5E8F\u63E1\u624B\u65E0\u6548"));
          await context.closePromise;
          throw contextLossError(context);
        }
        context.locked = true;
      } catch (error) {
        if (!context.closed && manager.current === context) manager.current = null;
        context.closed = true;
        if (manager.closed) context.lossError = context.lossError || helperFailureError(manager);
        setHelperReferenced(manager, false);
        throw context.lossError || error;
      }
      const workOutcome = Promise.resolve().then(() => lockContext.run(context, work)).then((value) => ({ kind: "value", value }), (error) => ({ kind: "error", error }));
      const closeOutcome = context.closePromise.then(() => ({ kind: "closed" }));
      const outcome = await Promise.race([workOutcome, closeOutcome]);
      if (outcome.kind === "closed" || context.closed) throw contextLossError(context);
      context.ending = true;
      await Promise.allSettled([...context.inflight]);
      if (context.closed || manager.closed) throw contextLossError(context);
      try {
        const ended = await sendHelperRequest(manager, {
          command: "end",
          transactionId: context.transactionId,
          agentDir
        }, context);
        if (ended.result?.state !== "released") {
          throw storageError("WINDOWS_CONFIG_LOCK_RELEASE_FAILED", "Windows \u914D\u7F6E\u9501\u672A\u80FD\u6B63\u5E38\u91CA\u653E");
        }
        context.closed = true;
        manager.current = null;
        setHelperReferenced(manager, false);
      } catch (error) {
        if (!manager.closed) failPersistentHelper(manager, error);
        if (!context.closed) await context.closePromise;
        throw contextLossError(context);
      }
      if (outcome.kind === "error") throw outcome.error;
      return outcome.value;
    }
    function withPrivateConfigLock(agentDir, work, options = {}) {
      if (typeof work !== "function") return Promise.reject(new TypeError("lock callback must be a function"));
      const timeoutMs = typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) ? Math.max(1, Math.floor(options.timeoutMs)) : 5e3;
      const deadline = Date.now() + timeoutMs;
      const queueEpoch = helperEpoch;
      const ticket = { started: false, expired: false };
      let queueTimer;
      let rejectQueued;
      const queueTimeout = new Promise((_, reject) => {
        rejectQueued = reject;
      });
      const task = transactionQueue.then(() => {
        if (ticket.expired || Date.now() >= deadline) throw storageError("LOCK_BUSY", "Windows \u914D\u7F6E\u9501\u7B49\u5F85\u8D85\u65F6");
        ticket.started = true;
        clearTimeout(queueTimer);
        if (queueEpoch !== helperEpoch) {
          throw storageError("WINDOWS_CONFIG_HELPER_RESTARTED", "Windows \u79C1\u5BC6\u914D\u7F6E\u8F85\u52A9\u7A0B\u5E8F\u5F02\u5E38\u9000\u51FA\uFF1B\u5DF2\u62D2\u7EDD\u8BE5\u6392\u961F\u4E8B\u52A1");
        }
        return runPrivateConfigTransaction(agentDir, work, deadline, queueEpoch);
      });
      transactionQueue = task.then(() => void 0, () => void 0);
      queueTimer = setTimeout(() => {
        if (ticket.started) return;
        ticket.expired = true;
        rejectQueued(storageError("LOCK_BUSY", "Windows \u914D\u7F6E\u9501\u7B49\u5F85\u8D85\u65F6"));
      }, timeoutMs);
      return Promise.race([task, queueTimeout]).finally(() => clearTimeout(queueTimer));
    }
    module.exports = {
      MAX_CONFIG_BYTES,
      readPrivateConfigFile,
      writePrivateConfigFile,
      withPrivateConfigLock
    };
  }
});

// lib/agent-state-mutex.cjs
var require_agent_state_mutex = __commonJS({
  "lib/agent-state-mutex.cjs"(exports, module) {
    "use strict";
    var fs4 = __require("fs");
    var path7 = __require("path");
    var os3 = __require("os");
    var crypto = __require("crypto");
    var windowsPrivateConfigStore = require_windows_private_config_store();
    var activeHandleByAgentDir = /* @__PURE__ */ new Map();
    function getProcessStartTicks(pid) {
      if (process.platform !== "linux" || typeof pid !== "number" || pid <= 0) {
        return null;
      }
      try {
        const raw = fs4.readFileSync(`/proc/${pid}/stat`, "utf8");
        const rParen = raw.lastIndexOf(")");
        if (rParen === -1) return null;
        const fields = raw.slice(rParen + 2).trim().split(/\s+/);
        return fields[19] || null;
      } catch (_) {
        return null;
      }
    }
    function getBootId() {
      if (process.platform !== "linux") return null;
      try {
        return fs4.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      } catch (_) {
        return null;
      }
    }
    function getPidNamespace() {
      if (process.platform !== "linux") return null;
      try {
        return fs4.readlinkSync("/proc/self/ns/pid");
      } catch (_) {
        return null;
      }
    }
    function getLockDir(agentDir) {
      const resolved = path7.resolve(agentDir);
      return path7.join(resolved, ".agent-state-mutex");
    }
    function checkOwnerReclaimable(lockDir) {
      const ownerFile = path7.join(lockDir, "owner.json");
      let content;
      try {
        content = fs4.readFileSync(ownerFile, "utf8");
      } catch (err) {
        if (err.code === "ENOENT") {
          try {
            const st = fs4.statSync(lockDir);
            const ageMs = Date.now() - st.mtimeMs;
            if (ageMs < 1e3) {
              return { reclaimable: false, isDead: false, reason: "LOCK_INITIALIZING" };
            }
            return { reclaimable: false, isDead: false, reason: "UNKNOWN_OWNER" };
          } catch (_) {
            return { reclaimable: false, isDead: false, reason: "STAT_FAILED" };
          }
        }
        return { reclaimable: false, isDead: false, reason: "READ_FAILED" };
      }
      let owner;
      try {
        owner = JSON.parse(content);
      } catch (_) {
        return { reclaimable: false, isDead: false, reason: "INVALID_OWNER_METADATA" };
      }
      if (!owner || typeof owner !== "object" || typeof owner.pid !== "number") {
        return { reclaimable: false, isDead: false, reason: "INVALID_OWNER_FORMAT" };
      }
      const currentHostname = os3.hostname();
      const currentBootId = getBootId();
      const currentPidNs = getPidNamespace();
      const isSameHost = owner.hostname === currentHostname;
      const isSameBoot = !currentBootId || !owner.bootId || currentBootId === owner.bootId;
      let isSamePidNs = true;
      if (process.platform === "linux") {
        if (!owner.pidNamespace || !currentPidNs || owner.pidNamespace !== currentPidNs) {
          isSamePidNs = false;
        }
      }
      if (!isSameHost || !isSameBoot || !isSamePidNs) {
        return {
          reclaimable: false,
          isDead: false,
          reason: "UNKNOWN_OWNER",
          owner
        };
      }
      let isDead = false;
      try {
        process.kill(owner.pid, 0);
      } catch (err) {
        if (err.code === "ESRCH") {
          isDead = true;
        } else if (err.code === "EPERM") {
          isDead = false;
        }
      }
      if (isDead) {
        return { reclaimable: false, isDead: true, reason: "PROCESS_DEAD", owner };
      }
      if (owner.startTicks && process.platform === "linux") {
        const currentTicks = getProcessStartTicks(owner.pid);
        if (currentTicks !== null && String(currentTicks) !== String(owner.startTicks)) {
          return { reclaimable: false, isDead: true, reason: "START_TICKS_MISMATCH", owner };
        }
      }
      return { reclaimable: false, isDead: false, reason: "PROCESS_ALIVE", owner };
    }
    function recoverStaleLock(agentDirOrLockDir, options = {}) {
      const lockDir = path7.basename(agentDirOrLockDir) === ".agent-state-mutex" ? path7.resolve(agentDirOrLockDir) : getLockDir(agentDirOrLockDir);
      if (!fs4.existsSync(lockDir)) {
        return { ok: true, recovered: false, reason: "LOCK_NOT_FOUND" };
      }
      const check = checkOwnerReclaimable(lockDir);
      if (options.offlineMaintenance !== true || !check.isDead) {
        return {
          ok: false,
          recovered: false,
          reason: check.reason,
          owner: check.owner || null
        };
      }
      const expectedToken = options.expectedToken;
      if (!expectedToken || expectedToken !== check.owner?.token) {
        return { ok: false, recovered: false, reason: "OWNER_TOKEN_REQUIRED" };
      }
      const parent = path7.dirname(lockDir);
      activeHandleByAgentDir.delete(path7.resolve(parent));
      const randomSuffix = crypto.randomBytes(4).toString("hex");
      const staleDir = path7.join(parent, `.stale_mutex_${Date.now()}_${process.pid}_${randomSuffix}`);
      try {
        fs4.renameSync(lockDir, staleDir);
      } catch (err) {
        return { ok: false, recovered: false, reason: "RENAME_FAILED", error: err.message };
      }
      try {
        fs4.rmSync(staleDir, { recursive: true, force: true });
      } catch (err) {
        return { ok: true, recovered: true, warning: "RM_FAILED", error: err.message };
      }
      return { ok: true, recovered: true, previousOwner: check.owner || null };
    }
    function tryReclaimStaleLock(lockDir) {
      const res = recoverStaleLock(lockDir);
      return res.recovered;
    }
    function tryAcquireLockSync(agentDir) {
      const lockDir = getLockDir(agentDir);
      const parentDir = path7.dirname(lockDir);
      if (!fs4.existsSync(parentDir)) {
        fs4.mkdirSync(parentDir, { recursive: true, mode: 448 });
      }
      let createdDir = false;
      let createdInode = null;
      let createdDev = null;
      let uncommittedToken = null;
      try {
        fs4.mkdirSync(lockDir, { mode: 448 });
        createdDir = true;
        const st = fs4.statSync(lockDir);
        createdInode = st.ino;
        createdDev = st.dev;
      } catch (err) {
        if (err.code !== "EEXIST") {
          throw err;
        }
        const check = checkOwnerReclaimable(lockDir);
        if (check.isDead) {
          const staleErr = new Error(`LOCK_STALE_REQUIRES_RECOVERY: Agent state lock owner is dead (${check.reason}) and requires recovery`);
          staleErr.code = "LOCK_STALE_REQUIRES_RECOVERY";
          staleErr.owner = check.owner || null;
          staleErr.reason = check.reason;
          staleErr.lockDir = lockDir;
          throw staleErr;
        }
        return null;
      }
      const ownerFile = path7.join(lockDir, "owner.json");
      try {
        const token = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex");
        uncommittedToken = token;
        const startTicks = getProcessStartTicks(process.pid);
        const bootId = getBootId();
        const pidNs = getPidNamespace();
        const metadata = {
          token,
          pid: process.pid,
          hostname: os3.hostname(),
          bootId: bootId || null,
          pidNamespace: pidNs || null,
          startTicks: startTicks ? String(startTicks) : null,
          createdAt: Date.now()
        };
        fs4.writeFileSync(ownerFile, JSON.stringify(metadata, null, 2), { mode: 384 });
        const handle = {
          lockDir,
          token,
          agentDir: path7.resolve(agentDir),
          released: false
        };
        activeHandleByAgentDir.set(path7.resolve(agentDir), handle);
        return handle;
      } catch (initErr) {
        if (createdDir && createdInode !== null) {
          try {
            const curStat = fs4.statSync(lockDir);
            if (curStat.ino === createdInode && curStat.dev === createdDev) {
              let canClean = true;
              if (fs4.existsSync(ownerFile)) {
                try {
                  const fileContent = fs4.readFileSync(ownerFile, "utf8");
                  const parsed = JSON.parse(fileContent);
                  if (parsed && parsed.token && parsed.token !== uncommittedToken) {
                    canClean = false;
                  }
                } catch (_) {
                }
                if (canClean) {
                  try {
                    fs4.unlinkSync(ownerFile);
                  } catch (_) {
                  }
                }
              }
              if (canClean) {
                try {
                  fs4.rmdirSync(lockDir);
                } catch (_) {
                }
              }
            }
          } catch (_) {
          }
        }
        throw initErr;
      }
    }
    function releaseLockSync(lockHandle) {
      if (!lockHandle || lockHandle.released) return;
      const { lockDir, token } = lockHandle;
      const resolvedAgentDir = lockHandle.agentDir ? path7.resolve(lockHandle.agentDir) : path7.dirname(lockDir);
      const ownerFile = path7.join(lockDir, "owner.json");
      if (!fs4.existsSync(ownerFile)) {
        activeHandleByAgentDir.delete(resolvedAgentDir);
        const err = new Error("LOCK_OWNERSHIP_LOST: owner.json does not exist");
        err.code = "LOCK_OWNERSHIP_LOST";
        err.lockDir = lockDir;
        throw err;
      }
      let content;
      try {
        content = fs4.readFileSync(ownerFile, "utf8");
      } catch (readErr) {
        activeHandleByAgentDir.delete(resolvedAgentDir);
        const err = new Error(`LOCK_OWNERSHIP_LOST: failed to read owner.json: ${readErr.message}`);
        err.code = "LOCK_OWNERSHIP_LOST";
        err.cause = readErr;
        throw err;
      }
      let meta;
      try {
        meta = JSON.parse(content);
      } catch (parseErr) {
        activeHandleByAgentDir.delete(resolvedAgentDir);
        const err = new Error(`LOCK_OWNERSHIP_LOST: corrupted owner metadata: ${parseErr.message}`);
        err.code = "LOCK_OWNERSHIP_LOST";
        err.cause = parseErr;
        throw err;
      }
      if (!meta || meta.token !== token) {
        activeHandleByAgentDir.delete(resolvedAgentDir);
        const err = new Error(`LOCK_OWNERSHIP_LOST: token mismatch (expected ${token}, found ${meta ? meta.token : "null"})`);
        err.code = "LOCK_OWNERSHIP_LOST";
        err.expectedToken = token;
        err.foundToken = meta ? meta.token : null;
        throw err;
      }
      try {
        fs4.unlinkSync(ownerFile);
        fs4.rmdirSync(lockDir);
      } finally {
        lockHandle.released = true;
        activeHandleByAgentDir.delete(resolvedAgentDir);
      }
    }
    function withAgentStateLockSync(agentDir, fn, options = {}) {
      if (typeof fn === "function" && fn.constructor && fn.constructor.name === "AsyncFunction") {
        const asyncErr = new TypeError("ASYNC_TRANSACTION_PROHIBITED: withAgentStateLockSync does not accept AsyncFunction. Use withAgentStateLock for async operations to prevent premature lock release.");
        asyncErr.code = "ASYNC_TRANSACTION_PROHIBITED";
        throw asyncErr;
      }
      const lockHandle = tryAcquireLockSync(agentDir);
      if (!lockHandle) {
        const err = new Error("LOCK_BUSY: Agent state lock is held by another process");
        err.code = "LOCK_BUSY";
        throw err;
      }
      let businessErr = null;
      let result;
      try {
        result = fn();
        if (result && typeof result.then === "function") {
          const asyncErr = new TypeError("ASYNC_TRANSACTION_PROHIBITED: withAgentStateLockSync callback returned a Promise. Use withAgentStateLock for async operations to prevent premature lock release.");
          asyncErr.code = "ASYNC_TRANSACTION_PROHIBITED";
          businessErr = asyncErr;
        }
      } catch (err) {
        businessErr = err;
      }
      let releaseErr = null;
      try {
        releaseLockSync(lockHandle);
      } catch (err) {
        releaseErr = err;
      }
      if (businessErr && releaseErr) {
        if (typeof AggregateError === "function") {
          throw new AggregateError([businessErr, releaseErr], `${businessErr.message}; Lock release failed: ${releaseErr.message}`);
        } else {
          businessErr.releaseError = releaseErr;
          throw businessErr;
        }
      }
      if (businessErr) throw businessErr;
      if (releaseErr) throw releaseErr;
      return result;
    }
    function assertNoExternalLockSync(lockDir) {
      try {
        fs4.lstatSync(lockDir);
      } catch (err) {
        if (err && err.code === "ENOENT") return;
        throw err;
      }
      const check = checkOwnerReclaimable(lockDir);
      if (check.isDead) {
        const staleErr = new Error(`LOCK_STALE_REQUIRES_RECOVERY: Agent state lock owner is dead (${check.reason}) and requires recovery`);
        staleErr.code = "LOCK_STALE_REQUIRES_RECOVERY";
        staleErr.owner = check.owner || null;
        staleErr.reason = check.reason;
        staleErr.lockDir = lockDir;
        throw staleErr;
      }
      const busyErr = new Error("LOCK_BUSY: Agent state lock is held by another process");
      busyErr.code = "LOCK_BUSY";
      throw busyErr;
    }
    function withAgentStateReadLockSync(agentDir, fn) {
      if (typeof fn === "function" && fn.constructor && fn.constructor.name === "AsyncFunction") {
        const asyncErr = new TypeError("ASYNC_TRANSACTION_PROHIBITED: withAgentStateReadLockSync does not accept AsyncFunction. Use withAgentStateLock for async operations to prevent premature lock release.");
        asyncErr.code = "ASYNC_TRANSACTION_PROHIBITED";
        throw asyncErr;
      }
      const resolved = path7.resolve(agentDir);
      const existingHandle = activeHandleByAgentDir.get(resolved);
      if (existingHandle && !existingHandle.released) {
        const result2 = fn();
        if (result2 && typeof result2.then === "function") {
          const asyncErr = new TypeError("ASYNC_TRANSACTION_PROHIBITED: withAgentStateReadLockSync callback returned a Promise. Use withAgentStateLock for async operations to prevent premature lock release.");
          asyncErr.code = "ASYNC_TRANSACTION_PROHIBITED";
          throw asyncErr;
        }
        return result2;
      }
      const lockDir = getLockDir(agentDir);
      assertNoExternalLockSync(lockDir);
      let businessErr = null;
      let result;
      try {
        result = fn();
        if (result && typeof result.then === "function") {
          const asyncErr = new TypeError("ASYNC_TRANSACTION_PROHIBITED: withAgentStateReadLockSync callback returned a Promise. Use withAgentStateLock for async operations to prevent premature lock release.");
          asyncErr.code = "ASYNC_TRANSACTION_PROHIBITED";
          businessErr = asyncErr;
        }
      } catch (err) {
        businessErr = err;
      }
      assertNoExternalLockSync(lockDir);
      if (businessErr) throw businessErr;
      return result;
    }
    async function withAgentStateLock(agentDir, fn, options = {}) {
      const timeoutMs = typeof options.timeoutMs === "number" ? options.timeoutMs : 5e3;
      const pollIntervalMs = typeof options.pollIntervalMs === "number" ? options.pollIntervalMs : 15;
      const start = performance.now();
      while (true) {
        let lockHandle = null;
        try {
          lockHandle = tryAcquireLockSync(agentDir);
        } catch (acquireErr) {
          throw acquireErr;
        }
        if (lockHandle) {
          let businessErr = null;
          let result;
          try {
            result = await fn();
          } catch (err) {
            businessErr = err;
          }
          let releaseErr = null;
          try {
            releaseLockSync(lockHandle);
          } catch (err) {
            releaseErr = err;
          }
          if (businessErr && releaseErr) {
            if (typeof AggregateError === "function") {
              throw new AggregateError([businessErr, releaseErr], `${businessErr.message}; Lock release failed: ${releaseErr.message}`);
            } else {
              businessErr.releaseError = releaseErr;
              throw businessErr;
            }
          }
          if (businessErr) throw businessErr;
          if (releaseErr) throw releaseErr;
          return result;
        }
        const elapsed = performance.now() - start;
        if (elapsed >= timeoutMs) {
          const err = new Error(`LOCK_BUSY: Agent state lock acquisition timed out after ${timeoutMs}ms`);
          err.code = "LOCK_BUSY";
          throw err;
        }
        const remaining = timeoutMs - elapsed;
        const waitTime = Math.min(pollIntervalMs, remaining);
        await new Promise((resolve2) => setTimeout(resolve2, waitTime));
      }
    }
    async function withPrivateConfigLock(agentDir, fn, options = {}) {
      if (process.platform === "win32") {
        return windowsPrivateConfigStore.withPrivateConfigLock(agentDir, fn, options);
      }
      return withAgentStateLock(agentDir, fn, options);
    }
    module.exports = {
      getProcessStartTicks,
      getBootId,
      getPidNamespace,
      getLockDir,
      checkOwnerReclaimable,
      recoverStaleLock,
      tryReclaimStaleLock,
      tryAcquireLockSync,
      releaseLockSync,
      withAgentStateLockSync,
      withAgentStateReadLockSync,
      withAgentStateLock,
      withPrivateConfigLock
    };
  }
});

// lib/usage-ledger-worker-entry.ts
import { parentPort } from "node:worker_threads";

// lib/usage-ledger-service.ts
import { spawn } from "node:child_process";
import { readFileSync as readFileSync2, statSync } from "node:fs";

// lib/usage-delete-guard.ts
import { SessionManager, getAgentDir } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync } from "fs";
import * as nodeModuleNamespace from "module";
import { basename, dirname, isAbsolute, join, resolve as resolvePath } from "path";
import { fileURLToPath } from "url";
var REQUIRED_GUARD_FILES = [
  "pi-usage-delete-guard.cjs",
  "pi-usage-seal-worker.cjs",
  "usage-storage-paths.cjs",
  "generate-usage-ledger.js",
  "usage-ledger-core.js"
];
function hasCompleteGuardBinDir(binDir) {
  return REQUIRED_GUARD_FILES.every((fileName) => existsSync(join(binDir, fileName)));
}
function verifyGuardBinInRoot(pkgRoot) {
  const resolvedRoot = resolvePath(pkgRoot);
  const candidateBin = join(resolvedRoot, "bin", "usage-guard");
  if (hasCompleteGuardBinDir(candidateBin)) {
    return candidateBin;
  }
  throw new Error(`[usage-delete-guard] Incomplete or missing usage-guard bin directory in: ${pkgRoot}`);
}
function searchUpwardForGuardBin(startDir) {
  let current = resolvePath(startDir);
  for (let depth = 0; depth < 12; depth += 1) {
    const candidate = join(current, "bin", "usage-guard");
    if (hasCompleteGuardBinDir(candidate)) {
      return candidate;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}
function findDotNextPackageRoot(startDir) {
  let current = resolvePath(startDir);
  for (let depth = 0; depth < 16; depth += 1) {
    if (basename(current) === ".next") {
      const parent2 = dirname(current);
      return parent2 !== current ? parent2 : null;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}
function isAgentWebPackageRoot(dir) {
  const pkgJsonPath = join(dir, "package.json");
  if (!existsSync(pkgJsonPath)) return false;
  try {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
    return pkg.name === "agent-web-plus";
  } catch {
    return false;
  }
}
function findOwningPackageRoot(startDir) {
  const dotNextRoot = findDotNextPackageRoot(startDir);
  if (dotNextRoot) return dotNextRoot;
  let current = resolvePath(startDir);
  for (let depth = 0; depth < 12; depth += 1) {
    const guardBinDir2 = join(current, "bin", "usage-guard");
    if (existsSync(guardBinDir2) || isAgentWebPackageRoot(current)) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}
function normalizeRuntimeFilePath(raw) {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("node:") || trimmed.startsWith("internal/") || trimmed.startsWith("[") || trimmed.startsWith("webpack-internal:") || trimmed.startsWith("rsc:")) {
    return null;
  }
  let filePath = trimmed;
  if (trimmed.startsWith("file://")) {
    try {
      filePath = fileURLToPath(trimmed);
    } catch {
      return null;
    }
  }
  if (!isAbsolute(filePath)) return null;
  if (filePath.includes(join("node_modules", "jiti"))) return null;
  return filePath;
}
function getRuntimeModuleFilePath() {
  const origPrepare = Error.prepareStackTrace;
  try {
    let sites = [];
    Error.prepareStackTrace = (_err, stack) => {
      sites = Array.isArray(stack) ? stack : [];
      return "";
    };
    const probe = new Error();
    void probe.stack;
    for (const site of sites) {
      const candidate = normalizeRuntimeFilePath(site.getFileName?.()) ?? normalizeRuntimeFilePath(site.getScriptNameOrSourceURL?.());
      if (candidate) return candidate;
    }
  } catch {
  } finally {
    Error.prepareStackTrace = origPrepare;
  }
  const stackText = new Error().stack ?? "";
  for (const line of stackText.split("\n")) {
    const match = line.match(/\((file:\/\/[^)]+|\/[^):]+|[A-Za-z]:\\[^):]+)/) ?? line.match(/at\s+(file:\/\/\S+|\/[^:\s]+|[A-Za-z]:\\[^:\s]+)/);
    if (match?.[1]) {
      const candidate = normalizeRuntimeFilePath(match[1]);
      if (candidate) return candidate;
    }
  }
  return null;
}
function getNativeCreateRequire() {
  const proc = process;
  const methodKey = ["create", "Require"].join("");
  if (typeof proc.getBuiltinModule === "function") {
    const builtinMod = proc.getBuiltinModule("node:module") ?? proc.getBuiltinModule("module");
    const fn = builtinMod?.[methodKey];
    if (typeof fn === "function") {
      return fn.bind(builtinMod);
    }
  }
  const fallbackMod = nodeModuleNamespace;
  const fallbackFn = fallbackMod?.[methodKey];
  if (typeof fallbackFn === "function") {
    return fallbackFn.bind(fallbackMod);
  }
  throw new Error("[usage-delete-guard] Native module.createRequire is unavailable");
}
function loadNativeCommonJs(scriptPath) {
  const absPath = resolvePath(scriptPath);
  const createReq = getNativeCreateRequire();
  const runtimeRequire = createReq(absPath);
  return runtimeRequire(absPath);
}
function resolveUsageGuardBinDir(customPkgRoot) {
  if (customPkgRoot) {
    return verifyGuardBinInRoot(customPkgRoot);
  }
  const runtimeFile = getRuntimeModuleFilePath();
  if (runtimeFile) {
    const owningRoot = findOwningPackageRoot(dirname(runtimeFile));
    if (owningRoot) {
      return verifyGuardBinInRoot(owningRoot);
    }
  }
  if (typeof process.argv[1] === "string" && process.argv[1].trim()) {
    const argvBin = searchUpwardForGuardBin(dirname(resolvePath(process.argv[1])));
    if (argvBin) return argvBin;
  }
  const foundFromCwd = searchUpwardForGuardBin(process.cwd());
  if (foundFromCwd) return foundFromCwd;
  throw new Error("[usage-delete-guard] Trusted bin/usage-guard directory not found or incomplete");
}
function loadUsageDeleteGuard(customPkgRoot) {
  const binDir = resolveUsageGuardBinDir(customPkgRoot);
  if (globalThis.__piUsageDeleteGuardModule && globalThis.__piUsageDeleteGuardBinDir === binDir) {
    return globalThis.__piUsageDeleteGuardModule;
  }
  const guardScriptPath = join(binDir, "pi-usage-delete-guard.cjs");
  const guardModule = loadNativeCommonJs(guardScriptPath);
  globalThis.__piUsageDeleteGuardModule = guardModule;
  globalThis.__piUsageDeleteGuardBinDir = binDir;
  return guardModule;
}
function ensureSessionWriteGuardInstalled(SessionManagerClass = SessionManager) {
  const guard = loadUsageDeleteGuard();
  return guard.installSessionWriteGuard(SessionManagerClass);
}
var GUARD_VERSION = loadUsageDeleteGuard().GUARD_VERSION;
var deletedPaths = loadUsageDeleteGuard().deletedPaths;
ensureSessionWriteGuardInstalled();

// lib/usage-ledger-service.ts
import * as os from "node:os";
import path from "node:path";
var guardBinDir = resolveUsageGuardBinDir();
var storagePaths = loadNativeCommonJs(path.join(guardBinDir, "usage-storage-paths.cjs"));
var ledgerCore = loadNativeCommonJs(path.join(guardBinDir, "usage-ledger-core.js"));
function statTokenOf(st) {
  return `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
}
function parseAndValidateLedger(raw, validate) {
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || value.version !== 2 || !Array.isArray(value.buckets)) return null;
  try {
    validate(value);
    return value;
  } catch {
    return null;
  }
}
function defaultNativeLedgerPath(source) {
  return storagePaths.resolveUsagePathsForLedger({ source }).outputFile;
}
function runGenerator(source, cwd) {
  return new Promise((resolve2, reject) => {
    const script = path.join(guardBinDir, "generate-usage-ledger.js");
    const child = spawn(process.execPath, [script, "--source", source], {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"]
    });
    let stderr = "";
    let settled = false;
    let timeout;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve2();
    };
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 4096) stderr += String(chunk).slice(0, 4096 - stderr.length);
    });
    child.once("error", (error) => finish(error));
    child.once("spawn", () => {
      try {
        if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
      }
    });
    const timeoutMs = Number(process.env.PI_USAGE_GENERATOR_TIMEOUT_MS) || 18e4;
    timeout = setTimeout(() => {
      child.kill();
      finish(new Error("Usage ledger generation timed out"));
    }, timeoutMs);
    child.once("close", (code, signal) => {
      if (code === 0) finish();
      else finish(new Error(stderr.trim() || `Usage ledger generator exited (${code ?? signal ?? "unknown"})`));
    });
  });
}
function modeError(message, mode) {
  const error = new Error(message);
  error.mode = mode;
  return error;
}
function createUsageLedgerService(options = {}) {
  const cwd = options.cwd || process.cwd();
  const platform = options.platform || process.platform;
  const validate = options.validate || ledgerCore.validate;
  const nativeSource = platform === "win32" ? "windows" : "nas";
  const resolveNativePath = options.resolveNativeLedgerPath || defaultNativeLedgerPath;
  const generate = options.generate || runGenerator;
  const now = options.now || Date.now;
  const refreshIntervalMs = options.refreshIntervalMs ?? 5 * 6e4;
  let generation = null;
  let nextBackgroundAttempt = 0;
  let backgroundFailed = false;
  let lastVerifiedRefresh = 0;
  const parsedCache = /* @__PURE__ */ new Map();
  function readValidLedgerWithMtime(filePath) {
    let st;
    try {
      st = statSync(filePath);
    } catch {
      parsedCache.delete(filePath);
      return { ledger: null, mtimeMs: 0 };
    }
    const token = statTokenOf(st);
    const cached = parsedCache.get(filePath);
    if (st.size >= 65536 && cached && cached.token === token) {
      return { ledger: cached.ledger, mtimeMs: st.mtimeMs };
    }
    let raw;
    try {
      raw = readFileSync2(filePath, "utf8");
    } catch {
      parsedCache.delete(filePath);
      return { ledger: null, mtimeMs: 0 };
    }
    if (cached && cached.raw !== void 0 && cached.raw === raw) {
      cached.token = token;
      cached.mtimeMs = st.mtimeMs;
      return { ledger: cached.ledger, mtimeMs: st.mtimeMs };
    }
    const ledger = parseAndValidateLedger(raw, validate);
    if (!ledger) {
      parsedCache.delete(filePath);
      return { ledger: null, mtimeMs: st.mtimeMs };
    }
    parsedCache.set(filePath, {
      token,
      mtimeMs: st.mtimeMs,
      ...st.size < 65536 ? { raw } : {},
      ledger
    });
    return { ledger, mtimeMs: st.mtimeMs };
  }
  function readValidLedger(filePath) {
    return readValidLedgerWithMtime(filePath).ledger;
  }
  const publicLedgerPath = path.join(cwd, "public", "pi-usage-ledger.json");
  function readCentral() {
    const configured = typeof process.env.PI_USAGE_DATA_DIR === "string" && process.env.PI_USAGE_DATA_DIR.trim().length > 0;
    let globalLedgerPath = null;
    if (configured) {
      const storage = storagePaths.resolveUsageStorage({ source: "nas" });
      globalLedgerPath = storage.enabled ? storage.globalLedgerFile || null : null;
    }
    if (globalLedgerPath) {
      const globalLedger = readValidLedger(globalLedgerPath);
      if (globalLedger) return { ledger: globalLedger, mode: "legacy-central" };
    }
    const publicLedger = readValidLedger(publicLedgerPath);
    if (publicLedger) return { ledger: publicLedger, mode: "legacy-central" };
    if (configured) {
      throw modeError("Configured central usage ledger is missing or invalid", "legacy-central");
    }
    return null;
  }
  async function runSingleflight(source) {
    if (!generation) {
      generation = generate(source, cwd).finally(() => {
        parsedCache.delete(resolveNativePath(source));
        generation = null;
      });
    }
    return generation;
  }
  async function readNative() {
    const nativeLedgerPath = resolveNativePath(nativeSource);
    const { ledger: existing, mtimeMs } = readValidLedgerWithMtime(nativeLedgerPath);
    if (existing) {
      const stale = mtimeMs <= 0 || now() - Math.max(mtimeMs, lastVerifiedRefresh) >= refreshIntervalMs;
      if (stale && !generation && now() >= nextBackgroundAttempt) {
        nextBackgroundAttempt = now() + refreshIntervalMs;
        backgroundFailed = false;
        void runSingleflight(nativeSource).then(() => {
          if (!readValidLedger(nativeLedgerPath)) throw new Error("Usage ledger refresh produced an invalid snapshot");
          lastVerifiedRefresh = now();
        }).catch(() => {
          backgroundFailed = true;
          nextBackgroundAttempt = now() + refreshIntervalMs;
        });
      }
      const refreshStatus = stale && generation ? "loading" : stale && backgroundFailed ? "error" : void 0;
      return { ledger: existing, mode: "native-local", ...refreshStatus ? { refreshStatus } : {} };
    }
    await runSingleflight(nativeSource);
    const generated = readValidLedger(nativeLedgerPath);
    if (!generated) throw modeError("Native usage ledger generation produced no valid snapshot", "native-local");
    return { ledger: generated, mode: "native-local" };
  }
  async function get() {
    const central = readCentral();
    if (central) return central;
    return readNative();
  }
  async function post() {
    const central = readCentral();
    if (central) return central;
    await runSingleflight(nativeSource);
    const generated = readValidLedger(resolveNativePath(nativeSource));
    if (!generated) throw modeError("Native usage ledger generation produced no valid snapshot", "native-local");
    backgroundFailed = false;
    lastVerifiedRefresh = now();
    nextBackgroundAttempt = now() + refreshIntervalMs;
    return { ledger: generated, mode: "native-local" };
  }
  return { get, post };
}
var serviceKey = /* @__PURE__ */ Symbol.for("pi-web.usage-ledger-service");
function getService() {
  const target = globalThis;
  return target[serviceKey] ||= createUsageLedgerService();
}
function getUsageLedger() {
  return getService().get();
}
function refreshUsageLedger() {
  return getService().post();
}

// lib/usage-ledger-engines.ts
import { createHash } from "node:crypto";
import path2 from "node:path";
var core = loadNativeCommonJs(path2.join(resolveUsageGuardBinDir(), "usage-ledger-core.js"));
var settle = async (work) => {
  try {
    return { value: await work() };
  } catch (error) {
    return { error };
  }
};
function combineUsageLedgers(pi, codex) {
  const piValue = "value" in pi ? pi.value : null;
  const codexValue = "value" in codex ? codex.value : null;
  if (!piValue && !codexValue) throw "error" in pi ? pi.error : new Error("\u7528\u91CF\u8D26\u672C\u6682\u4E0D\u53EF\u7528");
  if (codexValue) core.validate(codexValue);
  const coverage = codexValue?.sources?.codex;
  const engineStatus = {
    pi: !piValue ? { status: "unavailable", message: "Pi Agent \u7528\u91CF\u6682\u4E0D\u53EF\u7528\uFF0C\u5F53\u524D\u7EDF\u8BA1\u4E0D\u5B8C\u6574" } : piValue.refreshStatus === "loading" ? { status: "loading", message: "\u6B63\u5728\u540E\u53F0\u66F4\u65B0 Pi Agent \u7528\u91CF\uFF0C\u6682\u663E\u793A\u4E0A\u6B21\u5FEB\u7167" } : piValue.refreshStatus === "error" ? { status: "partial", message: "Pi Agent \u7528\u91CF\u66F4\u65B0\u5931\u8D25\uFF0C\u6682\u663E\u793A\u4E0A\u6B21\u5FEB\u7167" } : { status: "ready" },
    codex: "error" in codex ? { status: "unavailable", message: "Codex \u7528\u91CF\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u68C0\u67E5\u6267\u884C\u7AEF\u8FDE\u63A5\u6216\u5347\u7EA7\u8FDE\u63A5\u5668" } : !codexValue ? { status: "disabled", message: "\u5C1A\u672A\u542F\u7528 Codex \u6267\u884C\u5F15\u64CE" } : codexValue.error ? { status: "unavailable", message: "Codex \u7528\u91CF\u540C\u6B65\u5931\u8D25\uFF0C\u4FDD\u7559\u4E0A\u6B21\u5FEB\u7167" } : codexValue.loading ? { status: "loading", message: "\u6B63\u5728\u6574\u7406 Codex \u5386\u53F2\u7528\u91CF\uFF0C\u5F53\u524D\u7EDF\u8BA1\u5C1A\u672A\u5B8C\u6574" } : coverage?.unavailableHistoryCount ? { status: "partial", message: `Codex \u6709 ${coverage.unavailableHistoryCount} \u6761\u5386\u53F2\u8BB0\u5F55\u7684\u6587\u4EF6\u5DF2\u4E0D\u53EF\u7528\uFF0C\u4EC5\u7EDF\u8BA1\u53EF\u6838\u5BF9\u7528\u91CF` } : coverage?.complete === false ? coverage.counterGapCount ? { status: "unavailable", message: "Codex \u90E8\u5206\u5386\u53F2\u8BA1\u6570\u7F3A\u5931\uFF0C\u5F53\u524D\u4EC5\u5C55\u793A\u53EF\u6838\u5BF9\u7528\u91CF" } : { status: "loading", message: "\u6B63\u5728\u7B49\u5F85 Codex \u5386\u53F2\u8BB0\u5F55\u5199\u5165\u5B8C\u6210\uFF0C\u5F53\u524D\u4EC5\u5C55\u793A\u5B8C\u6574\u8BB0\u5F55" } : { status: "ready" }
  };
  const tag = (ledger2, engine) => (ledger2?.buckets || []).map((bucket) => ({ ...bucket, engine }));
  const old = piValue?.ledger;
  const ledger = {
    ...old || {},
    version: 2,
    generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    snapshotId: !codexValue && !("error" in codex) ? old?.snapshotId : createHash("sha256").update(JSON.stringify([old?.snapshotId, codexValue?.snapshotId, engineStatus])).digest("hex").slice(0, 24),
    buckets: [...tag(old || null, "pi"), ...tag(codexValue, "codex")],
    sessions: { ...old?.sessions, ...codexValue?.sessions },
    sources: { ...old?.sources, ...codexValue?.sources || {} },
    engineStatus
  };
  const aggregate = core.aggregate(ledger);
  const fields = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens", "messageCount", "calls", "records", "costNano", "unpricedTokens", "missingUsage"];
  ledger.totals = Object.fromEntries(fields.map((key) => [key, aggregate[key]]));
  core.validate(ledger);
  return { ledger, mode: piValue?.mode || "native-local" };
}
async function readUsageByEngine(operation, _readCodex, _refreshCodex = false) {
  const result = combineUsageLedgers(await settle(operation), { value: null });
  result.ledger.engineStatus = { ...result.ledger.engineStatus, codex: { status: "disabled", message: "Codex \u7EDF\u8BA1\u5DF2\u505C\u7528\uFF0C\u8BF7\u4F7F\u7528\u5B98\u65B9\u8D26\u53F7\u7EDF\u8BA1" } };
  return result;
}

// lib/usage-pricing.ts
import fs3 from "node:fs";
import path6 from "node:path";
import { getAgentDir as getAgentDir4, ModelRuntime } from "@earendil-works/pi-coding-agent";

// lib/model-runtime.ts
import {
  createAgentSessionServices,
  getAgentDir as getAgentDir2,
  SettingsManager as SettingsManager2
} from "@earendil-works/pi-coding-agent";

// lib/extension-cache-warmer.ts
import { existsSync as existsSync2, readdirSync, realpathSync } from "node:fs";
import { dirname as dirname2, join as join2, resolve } from "node:path";
import { performance as performance2 } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import {
  DefaultPackageManager,
  SettingsManager,
  getPackageDir
} from "@earendil-works/pi-coding-agent";
var WARMER_STATE_KEY = /* @__PURE__ */ Symbol.for("pi-web.extensionCacheWarmerState.v2");
function getWarmerState() {
  const bag = globalThis;
  if (!bag[WARMER_STATE_KEY]) {
    bag[WARMER_STATE_KEY] = {
      queue: Promise.resolve(),
      lastWarmedCwd: null,
      preTranspiledDirs: /* @__PURE__ */ new Set(),
      loaderPromise: null
    };
  }
  return bag[WARMER_STATE_KEY];
}
function yieldEventLoop(ms = 35) {
  return new Promise((resolveTick) => {
    setTimeout(resolveTick, ms);
  });
}
function isTestRuntime() {
  return process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT) || process.argv.includes("--test") || process.execArgv.some((arg) => arg === "--test" || arg.startsWith("--test="));
}
async function resolveSdkExtensionLoader() {
  const state = getWarmerState();
  if (!state.loaderPromise) {
    state.loaderPromise = (async () => {
      try {
        if (process.env.PI_PACKAGE_DIR) return null;
        const pkgDir = realpathSync(getPackageDir());
        const loaderUrl = pathToFileURL(join2(pkgDir, "dist/core/extensions/loader.js")).href;
        const mod = await import(
          /* webpackIgnore: true */
          loaderUrl
        );
        if (typeof mod.loadExtensionsCached !== "function") return null;
        return {
          loadExtensionsCached: mod.loadExtensionsCached,
          ...typeof mod.loadExtensions === "function" ? { loadExtensions: mod.loadExtensions } : {}
        };
      } catch {
        return null;
      }
    })();
  }
  return state.loaderPromise;
}
async function prewarmExtensionSubmodules(extPath, cwd, loadExtensions, preTranspiledDirs) {
  if (!loadExtensions || !extPath.endsWith(".ts")) return;
  const libDir = join2(dirname2(extPath), "lib");
  if (preTranspiledDirs.has(libDir) || !existsSync2(libDir)) return;
  preTranspiledDirs.add(libDir);
  let subFiles;
  try {
    subFiles = readdirSync(libDir).filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts")).sort().map((name) => join2(libDir, name));
  } catch {
    return;
  }
  if (subFiles.length < 6) return;
  for (const subFile of subFiles) {
    const t0 = performance2.now();
    await loadExtensions([subFile], cwd).catch(() => {
    });
    if (performance2.now() - t0 >= 10) {
      await yieldEventLoop(28);
    }
  }
  await yieldEventLoop(35);
}
async function warmCwdExtensionsOneByOne(cwd, agentDir) {
  const state = getWarmerState();
  const resolvedCwd = resolve(cwd);
  if (state.lastWarmedCwd === resolvedCwd) return;
  const loader = await resolveSdkExtensionLoader();
  if (!loader) return;
  const { loadExtensionsCached, loadExtensions } = loader;
  try {
    const pm = new DefaultPackageManager({
      cwd,
      agentDir,
      settingsManager: SettingsManager.create(cwd, agentDir)
    });
    const resolved = await pm.resolve(async () => "skip");
    const enabledPaths = resolved.extensions.filter((ext) => ext.enabled && !ext.path.startsWith("builtin:")).map((ext) => ext.path);
    await yieldEventLoop(25);
    for (const extPath of enabledPaths) {
      await prewarmExtensionSubmodules(extPath, cwd, loadExtensions, state.preTranspiledDirs);
      const startedAt = performance2.now();
      await loadExtensionsCached([extPath], cwd);
      if (performance2.now() - startedAt >= 12) {
        await yieldEventLoop(35);
      }
    }
    state.lastWarmedCwd = resolvedCwd;
    await yieldEventLoop(30);
  } catch {
  }
}
async function withYieldingExtensionServices(cwd, agentDir, options, run) {
  if (options.skip || isTestRuntime()) {
    return run();
  }
  const state = getWarmerState();
  let release;
  const prev = state.queue;
  state.queue = new Promise((resolveQueue) => {
    release = resolveQueue;
  });
  await prev.catch(() => {
  });
  try {
    await warmCwdExtensionsOneByOne(cwd, agentDir);
    return await run();
  } finally {
    release();
  }
}

// lib/model-runtime.ts
var MODEL_RUNTIME_CACHE_TTL_MS = 24 * 60 * 60 * 1e3;
var MODEL_RUNTIME_SWR_WINDOW_MS = 24 * 60 * 60 * 1e3;
async function createModelRuntimeWithExtensions() {
  const agentDir = getAgentDir2();
  const services = await withYieldingExtensionServices(
    agentDir,
    agentDir,
    {},
    () => createAgentSessionServices({
      cwd: agentDir,
      agentDir,
      resourceLoaderOptions: {
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        disabledBuiltinExtensions: ["mcp"]
      }
    })
  );
  return services.modelRuntime;
}

// lib/models-cache.ts
var MODELS_CACHE_STALE_MS = 5 * 6e4;
function getModelsCacheState() {
  if (!globalThis.__piModelsCacheState) {
    globalThis.__piModelsCacheState = {
      entries: /* @__PURE__ */ new Map(),
      inFlight: /* @__PURE__ */ new Map(),
      generation: 0,
      listeners: /* @__PURE__ */ new Set()
    };
  } else if (!globalThis.__piModelsCacheState.listeners) {
    globalThis.__piModelsCacheState.listeners = /* @__PURE__ */ new Set();
  }
  return globalThis.__piModelsCacheState;
}
function invalidateModelsCache() {
  const state = getModelsCacheState();
  state.generation += 1;
  state.entries.clear();
  state.inFlight.clear();
  globalThis.__piOnModelsCacheInvalidate?.();
  if (state.listeners) {
    for (const listener of state.listeners) {
      try {
        listener();
      } catch {
      }
    }
  }
}

// lib/model-catalog-refresh.ts
var CATALOG_REFRESH_TIMEOUT_MS = 15e3;
function serializeCatalogCost(cost) {
  if (!cost) return "";
  const input = cost.input ?? "";
  const output = cost.output ?? "";
  const cacheRead = cost.cacheRead ?? "";
  const cacheWrite = cost.cacheWrite ?? "";
  const tiers = Array.isArray(cost.tiers) ? JSON.stringify(cost.tiers) : "";
  return `${input}:${output}:${cacheRead}:${cacheWrite}:${tiers}`;
}
function modelCatalogSignature(models) {
  return models.map((model) => `${model.provider}\0${model.id}\0${model.name}\0${serializeCatalogCost(model.cost)}`).sort().join("\n");
}
function isModelNetworkDisabled() {
  return process.env.PI_OFFLINE !== void 0;
}
async function refreshModelCatalogs(options = {}) {
  if (isModelNetworkDisabled()) return { completed: false, changed: false, reason: "offline" };
  const timeout = AbortSignal.timeout(CATALOG_REFRESH_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let runtime;
  try {
    runtime = await createModelRuntimeWithExtensions();
  } catch {
    return { completed: false, changed: false, reason: "runtime" };
  }
  const before = modelCatalogSignature(runtime.getModels());
  let completed = false;
  try {
    const result = await runtime.refresh({
      ...options.providers ? { providers: options.providers } : {},
      force: true,
      signal
    });
    completed = !result.aborted && result.errors.size === 0;
  } catch {
    completed = false;
  }
  const changed = modelCatalogSignature(runtime.getModels()) !== before;
  if (changed) invalidateModelsCache();
  return { completed, changed };
}
function getPasses() {
  if (!globalThis.__piModelCatalogRefreshPasses) globalThis.__piModelCatalogRefreshPasses = /* @__PURE__ */ new Map();
  return globalThis.__piModelCatalogRefreshPasses;
}
function shareModelCatalogRefresh(options = {}) {
  const key = options.providers ? [...options.providers].sort().join(",") : "";
  const passes = getPasses();
  const running = passes.get(key);
  if (running) return running;
  const pass = refreshModelCatalogs({ ...options, signal: void 0 }).finally(() => {
    if (passes.get(key) === pass) passes.delete(key);
  });
  passes.set(key, pass);
  return pass;
}

// lib/model-pricing-sync.ts
var import_agent_state_mutex = __toESM(require_agent_state_mutex());
import { randomBytes } from "node:crypto";
import fs2 from "node:fs";
import path5 from "node:path";
import { getAgentDir as getAgentDir3 } from "@earendil-works/pi-coding-agent";

// lib/builtin-model-pricing.ts
import { existsSync as existsSync3, readdirSync as readdirSync2, readFileSync as readFileSync3 } from "node:fs";
import path3 from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var SUFFIX_RE = /-(?:xhigh|minimal|thinking|medium|high|low|max|fast)$/i;
var DEFAULT_PROVIDER_ORDER = ["openai-codex", "openai", "google", "google-gemini-cli", "google-vertex", "anthropic", "deepseek", "openrouter"];
var cachedCatalog = null;
function isValidNumber(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}
function sanitizeCost(raw) {
  if (!raw || typeof raw !== "object") return null;
  const c = raw;
  if (!isValidNumber(c.input) || !isValidNumber(c.output) || !isValidNumber(c.cacheRead) || !isValidNumber(c.cacheWrite)) {
    return null;
  }
  const out = {
    input: c.input,
    output: c.output,
    cacheRead: c.cacheRead,
    cacheWrite: c.cacheWrite
  };
  if (Array.isArray(c.tiers) && c.tiers.length > 0) {
    const validTiers = [];
    for (const t of c.tiers) {
      if (!t || typeof t !== "object") continue;
      const tr = t;
      if (isValidNumber(tr.inputTokensAbove) && isValidNumber(tr.input) && isValidNumber(tr.output) && isValidNumber(tr.cacheRead) && isValidNumber(tr.cacheWrite)) {
        validTiers.push({
          inputTokensAbove: tr.inputTokensAbove,
          input: tr.input,
          output: tr.output,
          cacheRead: tr.cacheRead,
          cacheWrite: tr.cacheWrite
        });
      }
    }
    if (validTiers.length > 0) out.tiers = validTiers;
  }
  return out;
}
function resolveBuiltinDataDir() {
  const metaResolve = import.meta.resolve;
  if (typeof metaResolve === "function") {
    try {
      const entry = fileURLToPath2(metaResolve("@earendil-works/pi-ai"));
      const candidate = path3.join(path3.dirname(entry), "providers", "data");
      if (existsSync3(candidate)) return candidate;
    } catch {
    }
  }
  const roots = [path3.dirname(fileURLToPath2(import.meta.url)), process.cwd()];
  for (const startDir of roots) {
    let cur = startDir;
    for (let i = 0; i < 8; i += 1) {
      const candidate = path3.join(cur, "node_modules", "@earendil-works", "pi-ai", "dist", "providers", "data");
      if (existsSync3(candidate)) return candidate;
      const parent = path3.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  throw new Error("Could not locate @earendil-works/pi-ai/dist/providers/data");
}
function loadBuiltinModelCatalog() {
  if (cachedCatalog) return cachedCatalog;
  const records = [];
  const dataDir = resolveBuiltinDataDir();
  for (const fileName of readdirSync2(dataDir).filter((n) => n.endsWith(".json")).sort()) {
    try {
      const parsed = JSON.parse(readFileSync3(path3.join(dataDir, fileName), "utf8"));
      for (const apiModels of Object.values(parsed)) {
        if (!apiModels || typeof apiModels !== "object" || Array.isArray(apiModels)) continue;
        for (const item of Object.values(apiModels)) {
          if (!item || typeof item !== "object" || Array.isArray(item)) continue;
          const rec = item;
          const id = typeof rec.id === "string" ? rec.id.trim() : "";
          const provider = typeof rec.provider === "string" ? rec.provider.trim() : fileName.replace(/\.json$/, "");
          const cost = sanitizeCost(rec.cost);
          if (!id || !provider || !cost) continue;
          if (cost.input === 0 && cost.output === 0 && cost.cacheRead === 0 && cost.cacheWrite === 0) continue;
          records.push({
            id,
            name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : id,
            provider,
            ...isValidNumber(rec.contextWindow) ? { contextWindow: rec.contextWindow } : {},
            ...isValidNumber(rec.maxTokens) ? { maxTokens: rec.maxTokens } : {},
            cost
          });
        }
      }
    } catch {
    }
  }
  cachedCatalog = records;
  return records;
}
function providerRank(provider, preferredProvider) {
  const pref = preferredProvider?.trim().toLowerCase();
  const p = provider.toLowerCase();
  if (pref && p === pref) return 0;
  const idx = DEFAULT_PROVIDER_ORDER.indexOf(p);
  return idx >= 0 ? idx + 1 : 99;
}
function normalizeCandidateIds(rawId) {
  const exact = rawId.trim().toLowerCase();
  const strippedPrefix = exact.includes("/") ? exact.slice(exact.lastIndexOf("/") + 1) : exact;
  const aliases = /* @__PURE__ */ new Set();
  if (strippedPrefix && strippedPrefix !== exact) aliases.add(strippedPrefix);
  let cur = strippedPrefix;
  for (let i = 0; i < 3; i += 1) {
    const next = cur.replace(SUFFIX_RE, "");
    if (!next || next === cur) break;
    aliases.add(next);
    cur = next;
  }
  return { exact, aliases: [...aliases] };
}
function findBuiltinModelPricing(modelId, preferredProvider) {
  const query = modelId.trim();
  if (!query) return null;
  const catalog = loadBuiltinModelCatalog();
  const { exact, aliases } = normalizeCandidateIds(query);
  const exactMatches = catalog.filter((rec) => rec.id.toLowerCase() === exact).sort((a, b) => providerRank(a.provider, preferredProvider) - providerRank(b.provider, preferredProvider));
  if (exactMatches.length > 0) {
    const best = exactMatches[0];
    return {
      provider: best.provider,
      modelId: best.id,
      name: best.name,
      ...best.contextWindow !== void 0 ? { contextWindow: best.contextWindow } : {},
      ...best.maxTokens !== void 0 ? { maxTokens: best.maxTokens } : {},
      cost: structuredClone(best.cost),
      matchedBy: "exact"
    };
  }
  for (const alias of aliases) {
    const aliasMatches = catalog.filter((rec) => rec.id.toLowerCase() === alias).sort((a, b) => providerRank(a.provider, preferredProvider) - providerRank(b.provider, preferredProvider));
    if (aliasMatches.length > 0) {
      const best = aliasMatches[0];
      return {
        provider: best.provider,
        modelId: best.id,
        name: best.name,
        ...best.contextWindow !== void 0 ? { contextWindow: best.contextWindow } : {},
        ...best.maxTokens !== void 0 ? { maxTokens: best.maxTokens } : {},
        cost: structuredClone(best.cost),
        matchedBy: "alias"
      };
    }
  }
  return null;
}

// lib/jsonc.ts
function stripJsonComments(input) {
  return input.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match) => {
    if (match[0] === '"') return match;
    return match[1] === "*" ? " " : "";
  }).replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (match, tail) => tail ?? (match[0] === '"' ? match : ""));
}
function parseJsonc(text) {
  return JSON.parse(stripJsonComments(text.replace(/^\uFEFF/, "")));
}

// lib/model-catalog.ts
var CONSENSUS_MIN_SHARE = 0.6;
var CONSENSUS_MIN_SUPPORT = 5;
var KNOWN_PROVIDER_HOSTS = {
  anthropic: ["api.anthropic.com"],
  google: ["generativelanguage.googleapis.com"],
  openai: ["api.openai.com"],
  openrouter: ["openrouter.ai"]
};
var SUPPORTED_INPUT_MODALITIES = /* @__PURE__ */ new Set(["text", "image"]);
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function cleanString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : void 0;
}
function optionalNonNegativeNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : void 0;
}
function optionalPositiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : void 0;
}
function readCost(value) {
  if (!isRecord(value)) return {};
  return {
    input: optionalNonNegativeNumber(value.input),
    output: optionalNonNegativeNumber(value.output),
    cacheRead: optionalNonNegativeNumber(value.cache_read),
    cacheWrite: optionalNonNegativeNumber(value.cache_write)
  };
}
function readInputModalities(value) {
  if (!isRecord(value) || !Array.isArray(value.input)) return void 0;
  const input = Array.from(new Set(value.input.filter((entry) => typeof entry === "string").map((entry) => entry.trim().toLocaleLowerCase()).filter((entry) => SUPPORTED_INPUT_MODALITIES.has(entry))));
  return input.length ? input : void 0;
}
function normalizeProvider(value) {
  return value.trim().toLocaleLowerCase().replace(/[^a-z0-9]/g, "");
}
function normalizeModelId(value) {
  return value.trim().toLocaleLowerCase().replace(/^models\//, "");
}
function hostname(value) {
  if (!value) return void 0;
  try {
    return new URL(value).hostname.toLocaleLowerCase().replace(/\.$/, "");
  } catch {
    return void 0;
  }
}
function hostMatches(actual, expected) {
  return actual === expected || actual.endsWith(`.${expected}`);
}
function providerMatches(entry, providerHint) {
  const normalizedHint = normalizeProvider(providerHint);
  if (!normalizedHint) return false;
  return normalizeProvider(entry.providerId) === normalizedHint || normalizeProvider(entry.providerName) === normalizedHint;
}
function baseUrlMatches(entry, baseUrl) {
  const actualHost = hostname(baseUrl);
  if (!actualHost) return false;
  const knownHosts = KNOWN_PROVIDER_HOSTS[normalizeProvider(entry.providerId)] ?? [];
  const providerHost = hostname(entry.providerBaseUrl);
  return [...knownHosts, ...providerHost ? [providerHost] : []].some((candidate) => hostMatches(actualHost, candidate));
}
function exactModelMatches(entry, query) {
  const normalizedQuery = normalizeModelId(query);
  if (!normalizedQuery) return false;
  const normalizedId = normalizeModelId(entry.id);
  const normalizedFullId = `${entry.providerId.toLocaleLowerCase()}/${normalizedId}`;
  return normalizedId === normalizedQuery || normalizedFullId === normalizedQuery;
}
function validPrice(entry) {
  return entry.cost.input !== void 0 && entry.cost.output !== void 0;
}
function modeValue(values, total, keyFor) {
  if (values.length === 0 || total <= 0) return void 0;
  const groups = /* @__PURE__ */ new Map();
  for (const value of values) {
    const key = keyFor(value);
    const current = groups.get(key);
    if (current) current.count += 1;
    else groups.set(key, { value, count: 1 });
  }
  const ranked = [...groups.values()].sort((a, b) => b.count - a.count);
  const winner = ranked[0];
  if (!winner || winner.count / total < CONSENSUS_MIN_SHARE) return void 0;
  if (ranked[1]?.count === winner.count) return void 0;
  return winner.value;
}
function modeNumber(values) {
  if (values.length === 0) return void 0;
  const groups = /* @__PURE__ */ new Map();
  for (const value of values) groups.set(value, (groups.get(value) ?? 0) + 1);
  const ranked = [...groups.entries()].sort((a, b) => b[1] - a[1]);
  if (!ranked[0] || ranked[1]?.[1] === ranked[0][1]) return void 0;
  return ranked[0][0];
}
function metadataFromEntry(entry) {
  return {
    name: entry.name,
    reasoning: entry.reasoning,
    input: entry.input,
    contextWindow: entry.contextWindow,
    maxTokens: entry.maxTokens
  };
}
function consensusMetadata(entries) {
  const total = entries.length;
  return {
    name: modeValue(entries.map((entry) => entry.name), total, (value) => value.toLocaleLowerCase()),
    reasoning: modeValue(
      entries.flatMap((entry) => entry.reasoning === void 0 ? [] : [entry.reasoning]),
      total,
      String
    ),
    input: modeValue(
      entries.flatMap((entry) => entry.input ? [entry.input] : []),
      total,
      (value) => [...value].sort().join(",")
    ),
    contextWindow: modeValue(
      entries.flatMap((entry) => entry.contextWindow === void 0 ? [] : [entry.contextWindow]),
      total,
      String
    ),
    maxTokens: modeValue(
      entries.flatMap((entry) => entry.maxTokens === void 0 ? [] : [entry.maxTokens]),
      total,
      String
    )
  };
}
function priceFromEntry(entry, method) {
  return {
    status: "reliable",
    method,
    cost: {
      input: entry.cost.input,
      output: entry.cost.output,
      cacheRead: entry.cost.cacheRead ?? 0,
      cacheWrite: entry.cost.cacheWrite ?? 0
    },
    providerId: entry.providerId,
    providerName: entry.providerName,
    support: 1,
    total: 1
  };
}
function consensusPrice(entries) {
  const priced = entries.filter(validPrice);
  if (priced.length === 0) {
    return { status: "unreliable", reason: "no-valid-price", support: 0, total: 0 };
  }
  if (priced.length === 1) {
    return { status: "unreliable", reason: "insufficient-support", support: 1, total: 1 };
  }
  const groups = /* @__PURE__ */ new Map();
  for (const entry of priced) {
    const key = JSON.stringify([entry.cost.input, entry.cost.output]);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  const ranked = [...groups.values()].sort((a, b) => b.length - a.length);
  const winner = ranked[0];
  if (!winner) {
    return { status: "unreliable", reason: "no-valid-price", support: 0, total: priced.length };
  }
  const hasConsensus = winner.length / priced.length >= CONSENSUS_MIN_SHARE || winner.length >= CONSENSUS_MIN_SUPPORT;
  if (ranked[1]?.length === winner.length || !hasConsensus) {
    return {
      status: "unreliable",
      reason: "conflict",
      support: winner.length,
      total: priced.length
    };
  }
  const cacheRead = modeNumber(winner.map((entry) => entry.cost.cacheRead ?? 0)) ?? 0;
  const cacheWrite = modeNumber(winner.map((entry) => entry.cost.cacheWrite ?? 0)) ?? 0;
  return {
    status: "reliable",
    method: "consensus",
    cost: {
      input: winner[0].cost.input,
      output: winner[0].cost.output,
      cacheRead,
      cacheWrite
    },
    support: winner.length,
    total: priced.length
  };
}
function flattenModelsDevCatalog(value) {
  if (!isRecord(value)) return [];
  const entries = [];
  for (const [providerId, rawProvider] of Object.entries(value)) {
    if (!isRecord(rawProvider) || !isRecord(rawProvider.models)) continue;
    const providerName = cleanString(rawProvider.name) ?? providerId;
    const providerBaseUrl = cleanString(rawProvider.api);
    for (const [fallbackId, rawModel] of Object.entries(rawProvider.models)) {
      if (!isRecord(rawModel)) continue;
      const id = cleanString(rawModel.id) ?? fallbackId;
      if (!id) continue;
      const name = cleanString(rawModel.name) ?? id;
      const entry = {
        key: `${providerId}/${id}`,
        providerId,
        providerName,
        id,
        name,
        cost: readCost(rawModel.cost)
      };
      if (providerBaseUrl) entry.providerBaseUrl = providerBaseUrl;
      if (typeof rawModel.reasoning === "boolean") entry.reasoning = rawModel.reasoning;
      const input = readInputModalities(rawModel.modalities);
      if (input) entry.input = input;
      if (isRecord(rawModel.limit)) {
        const contextWindow = optionalPositiveNumber(rawModel.limit.context);
        const maxTokens = optionalPositiveNumber(rawModel.limit.output);
        if (contextWindow !== void 0) entry.contextWindow = contextWindow;
        if (maxTokens !== void 0) entry.maxTokens = maxTokens;
      }
      entries.push(entry);
    }
  }
  return entries;
}
function recommendModelCatalogPreset(entries, query, providerHint = "", baseUrl = "") {
  const exactEntries = entries.filter((entry) => exactModelMatches(entry, query));
  if (exactEntries.length === 0) {
    return {
      exactMatches: 0,
      metadataMethod: "none",
      preset: {},
      price: { status: "unreliable", reason: "no-exact-match", support: 0, total: 0 }
    };
  }
  const providerEntries = exactEntries.filter((entry) => providerMatches(entry, providerHint));
  const baseUrlEntries = exactEntries.filter((entry) => baseUrlMatches(entry, baseUrl));
  const metadataEntry = providerEntries[0] ?? baseUrlEntries[0];
  const metadataMethod = providerEntries.length ? "provider" : baseUrlEntries.length ? "base-url" : "consensus";
  const preset = metadataEntry ? metadataFromEntry(metadataEntry) : consensusMetadata(exactEntries);
  const providerPrice = providerEntries.find(validPrice);
  const baseUrlPrice = baseUrlEntries.find(validPrice);
  const price = providerPrice ? priceFromEntry(providerPrice, "provider") : baseUrlPrice ? priceFromEntry(baseUrlPrice, "base-url") : consensusPrice(exactEntries);
  if (price.status === "reliable") preset.cost = price.cost;
  return {
    exactMatches: exactEntries.length,
    metadataMethod,
    matchedProviderId: metadataEntry?.providerId,
    matchedProviderName: metadataEntry?.providerName,
    preset,
    price
  };
}

// lib/pricing-catalog-store.ts
import fs from "node:fs";
import os2 from "node:os";
import path4 from "node:path";

// lib/token-cost-pricing.ts
var CURATED_MODEL_PRICING = {
  "gemini-4-hydrogen": { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0, source: "curated" },
  "gemini-4-argon": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "gemini-4-neon": { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0, source: "curated" },
  "gemini-4-carbon": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "gemini-3.8-flash-high": { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0, source: "curated" },
  "gemini-3.8-flash": { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0, source: "curated" },
  "gemini-2.0-flash": { input: 0.1, output: 0.4, cacheRead: 0.025, cacheWrite: 0.025, source: "curated" },
  "gemini-1.5-pro": { input: 1.25, output: 5, cacheRead: 0.3125, cacheWrite: 0.3125, source: "curated" },
  "deepseek-v4.1-flash": { input: 0.3, output: 1.2, cacheRead: 6e-3, cacheWrite: 0, source: "curated" },
  "deepseek-v4.1-flash-sg": { input: 0.3, output: 1.2, cacheRead: 6e-3, cacheWrite: 0, source: "curated" },
  "deepseek-v4-flash": { input: 0.27, output: 1.1, cacheRead: 6e-3, cacheWrite: 0, source: "curated" },
  "deepseek-flash": { input: 0.3, output: 1.2, cacheRead: 6e-3, cacheWrite: 0, source: "curated" },
  "deepseek-v4-pro": { input: 1.32, output: 3.96, cacheRead: 0.044, cacheWrite: 0, source: "curated" },
  "gpt-6.3-astra": { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10, source: "curated" },
  "gpt-6.2-astra": { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10, source: "curated" },
  "gpt-6.2-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, source: "curated" },
  "gpt-6.1-sol": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, source: "curated" },
  "gpt-6.1-terra": { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25, source: "curated" },
  "gpt-6-astra": { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5, source: "curated" },
  "gpt-6-sol": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, source: "curated" },
  "gpt-6-luna": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, source: "curated" },
  "gpt-5.6-sol": { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5, source: "curated" },
  "gpt-5.6-terra": { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2.5, source: "curated" },
  "gpt-5.6-luna": { input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25, source: "curated" },
  "max-model": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, source: "curated" },
  "glm-5.4": { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0, source: "curated" },
  "glm-5.3": { input: 1, output: 3.2, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "glm-5.3-flash": { input: 0.15, output: 0.5, cacheRead: 0.03, cacheWrite: 0, source: "curated" },
  "kimi-k3.1-pro": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "kimi-k3.1-pro-highspeed": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 0, source: "curated" },
  "kimi-k3": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 0, source: "curated" },
  "minimax-m4": { input: 0.8, output: 3.1, cacheRead: 0.055, cacheWrite: 0, source: "curated" },
  "minimax-m3.1-flash": { input: 0.15, output: 0.6, cacheRead: 0.015, cacheWrite: 0, source: "curated" },
  "grok-4.7": { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 0, source: "curated" },
  "step-5": { input: 1, output: 2.7, cacheRead: 0.1, cacheWrite: 0, source: "curated" },
  "hy4std": { input: 0.834, output: 2.5, cacheRead: 0.042, cacheWrite: 0, source: "curated" },
  "hy4flash": { input: 0.07, output: 0.281, cacheRead: 3e-3, cacheWrite: 0, source: "curated" },
  "hy4-flash": { input: 0.07, output: 0.281, cacheRead: 3e-3, cacheWrite: 0, source: "curated" },
  "hy4flash-free": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" },
  "gemma-4-31b-it": { input: 0.13, output: 0.38, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "inkling-2-mini": { input: 0.08, output: 0.32, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "mimo-v2.6-flash": { input: 0.14, output: 0.28, cacheRead: 3e-3, cacheWrite: 0, source: "curated" },
  "qwen3.8-27b": { input: 0.4, output: 1.2, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "qwen3.8-flash-next": { input: 0.15, output: 0.47, cacheRead: 0, cacheWrite: 0, source: "curated" },
  "qwen4-35b-a3b": { input: 0.06, output: 0.36, cacheRead: 3e-3, cacheWrite: 0, source: "curated" },
  "minicpm5-2b": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" },
  "minicpm-v-4.7-1b": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" },
  "minicpm-v-4.7-35b-a3b": { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" }
};
var SUFFIX_RE2 = /-(?:xhigh|minimal|thinking|medium|high|low|fast|sg)$/i;
function isPositivePricingRate(rate) {
  if (!rate) return false;
  return rate.input > 0 || rate.output > 0 || rate.cacheRead > 0 || rate.cacheWrite > 0;
}
function isExplicitFreeModel(modelId, provider) {
  const p = (provider ?? "").trim().toLowerCase();
  if (p === "sub2api_local" || p === "local" || p === "ollama") return true;
  const m = (modelId ?? "").trim().toLowerCase();
  return m.endsWith("-free") || m.endsWith(":free");
}
function candidateModelKeys(modelId, provider) {
  const raw = modelId.trim();
  if (!raw) return [];
  const lower = raw.toLowerCase();
  const base = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1) : raw;
  const baseLower = base.toLowerCase();
  const prov = (provider ?? "").trim();
  const provLower = prov.toLowerCase();
  const keys = [];
  const push = (k) => {
    if (k && !keys.includes(k)) keys.push(k);
  };
  if (prov) push(`${prov}/${base}`);
  if (provLower) push(`${provLower}/${baseLower}`);
  push(raw);
  push(lower);
  push(base);
  push(baseLower);
  let cur = baseLower;
  for (let i = 0; i < 3; i += 1) {
    const next = cur.replace(SUFFIX_RE2, "");
    if (!next || next === cur) break;
    push(next);
    cur = next;
  }
  return keys;
}
function normalizeRate(raw) {
  if (!raw || typeof raw !== "object") return null;
  const r = raw;
  const input = r.input;
  const output = r.output;
  const cacheRead = r.cacheRead ?? 0;
  const cacheWrite = r.cacheWrite ?? 0;
  if (typeof input !== "number" || !Number.isFinite(input) || input < 0 || typeof output !== "number" || !Number.isFinite(output) || output < 0 || typeof cacheRead !== "number" || !Number.isFinite(cacheRead) || cacheRead < 0 || typeof cacheWrite !== "number" || !Number.isFinite(cacheWrite) || cacheWrite < 0) {
    return null;
  }
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...typeof r.free === "boolean" ? { free: r.free } : {},
    ...typeof r.source === "string" ? { source: r.source } : {},
    ...typeof r.provider === "string" ? { provider: r.provider } : {},
    ...typeof r.modelId === "string" ? { modelId: r.modelId } : {},
    ...typeof r.tiered === "boolean" ? { tiered: r.tiered } : {}
  };
}
function resolvePricingRateFromMap(modelsMap, modelId, provider) {
  const id = typeof modelId === "string" ? modelId.trim() : "";
  if (!id) return null;
  if (isExplicitFreeModel(id, provider)) {
    return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, source: "curated" };
  }
  const keys = candidateModelKeys(id, provider);
  if (modelsMap && typeof modelsMap === "object") {
    const lowerIndex = /* @__PURE__ */ new Map();
    for (const [k, v] of Object.entries(modelsMap)) {
      const rate = normalizeRate(v);
      if (rate) lowerIndex.set(k.toLowerCase(), rate);
    }
    for (const key of keys) {
      const direct = normalizeRate(modelsMap[key]) ?? lowerIndex.get(key.toLowerCase()) ?? null;
      if (direct && (Boolean(direct.free) || isPositivePricingRate(direct))) return direct;
    }
  }
  for (const key of keys) {
    const curated = CURATED_MODEL_PRICING[key.toLowerCase()];
    if (curated) return curated;
  }
  return null;
}
function calculateTokenCostUsd(tokens, rate) {
  if (!tokens || !rate) return null;
  const input = typeof tokens.input === "number" && Number.isFinite(tokens.input) && tokens.input >= 0 ? tokens.input : 0;
  const output = typeof tokens.output === "number" && Number.isFinite(tokens.output) && tokens.output >= 0 ? tokens.output : 0;
  const cacheRead = typeof tokens.cacheRead === "number" && Number.isFinite(tokens.cacheRead) && tokens.cacheRead >= 0 ? tokens.cacheRead : 0;
  const cacheWrite = typeof tokens.cacheWrite === "number" && Number.isFinite(tokens.cacheWrite) && tokens.cacheWrite >= 0 ? tokens.cacheWrite : 0;
  const total = (input * rate.input + output * rate.output + cacheRead * rate.cacheRead + cacheWrite * rate.cacheWrite) / 1e6;
  return Number.isFinite(total) && total >= 0 ? total : null;
}

// lib/pricing-catalog-store.ts
var HALF_MONTH_REFRESH_MS = 15 * 24 * 60 * 60 * 1e3;
function getDefaultAgentDir() {
  const envDir = process.env.PI_CODING_AGENT_DIR;
  if (envDir && envDir.trim()) {
    const trimmed = envDir.trim();
    if (trimmed === "~") return os2.homedir();
    if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
      return path4.join(os2.homedir(), trimmed.slice(2));
    }
    return trimmed;
  }
  return path4.join(os2.homedir(), ".pi", "agent");
}
function getModelPricingCatalogPath(agentDir) {
  return path4.join(agentDir ?? getDefaultAgentDir(), "state", "model-pricing-catalog.json");
}
function readPersistedCatalogFile(catalogPath) {
  try {
    if (!fs.existsSync(catalogPath)) return null;
    const stat = fs.statSync(catalogPath);
    const cached = globalThis.__piPricingCatalogMemCache;
    if (cached && cached.path === catalogPath && cached.mtimeMs === stat.mtimeMs) {
      return cached.catalog;
    }
    const parsed = JSON.parse(fs.readFileSync(catalogPath, "utf-8"));
    if (!parsed || parsed.version !== 1 || typeof parsed.models !== "object" || !parsed.models) return null;
    const catalog = {
      version: 1,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date(stat.mtimeMs).toISOString(),
      nextUpdateAt: typeof parsed.nextUpdateAt === "string" ? parsed.nextUpdateAt : new Date(stat.mtimeMs + HALF_MONTH_REFRESH_MS).toISOString(),
      source: typeof parsed.source === "string" ? parsed.source : "persisted",
      models: parsed.models
    };
    globalThis.__piPricingCatalogMemCache = { path: catalogPath, mtimeMs: stat.mtimeMs, catalog };
    return catalog;
  } catch {
    return null;
  }
}
function isPricingCatalogDue(catalog, nowMs = Date.now()) {
  if (!catalog) return true;
  const updatedMs = Date.parse(catalog.updatedAt);
  if (!Number.isFinite(updatedMs)) return true;
  return nowMs - updatedMs >= HALF_MONTH_REFRESH_MS;
}
function readPersistedPricingCatalogSync(agentDir) {
  const catalogPath = getModelPricingCatalogPath(agentDir);
  const persisted = readPersistedCatalogFile(catalogPath);
  return {
    ...CURATED_MODEL_PRICING,
    ...persisted?.models ?? {}
  };
}
function readPricingCatalogMetaSync(agentDir) {
  const persisted = readPersistedCatalogFile(getModelPricingCatalogPath(agentDir));
  return {
    updatedAt: persisted?.updatedAt ?? null,
    nextUpdateAt: persisted?.nextUpdateAt ?? null
  };
}

// lib/model-pricing-sync.ts
var MODELS_DEV_URL = "https://models.dev/api.json";
var FETCH_TIMEOUT_MS = 15e3;
var SCHEDULER_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1e3;
function isValidNumber2(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}
function readPersistedPricingCatalogSync2(agentDir) {
  const catalogPath = getModelPricingCatalogPath(agentDir ?? getAgentDir3());
  const persisted = readPersistedCatalogFile(catalogPath);
  if (isPricingCatalogDue(persisted) && !agentDir && !isModelNetworkDisabled()) {
    void syncModelPricingCatalog({ force: false }).catch(() => {
    });
  }
  return {
    ...CURATED_MODEL_PRICING,
    ...persisted?.models ?? {}
  };
}
function writeJsonAtomic(filePath, data, options) {
  const dir = path5.dirname(filePath);
  fs2.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}`;
  const content = JSON.stringify(data, null, 2) + "\n";
  if (options?.privateMode) {
    fs2.writeFileSync(tmpPath, content, { encoding: "utf-8", mode: 384 });
    fs2.renameSync(tmpPath, filePath);
    try {
      fs2.chmodSync(filePath, 384);
    } catch {
    }
  } else {
    fs2.writeFileSync(tmpPath, content, "utf-8");
    fs2.renameSync(tmpPath, filePath);
  }
}
function sanitizeCost2(raw) {
  if (!raw || typeof raw !== "object") return null;
  const c = raw;
  if (!isValidNumber2(c.input) || !isValidNumber2(c.output)) return null;
  return {
    input: c.input,
    output: c.output,
    cacheRead: isValidNumber2(c.cacheRead) ? c.cacheRead : 0,
    cacheWrite: isValidNumber2(c.cacheWrite) ? c.cacheWrite : 0
  };
}
async function syncModelPricingCatalog(options = {}) {
  if (!options.agentDir && !options.fetchImpl && globalThis.__piPricingSyncInFlight) {
    return globalThis.__piPricingSyncInFlight;
  }
  const run = async () => {
    const nowMs = (options.now ?? Date.now)();
    const agentDir = options.agentDir ?? getAgentDir3();
    const catalogPath = getModelPricingCatalogPath(agentDir);
    const existing = readPersistedCatalogFile(catalogPath);
    if (!options.force && existing && !isPricingCatalogDue(existing, nowMs)) {
      return {
        updated: false,
        modelsCount: Object.keys(existing.models).length,
        modelsJsonUpdated: 0,
        updatedAt: existing.updatedAt,
        nextUpdateAt: existing.nextUpdateAt,
        remoteFetched: false
      };
    }
    const models = { ...CURATED_MODEL_PRICING };
    try {
      for (const rec of loadBuiltinModelCatalog()) {
        if (!models[rec.id] || !isPositivePricingRate(models[rec.id])) {
          models[rec.id] = {
            input: rec.cost.input,
            output: rec.cost.output,
            cacheRead: rec.cost.cacheRead,
            cacheWrite: rec.cost.cacheWrite,
            provider: rec.provider,
            modelId: rec.id,
            source: "pi-sdk",
            tiered: Boolean(rec.cost.tiers?.length)
          };
        }
      }
    } catch {
    }
    let remoteEntries = [];
    let remoteFetched = false;
    if (!isModelNetworkDisabled()) {
      try {
        const doFetch = options.fetchImpl ?? fetch;
        const response = await doFetch(MODELS_DEV_URL, {
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
        });
        if (response.ok) {
          remoteEntries = flattenModelsDevCatalog(await response.json());
          remoteFetched = remoteEntries.length > 0;
        }
      } catch {
      }
      if (!options.agentDir) {
        try {
          await shareModelCatalogRefresh();
        } catch {
        }
      }
    }
    if (remoteEntries.length > 0) {
      for (const entry of remoteEntries) {
        if (isValidNumber2(entry.cost.input) && isValidNumber2(entry.cost.output) && (entry.cost.input > 0 || entry.cost.output > 0)) {
          const shortId = entry.id.includes("/") ? entry.id.slice(entry.id.lastIndexOf("/") + 1) : entry.id;
          const rate = {
            input: entry.cost.input,
            output: entry.cost.output,
            cacheRead: isValidNumber2(entry.cost.cacheRead) ? entry.cost.cacheRead : 0,
            cacheWrite: isValidNumber2(entry.cost.cacheWrite) ? entry.cost.cacheWrite : 0,
            provider: entry.providerId,
            modelId: shortId,
            source: "models.dev"
          };
          if (!models[shortId] || models[shortId].source !== "manual") {
            models[shortId] = rate;
          }
        }
      }
    }
    const modelsJsonPath = path5.join(agentDir, "models.json");
    let modelsJsonUpdated = 0;
    if (fs2.existsSync(modelsJsonPath)) {
      const { withAgentStateLockSync } = import_agent_state_mutex.default;
      try {
        withAgentStateLockSync(agentDir, () => {
          if (!fs2.existsSync(modelsJsonPath)) return;
          const rawText = fs2.readFileSync(modelsJsonPath, "utf-8");
          const modelsDoc = parseJsonc(rawText);
          const providers = modelsDoc?.providers && typeof modelsDoc.providers === "object" ? modelsDoc.providers : {};
          let docModified = false;
          for (const [providerId, providerCfg] of Object.entries(providers)) {
            if (!providerCfg || typeof providerCfg !== "object") continue;
            const baseUrl = typeof providerCfg.baseUrl === "string" ? providerCfg.baseUrl : "";
            const list = Array.isArray(providerCfg.models) ? providerCfg.models : [];
            for (const modelEntry of list) {
              if (!modelEntry || typeof modelEntry !== "object") continue;
              const modelId = typeof modelEntry.id === "string" ? modelEntry.id.trim() : "";
              if (!modelId) continue;
              const existingCost = sanitizeCost2(modelEntry.cost);
              if (existingCost && isPositivePricingRate(existingCost)) {
                models[`${providerId}/${modelId}`] = { ...existingCost, provider: providerId, modelId, source: "manual" };
                models[modelId] = { ...existingCost, provider: providerId, modelId, source: "manual" };
                continue;
              }
              if (isExplicitFreeModel(modelId, providerId)) {
                const freeEntry = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, free: true, provider: providerId, modelId, source: "manual" };
                models[`${providerId}/${modelId}`] = freeEntry;
                if (isExplicitFreeModel(modelId)) {
                  models[modelId] = freeEntry;
                }
                continue;
              }
              let resolved = null;
              if (remoteEntries.length > 0) {
                const rec = recommendModelCatalogPreset(remoteEntries, modelId, providerId, baseUrl);
                if (rec.price.status === "reliable" && isPositivePricingRate(rec.price.cost)) {
                  resolved = { ...rec.price.cost, provider: providerId, modelId, source: "models.dev" };
                }
              }
              if (!resolved) {
                const builtin = findBuiltinModelPricing(modelId, providerId);
                if (builtin && isPositivePricingRate(builtin.cost)) {
                  resolved = { ...builtin.cost, provider: providerId, modelId, source: "pi-sdk" };
                }
              }
              if (!resolved) {
                resolved = resolvePricingRateFromMap(models, modelId, providerId);
              }
              if (resolved && isPositivePricingRate(resolved)) {
                models[`${providerId}/${modelId}`] = { ...resolved, provider: providerId, modelId };
                models[modelId] = { ...resolved, provider: providerId, modelId };
                if (options.updateModelsJson !== false) {
                  modelEntry.cost = {
                    input: resolved.input,
                    output: resolved.output,
                    cacheRead: resolved.cacheRead,
                    cacheWrite: resolved.cacheWrite
                  };
                  docModified = true;
                  modelsJsonUpdated += 1;
                }
              }
            }
            const overrides = providerCfg.modelOverrides && typeof providerCfg.modelOverrides === "object" ? providerCfg.modelOverrides : {};
            for (const [modelId, ov] of Object.entries(overrides)) {
              const ovCost = ov && typeof ov === "object" ? sanitizeCost2(ov.cost) : null;
              if (ovCost && isPositivePricingRate(ovCost)) {
                models[`${providerId}/${modelId}`] = { ...ovCost, provider: providerId, modelId, source: "manual" };
                models[modelId] = { ...ovCost, provider: providerId, modelId, source: "manual" };
              }
            }
          }
          if (docModified) {
            const backupPath = `${modelsJsonPath}.bak-before-pricing`;
            if (!fs2.existsSync(backupPath)) {
              fs2.writeFileSync(backupPath, rawText, { encoding: "utf-8", mode: 384 });
              try {
                fs2.chmodSync(backupPath, 384);
              } catch {
              }
            }
            writeJsonAtomic(modelsJsonPath, modelsDoc, { privateMode: true });
            if (!options.agentDir) invalidateModelsCache();
          }
        });
      } catch {
      }
    }
    const updatedAt = new Date(nowMs).toISOString();
    const nextUpdateAt = new Date(nowMs + HALF_MONTH_REFRESH_MS).toISOString();
    const payload = {
      version: 1,
      updatedAt,
      nextUpdateAt,
      source: remoteFetched ? "models.dev+pi-sdk+curated" : "pi-sdk+curated",
      models
    };
    writeJsonAtomic(catalogPath, payload);
    const stat = fs2.statSync(catalogPath);
    globalThis.__piPricingCatalogMemCache = { path: catalogPath, mtimeMs: stat.mtimeMs, catalog: payload };
    return {
      updated: true,
      modelsCount: Object.keys(models).length,
      modelsJsonUpdated,
      updatedAt,
      nextUpdateAt,
      remoteFetched
    };
  };
  if (!options.agentDir && !options.fetchImpl) {
    const p = run().finally(() => {
      globalThis.__piPricingSyncInFlight = void 0;
    });
    globalThis.__piPricingSyncInFlight = p;
    return p;
  }
  return run();
}
function ensureHalfMonthlyPricingScheduler() {
  if (typeof globalThis === "undefined") return;
  const catalogPath = getModelPricingCatalogPath();
  const persisted = readPersistedCatalogFile(catalogPath);
  if (isPricingCatalogDue(persisted) && !isModelNetworkDisabled()) {
    void syncModelPricingCatalog({ force: false }).catch(() => {
    });
  }
  if (!globalThis.__piHalfMonthlyPricingTimer) {
    const timer = setInterval(() => {
      const current = readPersistedCatalogFile(getModelPricingCatalogPath());
      if (isPricingCatalogDue(current) && !isModelNetworkDisabled()) {
        void syncModelPricingCatalog({ force: false }).catch(() => {
        });
      }
    }, SCHEDULER_CHECK_INTERVAL_MS);
    if (typeof timer.unref === "function") timer.unref();
    globalThis.__piHalfMonthlyPricingTimer = timer;
  }
}

// lib/usage-pricing.ts
var PRICING_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1e3;
var PRICING_RETRY_COOLDOWN_MS = 5 * 60 * 1e3;
function isValidPricingRate(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
function validateAndExtractCost(cost) {
  if (!cost || typeof cost !== "object") return null;
  const c = cost;
  if (!isValidPricingRate(c.input) || !isValidPricingRate(c.output) || !isValidPricingRate(c.cacheRead) || !isValidPricingRate(c.cacheWrite)) {
    return null;
  }
  const tiered = Array.isArray(c.tiers) && c.tiers.length > 0;
  return {
    input: c.input,
    output: c.output,
    cacheRead: c.cacheRead,
    cacheWrite: c.cacheWrite,
    tiered
  };
}
function areValidModelsPricing(models) {
  if (!models || typeof models !== "object") return false;
  const entries = Object.entries(models);
  if (entries.length === 0) return false;
  for (const [modelId, rate] of entries) {
    if (!rate || typeof rate !== "object") return false;
    if (rate.modelId !== modelId || typeof rate.provider !== "string" || !rate.provider) return false;
    if (!isValidPricingRate(rate.input) || !isValidPricingRate(rate.output) || !isValidPricingRate(rate.cacheRead) || !isValidPricingRate(rate.cacheWrite)) {
      return false;
    }
  }
  return true;
}
function hasExplicitCostField(cost) {
  if (!cost || typeof cost !== "object") return false;
  const c = cost;
  return isValidPricingRate(c.input) || isValidPricingRate(c.output) || isValidPricingRate(c.cacheRead) || isValidPricingRate(c.cacheWrite) || Array.isArray(c.tiers) && c.tiers.length > 0;
}
function readManualCostProviderKeys(modelsJsonPath) {
  const manualKeys = /* @__PURE__ */ new Set();
  try {
    const p = modelsJsonPath ?? path6.join(getAgentDir4(), "models.json");
    if (!fs3.existsSync(p)) return manualKeys;
    const content = fs3.readFileSync(p, "utf-8");
    const data = JSON.parse(content);
    const providers = data?.providers && typeof data.providers === "object" ? data.providers : {};
    for (const [providerName, providerConfig] of Object.entries(providers)) {
      if (!providerConfig || typeof providerConfig !== "object") continue;
      if (providerConfig.modelOverrides && typeof providerConfig.modelOverrides === "object") {
        for (const [modelId, override] of Object.entries(providerConfig.modelOverrides)) {
          if (override && typeof override === "object" && "cost" in override && hasExplicitCostField(override.cost)) {
            manualKeys.add(`${providerName}\0${modelId}`);
          }
        }
      }
      if (Array.isArray(providerConfig.models)) {
        for (const m of providerConfig.models) {
          if (m && typeof m === "object" && typeof m.id === "string" && "cost" in m && hasExplicitCostField(m.cost)) {
            manualKeys.add(`${providerName}\0${m.id}`);
          }
        }
      }
    }
  } catch {
  }
  return manualKeys;
}
function getStoredCheckedAt(modelsStorePath) {
  try {
    const p = modelsStorePath ?? path6.join(getAgentDir4(), "models-store.json");
    if (!fs3.existsSync(p)) return null;
    const content = fs3.readFileSync(p, "utf-8");
    const data = JSON.parse(content);
    const checkedAt = data?.["openai-codex"]?.checkedAt;
    return typeof checkedAt === "number" && Number.isFinite(checkedAt) && checkedAt > 0 ? checkedAt : null;
  } catch {
    return null;
  }
}
function getFileMtime(filePath) {
  try {
    if (!filePath || !fs3.existsSync(filePath)) return 0;
    return fs3.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}
function getModelsJsonMtime(modelsJsonPath) {
  return getFileMtime(modelsJsonPath ?? path6.join(getAgentDir4(), "models.json"));
}
function getModelsStoreMtime(modelsStorePath) {
  return getFileMtime(modelsStorePath ?? path6.join(getAgentDir4(), "models-store.json"));
}
function buildPricingModels(runtimeModels, manualCostModelIds, manualProviderModelKeys) {
  const result = {};
  const isManual = (provider, id) => {
    if (manualProviderModelKeys) {
      return manualProviderModelKeys.has(`${provider}\0${id}`);
    }
    if (!manualCostModelIds) return false;
    const key = `${provider}\0${id}`;
    if (manualCostModelIds instanceof Set) return manualCostModelIds.has(key) || manualCostModelIds.has(id);
    if (manualCostModelIds instanceof Map) return manualCostModelIds.has(key) || manualCostModelIds.has(id);
    return false;
  };
  for (const m of runtimeModels) {
    const sdkCost = validateAndExtractCost(m.cost);
    if (!sdkCost) continue;
    const manual = isManual(m.provider, m.id);
    if (m.provider !== "openai-codex" && !manual) continue;
    const existing = result[m.id];
    if (existing?.source === "manual" && !manual) continue;
    result[m.id] = {
      input: sdkCost.input,
      output: sdkCost.output,
      cacheRead: sdkCost.cacheRead,
      cacheWrite: sdkCost.cacheWrite,
      source: manual ? "manual" : "pi-sdk",
      provider: m.provider,
      modelId: m.id,
      tiered: sdkCost.tiered
    };
  }
  return result;
}
var UsagePricingManager = class {
  constructor(options = {}) {
    this.cachedSnapshot = null;
    this.modelsJsonMtimeMs = -1;
    this.modelsStoreMtimeMs = -1;
    this.modelsStoreCheckedAt = null;
    // SDK checkedAt records attempts (including failed HTTP reads), not successful updates.
    this.lastRefreshedAt = 0;
    this.lastVerifiedRefreshedAt = 0;
    this.lastAttemptedAt = 0;
    this.refreshPromise = null;
    this.lastRefreshError = null;
    this.initOrSyncPromise = null;
    this.now = options.now ?? (() => Date.now());
    this.runtimeFactory = options.runtimeFactory ?? (() => ModelRuntime.create({ refreshOnCreate: false }));
    this.refreshFn = options.refreshFn ?? shareModelCatalogRefresh;
    this.modelsJsonPath = options.modelsJsonPath;
    this.modelsStorePath = options.modelsStorePath;
    this.initialCheckedAt = options.initialCheckedAt;
    this.isOffline = options.isOffline ?? isModelNetworkDisabled;
    this.isolatedForTesting = Boolean(
      options.runtimeFactory || options.refreshFn || options.modelsJsonPath !== void 0 || options.modelsStorePath !== void 0 || options.initialCheckedAt !== void 0
    );
  }
  invalidate() {
    this.cachedSnapshot = null;
    this.modelsJsonMtimeMs = -1;
    this.modelsStoreMtimeMs = -1;
    this.modelsStoreCheckedAt = null;
    this.lastVerifiedRefreshedAt = 0;
    this.initOrSyncPromise = null;
  }
  async getPricing() {
    const offline = this.isOffline();
    const currentJsonMtime = getModelsJsonMtime(this.modelsJsonPath);
    const currentStoreMtime = this.modelsStorePath !== void 0 ? getModelsStoreMtime(this.modelsStorePath) : this.initialCheckedAt !== void 0 ? 0 : getModelsStoreMtime();
    const currentStoredCheckedAt = this.modelsStorePath !== void 0 ? getStoredCheckedAt(this.modelsStorePath) : this.initialCheckedAt !== void 0 ? this.initialCheckedAt : getStoredCheckedAt();
    const needsInit = !this.cachedSnapshot;
    const needsJsonSync = currentJsonMtime !== this.modelsJsonMtimeMs;
    const needsStoreSync = currentStoreMtime !== this.modelsStoreMtimeMs || currentStoredCheckedAt !== null && currentStoredCheckedAt !== this.modelsStoreCheckedAt;
    if (needsInit || needsJsonSync || needsStoreSync) {
      if (!this.initOrSyncPromise) {
        this.initOrSyncPromise = this.syncRuntimeState({
          currentJsonMtime,
          currentStoreMtime,
          currentStoredCheckedAt,
          offline
        }).finally(() => {
          this.initOrSyncPromise = null;
        });
      }
      await this.initOrSyncPromise;
    }
    const needsRefresh = this.lastRefreshError ? this.now() - this.lastAttemptedAt >= PRICING_RETRY_COOLDOWN_MS : this.now() - this.lastRefreshedAt >= PRICING_REFRESH_INTERVAL_MS;
    if (!offline && needsRefresh && !this.refreshPromise) {
      this.triggerBackgroundRefresh();
    }
    const refreshStatus = offline ? { state: "offline" } : this.refreshPromise ? { state: "refreshing" } : this.lastRefreshError ? {
      state: "error",
      attemptedAt: this.lastRefreshError.attemptedAt,
      message: this.lastRefreshError.message
    } : {
      state: this.lastVerifiedRefreshedAt > 0 && this.now() - this.lastRefreshedAt < PRICING_REFRESH_INTERVAL_MS ? "current" : "cached"
    };
    const snapshot = this.cachedSnapshot ?? {
      version: 1,
      currency: "USD",
      unit: "per_1m_tokens",
      updatedAt: null,
      refresh: refreshStatus,
      models: {}
    };
    if (this.isolatedForTesting) {
      return {
        version: 1,
        currency: "USD",
        unit: "per_1m_tokens",
        updatedAt: snapshot.updatedAt,
        refresh: refreshStatus,
        models: { ...snapshot.models }
      };
    }
    ensureHalfMonthlyPricingScheduler();
    const persistedModels = readPersistedPricingCatalogSync2();
    const meta = readPricingCatalogMetaSync();
    const mergedModels = {};
    for (const [id, rate] of Object.entries(persistedModels)) {
      mergedModels[id] = {
        input: rate.input,
        output: rate.output,
        cacheRead: rate.cacheRead,
        cacheWrite: rate.cacheWrite,
        source: rate.source || "curated",
        provider: rate.provider || "curated",
        modelId: rate.modelId || id,
        tiered: Boolean(rate.tiered)
      };
    }
    for (const [id, rate] of Object.entries(snapshot.models)) {
      const existing = mergedModels[id];
      if (!existing || rate.source === "manual" || isPositivePricingRate(rate) || !isPositivePricingRate(existing)) {
        mergedModels[id] = rate;
      }
    }
    return {
      version: 1,
      currency: "USD",
      unit: "per_1m_tokens",
      updatedAt: meta.updatedAt ?? snapshot.updatedAt,
      ...meta.nextUpdateAt ? { nextUpdateAt: meta.nextUpdateAt } : {},
      refresh: refreshStatus,
      models: mergedModels
    };
  }
  async syncRuntimeState(params) {
    const {
      currentJsonMtime,
      currentStoreMtime,
      currentStoredCheckedAt,
      offline
    } = params;
    let freshModels = null;
    try {
      const runtime = await this.runtimeFactory();
      const manualProviderKeys = readManualCostProviderKeys(this.modelsJsonPath);
      const built = buildPricingModels(runtime.getModels(), void 0, manualProviderKeys);
      if (areValidModelsPricing(built)) {
        freshModels = built;
      }
    } catch {
      freshModels = null;
    }
    if (freshModels) {
      this.modelsJsonMtimeMs = currentJsonMtime;
      this.modelsStoreMtimeMs = currentStoreMtime;
      const isNewStoreCheckedAt = currentStoredCheckedAt !== null && currentStoredCheckedAt !== this.modelsStoreCheckedAt;
      this.modelsStoreCheckedAt = currentStoredCheckedAt;
      if (isNewStoreCheckedAt && currentStoredCheckedAt > 0) {
        this.lastRefreshedAt = currentStoredCheckedAt;
      }
      if (this.cachedSnapshot && JSON.stringify(this.cachedSnapshot.models) !== JSON.stringify(freshModels)) {
        this.lastVerifiedRefreshedAt = 0;
      }
      const updatedAt = this.lastVerifiedRefreshedAt > 0 ? new Date(this.lastVerifiedRefreshedAt).toISOString() : null;
      if (this.cachedSnapshot) {
        this.cachedSnapshot.models = freshModels;
        this.cachedSnapshot.updatedAt = updatedAt;
      } else {
        const isFresh = this.lastVerifiedRefreshedAt > 0 && this.now() - this.lastRefreshedAt < PRICING_REFRESH_INTERVAL_MS;
        this.cachedSnapshot = {
          version: 1,
          currency: "USD",
          unit: "per_1m_tokens",
          updatedAt,
          refresh: {
            state: offline ? "offline" : isFresh ? "current" : "cached"
          },
          models: freshModels
        };
      }
    } else {
      if (!this.cachedSnapshot) {
        if (currentStoredCheckedAt && this.lastRefreshedAt === 0) {
          this.lastRefreshedAt = currentStoredCheckedAt;
        }
        this.cachedSnapshot = {
          version: 1,
          currency: "USD",
          unit: "per_1m_tokens",
          updatedAt: null,
          refresh: {
            state: offline ? "offline" : "error",
            message: "Failed to initialize valid pricing models from runtime"
          },
          models: {}
        };
      }
    }
  }
  triggerBackgroundRefresh() {
    const attemptTime = this.now();
    this.lastAttemptedAt = attemptTime;
    const attemptedAt = new Date(attemptTime).toISOString();
    const promise = (async () => {
      try {
        const result = await this.refreshFn({ providers: ["openai-codex"] });
        if (result.completed) {
          let freshModels = null;
          try {
            const freshRuntime = await this.runtimeFactory();
            const manualProviderKeys = readManualCostProviderKeys(this.modelsJsonPath);
            const built = buildPricingModels(freshRuntime.getModels(), void 0, manualProviderKeys);
            if (areValidModelsPricing(built)) {
              freshModels = built;
            }
          } catch {
            freshModels = null;
          }
          if (freshModels) {
            const finishTime = this.now();
            this.lastRefreshedAt = finishTime;
            this.lastVerifiedRefreshedAt = finishTime;
            this.lastRefreshError = null;
            this.modelsJsonMtimeMs = getModelsJsonMtime(this.modelsJsonPath);
            this.modelsStoreMtimeMs = this.modelsStorePath !== void 0 || this.initialCheckedAt === void 0 ? getModelsStoreMtime(this.modelsStorePath) : 0;
            this.modelsStoreCheckedAt = this.modelsStorePath !== void 0 || this.initialCheckedAt === void 0 ? getStoredCheckedAt(this.modelsStorePath) : this.initialCheckedAt;
            if (this.cachedSnapshot) {
              this.cachedSnapshot = {
                version: 1,
                currency: "USD",
                unit: "per_1m_tokens",
                updatedAt: new Date(finishTime).toISOString(),
                refresh: {
                  state: "current"
                },
                models: freshModels
              };
            }
          } else {
            this.lastRefreshError = {
              attemptedAt,
              message: "Refreshed catalog contains empty or invalid pricing models"
            };
          }
        } else {
          const message = result.reason ? `Refresh skipped: ${result.reason}` : "Refresh failed to complete";
          this.lastRefreshError = { attemptedAt, message };
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.lastRefreshError = { attemptedAt, message };
      } finally {
        this.refreshPromise = null;
      }
    })();
    this.refreshPromise = promise;
  }
  async getModelPricing(modelId) {
    const snapshot = await this.getPricing();
    return snapshot.models[modelId];
  }
  getRunningRefreshPromise() {
    return this.refreshPromise;
  }
};
function getDefaultManager() {
  if (!globalThis.__piDefaultUsagePricingManager) {
    globalThis.__piDefaultUsagePricingManager = new UsagePricingManager();
  }
  return globalThis.__piDefaultUsagePricingManager;
}
function getUsagePricing() {
  return getDefaultManager().getPricing();
}

// lib/execution-engines/acp-history-usage.ts
var MIN_VALID_EPOCH_MS = Date.UTC(2020, 0, 1);
var MAX_VALID_EPOCH_MS = Date.UTC(2100, 0, 1);
function resolveAcpPricingRate(modelId) {
  const normalized = typeof modelId === "string" ? modelId.trim() : "";
  if (!normalized) return null;
  const pricingMap = readPersistedPricingCatalogSync();
  return resolvePricingRateFromMap(pricingMap, normalized, "antigravity-acp") ?? resolvePricingRateFromMap(pricingMap, normalized, void 0);
}
function enrichAcpUsageWithCost(usage, modelId) {
  const recordedTotal = usage.cost?.total;
  if (typeof recordedTotal === "number" && Number.isFinite(recordedTotal) && recordedTotal > 0) {
    return usage;
  }
  const rate = resolveAcpPricingRate(modelId);
  if (!rate || !isPositivePricingRate(rate)) return usage;
  const input = Math.max(0, usage.input ?? 0);
  const output = Math.max(0, usage.output ?? 0);
  const cacheRead = Math.max(0, usage.cacheRead ?? 0);
  const cacheWrite = Math.max(0, usage.cacheWrite ?? 0);
  const inputCost = input * rate.input / 1e6;
  const outputCost = output * rate.output / 1e6;
  const cacheReadCost = cacheRead * rate.cacheRead / 1e6;
  const cacheWriteCost = cacheWrite * rate.cacheWrite / 1e6;
  const total = calculateTokenCostUsd(usage, rate) ?? inputCost + outputCost + cacheReadCost + cacheWriteCost;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    cost: {
      input: inputCost,
      output: outputCost,
      cacheRead: cacheReadCost,
      cacheWrite: cacheWriteCost,
      total
    }
  };
}

// lib/execution-engines/acp-session-journal.ts
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join as join3 } from "node:path";
import { getAgentDir as getAgentDir5 } from "@earendil-works/pi-coding-agent";
var MAX_JOURNAL_IMAGE_BYTES = 20 * 1024 * 1024;
var MAX_CACHED_MESSAGES_JSON_BYTES = 24 * 1024 * 1024;
function resolveJournalDir() {
  return join3(getAgentDir5(), "acp-journals");
}
function isValidImage(img) {
  if (!img || typeof img !== "object") return false;
  const o = img;
  return typeof o.mimeType === "string" && o.mimeType.length > 0 && typeof o.data === "string" && o.data.length > 0;
}
function normalizeJournal(rawSessionId, parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed;
  if (obj.version !== 1) return null;
  const userTurns = Array.isArray(obj.userTurns) ? obj.userTurns.filter((u) => Boolean(u && typeof u === "object" && typeof u.text === "string")).map((u) => ({
    turnIndex: typeof u.turnIndex === "number" && Number.isFinite(u.turnIndex) ? u.turnIndex : 0,
    ...typeof u.requestId === "string" && u.requestId ? { requestId: u.requestId } : {},
    text: u.text,
    ...Array.isArray(u.images) && u.images.some(isValidImage) ? { images: u.images.filter(isValidImage).map((img) => ({ mimeType: img.mimeType, data: img.data })) } : {},
    timestamp: typeof u.timestamp === "number" && Number.isFinite(u.timestamp) ? u.timestamp : Date.now()
  })) : [];
  const turnMetrics = Array.isArray(obj.turnMetrics) ? obj.turnMetrics.filter((m) => Boolean(m && typeof m === "object" && typeof m.turnIndex === "number")) : [];
  return {
    version: 1,
    rawSessionId: typeof obj.rawSessionId === "string" && obj.rawSessionId ? obj.rawSessionId : rawSessionId,
    cwd: typeof obj.cwd === "string" && obj.cwd ? obj.cwd : "/workspace",
    ...typeof obj.title === "string" && obj.title ? { title: obj.title } : {},
    ...obj.titleLocked === true ? { titleLocked: true } : {},
    ...typeof obj.modelId === "string" && obj.modelId ? { modelId: obj.modelId } : {},
    ...typeof obj.thinkingLevel === "string" && obj.thinkingLevel ? { thinkingLevel: obj.thinkingLevel } : {},
    ...typeof obj.modeId === "string" && obj.modeId ? { modeId: obj.modeId } : {},
    updatedAt: typeof obj.updatedAt === "string" && obj.updatedAt ? obj.updatedAt : (/* @__PURE__ */ new Date()).toISOString(),
    userTurns,
    turnMetrics,
    ...obj.latestContextUsage !== void 0 ? { latestContextUsage: obj.latestContextUsage } : {},
    ...Array.isArray(obj.viewedTurnIds) ? { viewedTurnIds: obj.viewedTurnIds.filter((v) => typeof v === "string") } : {},
    ...Array.isArray(obj.cachedMessages) ? {
      cachedMessages: obj.cachedMessages.filter(
        (m) => Boolean(m && typeof m === "object" && !Array.isArray(m) && typeof m.role === "string")
      )
    } : {},
    ...typeof obj.cachedDbMtimeMs === "number" && Number.isFinite(obj.cachedDbMtimeMs) ? { cachedDbMtimeMs: obj.cachedDbMtimeMs } : {},
    ...typeof obj.cachedDbSize === "number" && Number.isFinite(obj.cachedDbSize) ? { cachedDbSize: obj.cachedDbSize } : {},
    ...obj.cachedPromptEntryIds && typeof obj.cachedPromptEntryIds === "object" && !Array.isArray(obj.cachedPromptEntryIds) ? {
      cachedPromptEntryIds: Object.fromEntries(
        Object.entries(obj.cachedPromptEntryIds).filter(
          (pair) => typeof pair[0] === "string" && typeof pair[1] === "string"
        )
      )
    } : {}
  };
}
async function readAllAcpSessionJournals() {
  const out = /* @__PURE__ */ new Map();
  let entries;
  try {
    entries = await readdir(resolveJournalDir());
  } catch {
    return out;
  }
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    try {
      const raw = await readFile(join3(resolveJournalDir(), name), "utf8");
      const parsed = normalizeJournal(name.slice(0, -5), JSON.parse(raw));
      if (parsed) out.set(parsed.rawSessionId, parsed);
    } catch {
    }
  }
  return out;
}

// lib/execution-engines/acp-usage-ledger.ts
function emptyBucket() {
  return {
    sessions: 0,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    costUsd: 0
  };
}
async function readAcpUsageSnapshot() {
  const journals = await readAllAcpSessionJournals().catch(() => /* @__PURE__ */ new Map());
  const totals = emptyBucket();
  const byModel = {};
  const byDay = {};
  const modelSessions = /* @__PURE__ */ new Map();
  const daySessions = /* @__PURE__ */ new Map();
  for (const journal of journals.values()) {
    let countedSession = false;
    for (const metric of journal.turnMetrics) {
      if (metric.inherited) continue;
      countedSession = true;
      const u = metric.usage;
      const input = u?.input ?? 0;
      const output = u?.output ?? 0;
      const cacheRead = u?.cacheRead ?? 0;
      const cacheWrite = u?.cacheWrite ?? 0;
      const total = input + output + cacheRead + cacheWrite;
      const modelKey = metric.modelId || journal.modelId || "unknown";
      const cost = u ? enrichAcpUsageWithCost(u, modelKey).cost?.total ?? 0 : 0;
      const rawDate = new Date(metric.completedAt || metric.startedAt || journal.updatedAt);
      const dayKey = Number.isFinite(rawDate.getTime()) ? rawDate.toISOString().slice(0, 10) : (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
      totals.turns += 1;
      totals.inputTokens += input;
      totals.outputTokens += output;
      totals.cacheReadTokens += cacheRead;
      totals.cacheWriteTokens += cacheWrite;
      totals.totalTokens += total;
      totals.costUsd += cost;
      const mBucket = byModel[modelKey] ??= emptyBucket();
      mBucket.turns += 1;
      mBucket.inputTokens += input;
      mBucket.outputTokens += output;
      mBucket.cacheReadTokens += cacheRead;
      mBucket.cacheWriteTokens += cacheWrite;
      mBucket.totalTokens += total;
      mBucket.costUsd += cost;
      const mSet = modelSessions.get(modelKey) ?? /* @__PURE__ */ new Set();
      mSet.add(journal.rawSessionId);
      modelSessions.set(modelKey, mSet);
      const dBucket = byDay[dayKey] ??= emptyBucket();
      dBucket.turns += 1;
      dBucket.inputTokens += input;
      dBucket.outputTokens += output;
      dBucket.cacheReadTokens += cacheRead;
      dBucket.cacheWriteTokens += cacheWrite;
      dBucket.totalTokens += total;
      dBucket.costUsd += cost;
      const dSet = daySessions.get(dayKey) ?? /* @__PURE__ */ new Set();
      dSet.add(journal.rawSessionId);
      daySessions.set(dayKey, dSet);
    }
    if (countedSession) {
      totals.sessions += 1;
    }
  }
  for (const [k, s] of modelSessions.entries()) {
    byModel[k].sessions = s.size;
  }
  for (const [k, s] of daySessions.entries()) {
    byDay[k].sessions = s.size;
  }
  return {
    engine: "acp",
    status: {
      status: "ready",
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    },
    totals,
    byModel,
    byDay
  };
}

// lib/usage-ledger-worker-entry.ts
if (!parentPort) throw new Error("Usage ledger worker requires a parent port");
var port = parentPort;
var ENCODED_RESPONSE_TTL_MS = 5e3;
var ACP_SNAPSHOT_TTL_MS = 5e3;
var TIMELINE_RETENTION_DAYS = 3;
var cachedEncoded = null;
var cachedAcpSnapshot = null;
var getFlight = null;
var refreshFlight = null;
function beijingCutoffDay(nowMs) {
  return new Date(nowMs - TIMELINE_RETENTION_DAYS * 864e5 + 8 * 36e5).toISOString().slice(0, 10);
}
function stripHistoricalBucketTimelines(ledger, cutoffDay) {
  if (!Array.isArray(ledger.buckets) || ledger.buckets.length === 0) return ledger;
  let strippedAny = false;
  const nextBuckets = ledger.buckets.map((rawBucket) => {
    if (!rawBucket || typeof rawBucket !== "object") return rawBucket;
    const b = rawBucket;
    if (Array.isArray(b.timeline) && typeof b.day === "string" && b.day !== "unknown" && /^\d{4}-\d{2}-\d{2}$/.test(b.day) && b.day < cutoffDay) {
      strippedAny = true;
      const copy = { ...b };
      delete copy.timeline;
      return copy;
    }
    return rawBucket;
  });
  return strippedAny ? { ...ledger, buckets: nextBuckets } : ledger;
}
async function readCachedAcpUsage() {
  const now = Date.now();
  if (cachedAcpSnapshot && cachedAcpSnapshot.expiresAt > now) {
    return cachedAcpSnapshot.value;
  }
  try {
    const value = await readAcpUsageSnapshot();
    cachedAcpSnapshot = { value, expiresAt: Date.now() + ACP_SNAPSHOT_TTL_MS };
    return value;
  } catch {
    console.warn("[usage-ledger] ACP usage snapshot unavailable");
    return cachedAcpSnapshot?.value;
  }
}
async function buildEncodedResponse(refresh) {
  let mode = process.env.PI_USAGE_DATA_DIR?.trim() ? "legacy-central" : "native-local";
  try {
    const now = Date.now();
    const cutoffDay = beijingCutoffDay(now);
    if (!refresh) {
      const quickSource = await getUsageLedger();
      mode = quickSource.mode;
      if (cachedEncoded && cachedEncoded.expiresAt > now && cachedEncoded.sourceLedger === quickSource.ledger && cachedEncoded.mode === quickSource.mode && cachedEncoded.refreshStatus === quickSource.refreshStatus && cachedEncoded.cutoffDay === cutoffDay) {
        return { mode, bytes: cachedEncoded.bytes, status: 200 };
      }
      const slimSource = {
        ...quickSource,
        ledger: stripHistoricalBucketTimelines(quickSource.ledger, cutoffDay)
      };
      const [combined2, pricing2, acpUsage2] = await Promise.all([
        readUsageByEngine(async () => slimSource, void 0, false),
        getUsagePricing().catch(() => {
          console.warn("[usage-ledger] Pricing snapshot unavailable");
          return void 0;
        }),
        readCachedAcpUsage()
      ]);
      mode = combined2.mode;
      const existingEngineStatus2 = combined2.ledger.engineStatus && typeof combined2.ledger.engineStatus === "object" && !Array.isArray(combined2.ledger.engineStatus) ? combined2.ledger.engineStatus : {};
      const payload2 = {
        ...combined2.ledger,
        ...pricing2 ? { pricing: pricing2 } : {},
        ...acpUsage2 ? {
          acpUsage: acpUsage2,
          engineStatus: {
            ...existingEngineStatus2,
            acp: acpUsage2.status
          }
        } : {}
      };
      const bytes2 = new TextEncoder().encode(JSON.stringify(payload2));
      cachedEncoded = {
        sourceLedger: quickSource.ledger,
        mode: quickSource.mode,
        refreshStatus: quickSource.refreshStatus,
        cutoffDay,
        expiresAt: Date.now() + ENCODED_RESPONSE_TTL_MS,
        bytes: bytes2
      };
      return { mode, bytes: bytes2, status: 200 };
    }
    cachedEncoded = null;
    cachedAcpSnapshot = null;
    const freshSource = await refreshUsageLedger();
    mode = freshSource.mode;
    const slimFresh = {
      ...freshSource,
      ledger: stripHistoricalBucketTimelines(freshSource.ledger, cutoffDay)
    };
    const [combined, pricing, acpUsage] = await Promise.all([
      readUsageByEngine(async () => slimFresh, void 0, true),
      getUsagePricing().catch(() => {
        console.warn("[usage-ledger] Pricing snapshot unavailable");
        return void 0;
      }),
      readCachedAcpUsage()
    ]);
    mode = combined.mode;
    const existingEngineStatus = combined.ledger.engineStatus && typeof combined.ledger.engineStatus === "object" && !Array.isArray(combined.ledger.engineStatus) ? combined.ledger.engineStatus : {};
    const payload = {
      ...combined.ledger,
      ...pricing ? { pricing } : {},
      ...acpUsage ? {
        acpUsage,
        engineStatus: {
          ...existingEngineStatus,
          acp: acpUsage.status
        }
      } : {}
    };
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    cachedEncoded = {
      sourceLedger: freshSource.ledger,
      mode: freshSource.mode,
      refreshStatus: freshSource.refreshStatus,
      cutoffDay,
      expiresAt: Date.now() + ENCODED_RESPONSE_TTL_MS,
      bytes
    };
    return { mode, bytes, status: 200 };
  } catch (error) {
    const markedMode = error?.mode;
    if (markedMode === "legacy-central" || markedMode === "native-local") mode = markedMode;
    console.warn("[usage-ledger] Snapshot computation failed:", error instanceof Error ? error.message : String(error));
    const bytes = new TextEncoder().encode(JSON.stringify({ error: "\u672A\u80FD\u83B7\u53D6\u5230\u6709\u6548\u7684\u8D26\u672C\u5FEB\u7167\u6570\u636E" }));
    return { mode, bytes, status: 503 };
  }
}
port.on("message", (message) => {
  if (!message || !Number.isSafeInteger(message.id) || typeof message.refresh !== "boolean") return;
  const run = message.refresh ? refreshFlight ??= buildEncodedResponse(true).finally(() => {
    refreshFlight = null;
  }) : getFlight ??= buildEncodedResponse(false).finally(() => {
    getFlight = null;
  });
  void run.then(({ mode, bytes, status }) => {
    const transferCopy = bytes.slice();
    port.postMessage({ id: message.id, mode, body: transferCopy, status }, [transferCopy.buffer]);
  });
});
