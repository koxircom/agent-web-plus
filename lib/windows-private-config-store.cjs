'use strict';

const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { StringDecoder } = require('node:string_decoder');
const fs = require('node:fs');
const path = require('node:path');

const CONFIG_FILES = new Set(['execution-engines.json', 'codex-connections.json']);
const MAX_CONFIG_BYTES = 8 * 1024 * 1024;
const HELPER_RELATIVE_PATH = path.join('bin', 'windows-private-config-store.ps1');
const lockContext = new AsyncLocalStorage();
const HELPER_REQUEST_TIMEOUT_MS = 30000;

let persistentHelper = null;
let helperEpoch = 0;
let transactionQueue = Promise.resolve();

process.once('exit', () => {
  const helper = persistentHelper;
  if (helper && !helper.closed && helper.child.exitCode === null) {
    try { helper.child.kill(); } catch { /* process exit must not throw */ }
  }
});

function storageError(code, message) {
  const error = new Error(message);
  error.name = 'WindowsPrivateConfigStoreError';
  error.code = code;
  return error;
}

function resolveRuntime() {
  if (process.platform !== 'win32') {
    throw storageError('WINDOWS_ONLY', 'Windows 私密配置存储只能在 Windows 上使用');
  }

  // bin/pi-web.js starts Next with cwd pinned to the npm package root.
  const packageRoot = process.cwd();
  const helperPath = path.resolve(packageRoot, HELPER_RELATIVE_PATH);
  if (!fs.existsSync(helperPath)) {
    throw storageError('WINDOWS_CONFIG_HELPER_MISSING', 'Windows 私密配置辅助程序缺失，已拒绝访问配置');
  }
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const powershellPath = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (!fs.existsSync(powershellPath)) {
    throw storageError('WINDOWS_CONFIG_HELPER_UNAVAILABLE', 'Windows PowerShell 5.1 不可用，已拒绝访问配置');
  }
  return { packageRoot, helperPath, powershellPath };
}

function processArguments(helperPath) {
  return [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'RemoteSigned',
    '-File',
    helperPath,
  ];
}

function parseHelperError(stderr, fallbackCode, fallbackMessage) {
  const match = /AWP_CONFIG_ERROR:([A-Z_]+):/.exec(stderr);
  if (match) {
    const code = match[1];
    const knownMessages = {
      CONFIG_DIRECTORY_MISSING: '配置目录不存在，已拒绝访问配置',
      CONFIG_NOT_REGULAR_FILE: '配置路径类型不正确，已拒绝访问配置',
      CONFIG_SYMLINK: '配置路径包含重解析点，已拒绝访问配置',
      CONFIG_OWNER_MISMATCH: '配置所有者与当前 Windows 用户不一致',
      CONFIG_PERMISSIONS_TOO_WIDE: '配置 ACL 授权范围过宽，已拒绝访问配置',
      CONFIG_TOO_LARGE: '配置文件超过安全读写上限',
      CONFIG_WRITE_FAILED: '配置数据未完整写入，原文件保持不变',
      CONFIG_FLUSH_FAILED: '配置内容持久化失败，原文件保持不变',
      CONFIG_REPLACE_FAILED: 'Windows 原子替换配置文件失败',
      COMMIT_RESULT_UNCERTAIN: '配置替换结果待确认，请先重新读取，不要自动重试',
      LOCK_BUSY: 'Windows 配置锁等待超时',
      INVALID_STORAGE_PATH: '配置路径不受支持',
      SAFE_OPEN_UNAVAILABLE: '无法安全核验 Windows 配置文件',
    };
    return storageError(code, knownMessages[code] || 'Windows 私密配置操作失败');
  }
  return storageError(fallbackCode, fallbackMessage);
}

function collectOutput(child) {
  const stderr = [];
  let stderrBytes = 0;
  child.stderr.on('data', (chunk) => {
    stderrBytes += chunk.length;
    if (stderrBytes < 65536) stderr.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
  });
  return {
    stderrText: () => Buffer.concat(stderr).toString('utf8'),
  };
}

function normalizedAgentDir(agentDir) {
  if (typeof agentDir !== 'string' || !agentDir.trim()) {
    throw storageError('INVALID_STORAGE_PATH', '配置目录不可用');
  }
  const resolved = path.resolve(agentDir).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function activeLockContext(agentDir) {
  const context = lockContext.getStore();
  if (!context) {
    throw storageError('WINDOWS_CONFIG_LOCK_REQUIRED', '私密配置读写必须在 Windows 配置锁中执行');
  }
  if (context.closed || context.ending || context.manager?.current !== context) {
    throw context.lossError || storageError('WINDOWS_CONFIG_LOCK_LOST', 'Windows 配置锁已失效，已拒绝继续访问配置');
  }
  if (normalizedAgentDir(agentDir) !== context.agentDirKey) {
    throw storageError('INVALID_STORAGE_PATH', '私密配置请求目录与当前锁目录不一致');
  }
  return context;
}

function lockLossError(context) {
  return context.writeDispatched
    ? storageError('COMMIT_RESULT_UNCERTAIN', '配置写入结果待确认，请先重新读取，不要自动重试')
    : storageError('WINDOWS_CONFIG_LOCK_LOST', 'Windows 配置锁辅助程序意外退出，已拒绝继续访问配置');
}

function operationError(response) {
  const code = typeof response?.error?.code === 'string' && /^[A-Z_]+$/.test(response.error.code)
    ? response.error.code
    : 'WINDOWS_CONFIG_HELPER_FAILED';
  const message = typeof response?.error?.message === 'string'
    ? response.error.message
    : 'Windows 私密配置操作失败';
  return storageError(code, message);
}

function setHelperReferenced(helper, referenced) {
  const method = referenced ? 'ref' : 'unref';
  for (const handle of [helper.child, helper.child.stdin, helper.child.stdout, helper.child.stderr]) {
    if (typeof handle?.[method] === 'function') handle[method]();
  }
}

function helperFailureError(helper) {
  return helper.failureError || parseHelperError(
    helper.output.stderrText(),
    'WINDOWS_CONFIG_HELPER_RESTARTED',
    'Windows 私密配置辅助程序已退出，当前及排队事务已拒绝执行',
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
  try { helper.child.kill(); } catch { /* exit/close handlers resolve pending requests */ }
}

function startPersistentHelper(runtime, deadline, queueEpoch) {
  let child;
  try {
    child = spawn(runtime.powershellPath, processArguments(runtime.helperPath), {
      cwd: runtime.packageRoot,
      env: { ...process.env, AWP_CONFIG_PERSISTENT_MODE: '1' },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch {
    helperEpoch += 1;
    throw storageError('WINDOWS_CONFIG_HELPER_UNAVAILABLE', '无法启动 Windows 私密配置辅助程序');
  }

  const helper = {
    child,
    closed: false,
    ready: false,
    intentionalClose: false,
    failureError: null,
    current: null,
    pending: new Map(),
    sequence: 0,
    stdoutBuffer: '',
    decoder: new StringDecoder('utf8'),
    output: collectOutput(child),
    closeInfo: null,
  };
  let resolveReady;
  let rejectReady;
  helper.readyPromise = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  helper.resolveReady = resolveReady;
  helper.rejectReady = rejectReady;
  let resolveClose;
  helper.closePromise = new Promise((resolve) => { resolveClose = resolve; });
  helper.resolveClose = resolveClose;
  let spawnError = null;

  const processLine = (line) => {
    const normalized = line.trim();
    if (!helper.ready) {
      if (normalized === 'READY') {
        helper.ready = true;
        resolveReady();
        return;
      }
      failPersistentHelper(helper, storageError('WINDOWS_CONFIG_HELPER_FAILED', 'Windows 私密配置辅助程序握手无效'));
      return;
    }

    let response;
    try { response = JSON.parse(normalized); } catch {
      failPersistentHelper(helper, storageError('WINDOWS_CONFIG_HELPER_FAILED', 'Windows 私密配置辅助程序返回了无效结果'));
      return;
    }
    const pending = helper.pending.get(response?.id);
    if (!pending || (pending.transactionId && response.transactionId !== pending.transactionId)) {
      failPersistentHelper(helper, storageError('WINDOWS_CONFIG_HELPER_FAILED', 'Windows 私密配置辅助程序响应标识无效'));
      return;
    }
    helper.pending.delete(response.id);
    clearTimeout(pending.timer);
    if (response.ok === true) pending.resolve(response);
    else pending.reject(operationError(response));
  };

  child.stdout.on('data', (chunk) => {
    helper.stdoutBuffer += helper.decoder.write(chunk);
    if (helper.stdoutBuffer.length > MAX_CONFIG_BYTES * 2) {
      failPersistentHelper(helper, storageError('WINDOWS_CONFIG_HELPER_FAILED', 'Windows 私密配置辅助程序输出超过安全上限'));
      return;
    }
    while (true) {
      const newline = helper.stdoutBuffer.indexOf('\n');
      if (newline < 0) break;
      const line = helper.stdoutBuffer.slice(0, newline);
      helper.stdoutBuffer = helper.stdoutBuffer.slice(newline + 1);
      processLine(line);
    }
  });
  child.once('error', (spawnFailure) => {
    spawnError = spawnFailure;
    if (typeof child.pid !== 'number') markPersistentHelperClosed(helper, null, null, spawnFailure);
  });
  child.once('exit', (exitCode, signal) => markPersistentHelperClosed(helper, exitCode, signal, spawnError));
  child.once('close', (exitCode, signal) => markPersistentHelperClosed(helper, exitCode, signal, spawnError));
  child.stdout.once('end', () => {
    if (!helper.closed) failPersistentHelper(helper, storageError('WINDOWS_CONFIG_HELPER_FAILED', 'Windows 私密配置辅助程序输出意外关闭'));
  });
  child.stdin.on('error', () => {
    if (!helper.closed) failPersistentHelper(helper, storageError('WINDOWS_CONFIG_HELPER_FAILED', 'Windows 私密配置辅助程序输入通道已关闭'));
  });

  const remainingMs = Math.max(1, deadline - Date.now());
  const readyTimer = setTimeout(() => {
    if (!helper.ready && !helper.closed) {
      failPersistentHelper(helper, storageError('WINDOWS_CONFIG_HELPER_TIMEOUT', 'Windows 私密配置辅助程序启动超时'));
    }
  }, remainingMs);
  helper.readyPromise.finally(() => clearTimeout(readyTimer)).catch(() => {});
  return helper;
}

async function getPersistentHelper(deadline, queueEpoch) {
  if (queueEpoch !== helperEpoch) {
    throw storageError('WINDOWS_CONFIG_HELPER_RESTARTED', 'Windows 私密配置辅助程序异常退出；已拒绝该排队事务');
  }
  let helper = persistentHelper;
  if (helper && (helper.closed || helper.child.exitCode !== null || helper.child.signalCode !== null)) {
    if (!helper.closed) markPersistentHelperClosed(helper, helper.child.exitCode, helper.child.signalCode);
    throw storageError('WINDOWS_CONFIG_HELPER_RESTARTED', 'Windows 私密配置辅助程序异常退出；已拒绝该事务');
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
  if (context && (context.closed || (context.ending && request.command !== 'end') || helper.current !== context)) {
    return Promise.reject(contextLossError(context));
  }

  const id = ++helper.sequence;
  const payload = JSON.stringify({ ...request, id });
  const timeoutMs = request.command === 'begin'
    ? Math.max(100, (request.timeoutMs || 1) + 500)
    : HELPER_REQUEST_TIMEOUT_MS;
  let promise;
  promise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const failure = context ? contextLossError(context) : storageError('WINDOWS_CONFIG_HELPER_TIMEOUT', 'Windows 私密配置辅助程序请求超时');
      failPersistentHelper(helper, failure);
    }, timeoutMs);
    helper.pending.set(id, {
      transactionId: request.transactionId || null,
      operation: request.operation || request.command,
      context,
      resolve,
      reject,
      timer,
    });
    try {
      helper.child.stdin.write(payload + '\n', 'utf8', (error) => {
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
  if (request.operation === 'write') context.writeDispatched = true;
  const operation = sendHelperRequest(context.manager, {
    ...request,
    transactionId: context.transactionId,
  }, context).then((response) => response.result);
  context.inflight.add(operation);
  operation.then(
    () => context.inflight.delete(operation),
    () => context.inflight.delete(operation),
  );
  return operation;
}

function validateConfigName(fileName) {
  if (!CONFIG_FILES.has(fileName)) {
    throw storageError('INVALID_STORAGE_PATH', '私密配置文件名不受支持');
  }
}

async function readPrivateConfigFile(agentDir, fileName) {
  if (process.platform !== 'win32') throw storageError('WINDOWS_ONLY', 'Windows 私密配置存储只能在 Windows 上使用');
  validateConfigName(fileName);
  const context = activeLockContext(agentDir);
  const result = await requestOnLock(context, { operation: 'read', agentDir, fileName });
  if (!result || typeof result.exists !== 'boolean') {
    throw storageError('WINDOWS_CONFIG_HELPER_FAILED', 'Windows 私密配置辅助程序返回了无效结果');
  }
  if (!result.exists) return { exists: false, contents: '' };
  if (typeof result.contentsBase64 !== 'string') {
    throw storageError('WINDOWS_CONFIG_HELPER_FAILED', 'Windows 私密配置辅助程序返回了无效结果');
  }
  const bytes = Buffer.from(result.contentsBase64, 'base64');
  if (bytes.length > MAX_CONFIG_BYTES) {
    throw storageError('CONFIG_TOO_LARGE', '配置文件超过安全读取上限');
  }
  try {
    return { exists: true, contents: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    throw storageError('CONFIG_INVALID_ENCODING', '配置文件不是有效 UTF-8，原文件已保留');
  }
}

async function writePrivateConfigFile(agentDir, fileName, contents) {
  if (process.platform !== 'win32') throw storageError('WINDOWS_ONLY', 'Windows 私密配置存储只能在 Windows 上使用');
  validateConfigName(fileName);
  const context = activeLockContext(agentDir);
  if (typeof contents !== 'string') {
    throw storageError('INVALID_INPUT', '配置内容必须是文本');
  }
  const bytes = Buffer.from(contents, 'utf8');
  if (bytes.length > MAX_CONFIG_BYTES) {
    throw storageError('CONFIG_TOO_LARGE', '配置数据超过安全写入上限');
  }
  const baseName = fileName.slice(0, -'.json'.length);
  const tempFileName = `.${baseName}.json.${randomUUID()}.tmp`;
  await requestOnLock(context, {
    operation: 'write',
    agentDir,
    fileName,
    tempFileName,
    contentsBase64: bytes.toString('base64'),
  });
}

function remainingLockWait(deadline) {
  const remaining = Math.floor(deadline - Date.now());
  if (remaining <= 0) throw storageError('LOCK_BUSY', 'Windows 配置锁等待超时');
  return remaining;
}

async function runPrivateConfigTransaction(agentDir, work, deadline, queueEpoch) {
  if (queueEpoch !== helperEpoch) {
    throw storageError('WINDOWS_CONFIG_HELPER_RESTARTED', 'Windows 私密配置辅助程序异常退出；已拒绝该排队事务');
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
    inflight: new Set(),
  };
  let resolveClose;
  context.closePromise = new Promise((resolve) => { resolveClose = resolve; });
  context.resolveClose = resolveClose;
  manager.current = context;
  setHelperReferenced(manager, true);

  try {
    const timeoutMs = remainingLockWait(deadline);
    const begin = await sendHelperRequest(manager, {
      command: 'begin',
      transactionId: context.transactionId,
      agentDir,
      timeoutMs,
    }, context);
    if (begin.result?.state !== 'locked') {
      failPersistentHelper(manager, storageError('WINDOWS_CONFIG_HELPER_FAILED', 'Windows 配置锁辅助程序握手无效'));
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

  const workOutcome = Promise.resolve()
    .then(() => lockContext.run(context, work))
    .then((value) => ({ kind: 'value', value }), (error) => ({ kind: 'error', error }));
  const closeOutcome = context.closePromise.then(() => ({ kind: 'closed' }));
  const outcome = await Promise.race([workOutcome, closeOutcome]);
  if (outcome.kind === 'closed' || context.closed) throw contextLossError(context);

  context.ending = true;
  await Promise.allSettled([...context.inflight]);
  if (context.closed || manager.closed) throw contextLossError(context);

  try {
    const ended = await sendHelperRequest(manager, {
      command: 'end',
      transactionId: context.transactionId,
      agentDir,
    }, context);
    if (ended.result?.state !== 'released') {
      throw storageError('WINDOWS_CONFIG_LOCK_RELEASE_FAILED', 'Windows 配置锁未能正常释放');
    }
    context.closed = true;
    manager.current = null;
    setHelperReferenced(manager, false);
  } catch (error) {
    if (!manager.closed) failPersistentHelper(manager, error);
    if (!context.closed) await context.closePromise;
    throw contextLossError(context);
  }

  if (outcome.kind === 'error') throw outcome.error;
  return outcome.value;
}

function withPrivateConfigLock(agentDir, work, options = {}) {
  if (typeof work !== 'function') return Promise.reject(new TypeError('lock callback must be a function'));
  const timeoutMs = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
    ? Math.max(1, Math.floor(options.timeoutMs))
    : 5000;
  const deadline = Date.now() + timeoutMs;
  const queueEpoch = helperEpoch;
  const ticket = { started: false, expired: false };
  let queueTimer;
  let rejectQueued;
  const queueTimeout = new Promise((_, reject) => { rejectQueued = reject; });

  const task = transactionQueue.then(() => {
    if (ticket.expired || Date.now() >= deadline) throw storageError('LOCK_BUSY', 'Windows 配置锁等待超时');
    ticket.started = true;
    clearTimeout(queueTimer);
    if (queueEpoch !== helperEpoch) {
      throw storageError('WINDOWS_CONFIG_HELPER_RESTARTED', 'Windows 私密配置辅助程序异常退出；已拒绝该排队事务');
    }
    return runPrivateConfigTransaction(agentDir, work, deadline, queueEpoch);
  });
  transactionQueue = task.then(() => undefined, () => undefined);
  queueTimer = setTimeout(() => {
    if (ticket.started) return;
    ticket.expired = true;
    rejectQueued(storageError('LOCK_BUSY', 'Windows 配置锁等待超时')); 
  }, timeoutMs);

  return Promise.race([task, queueTimeout]).finally(() => clearTimeout(queueTimer));
}
module.exports = {
  MAX_CONFIG_BYTES,
  readPrivateConfigFile,
  writePrivateConfigFile,
  withPrivateConfigLock,
};
