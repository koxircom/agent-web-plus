'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  withAgentStateLock,
  withAgentStateLockSync,
  withAgentStateReadLockSync,
  getLockDir,
  recoverStaleLock
} = require('./agent-state-mutex.cjs');

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function deepClone(val) {
  if (val === undefined || val === null) return val;
  return JSON.parse(JSON.stringify(val));
}

function isDangerousId(val) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  return DANGEROUS_KEYS.has(val) || DANGEROUS_KEYS.has(trimmed);
}

function isSafeIdString(val, maxLen = 128) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > maxLen) return false;
  if (isDangerousId(val)) return false;
  return true;
}

function checkPrototypePollution(obj, visited = new Set()) {
  if (!obj || typeof obj !== 'object') return false;
  if (visited.has(obj)) return false;
  visited.add(obj);

  if (Object.prototype.hasOwnProperty.call(obj, '__proto__') ||
      Object.prototype.hasOwnProperty.call(obj, 'constructor') ||
      Object.prototype.hasOwnProperty.call(obj, 'prototype')) {
    return true;
  }
  for (const key of Object.keys(obj)) {
    if (DANGEROUS_KEYS.has(key)) return true;
    const val = obj[key];
    if (val && typeof val === 'object') {
      if (checkPrototypePollution(val, visited)) return true;
    }
  }
  return false;
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }
}

function fsyncDir(dirPath) {
  try {
    const fd = fs.openSync(dirPath, 'r');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch (err) {
    // Windows平台或特定文件系统对目录 open/fsync 明确不支持（EISDIR, EINVAL, EPERM, EACCES, EBADF, ENOTSUP）
    if (process.platform === 'win32' && ['EINVAL', 'EPERM', 'EACCES', 'EISDIR', 'EBADF', 'ENOTSUP'].includes(err.code)) {
      // 兼容不支持目录 fsync 的环境并注释说明限制
      return;
    }
    throw err;
  }
}

function atomicWriteJson(targetPath, data) {
  const dir = path.dirname(targetPath);
  ensureDir(dir);
  const randomSuffix = crypto.randomBytes(6).toString('hex');
  const tempPath = path.join(dir, `.tmp.${path.basename(targetPath)}.${process.pid}.${Date.now()}.${randomSuffix}`);
  const content = JSON.stringify(data, null, 2);

  const fd = fs.openSync(tempPath, 'w', 0o600);
  try {
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  try {
    fs.renameSync(tempPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch (_) {}
    throw err;
  }

  fsyncDir(dir);
}

function appendJournalLine(journalPath, entry) {
  const dir = path.dirname(journalPath);
  ensureDir(dir);
  const line = JSON.stringify(entry) + '\n';
  const fd = fs.openSync(journalPath, 'a', 0o600);
  try {
    fs.writeFileSync(fd, line, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fsyncDir(dir);
}

function computeEntryHash(entry) {
  const normalized = {
    revision: entry.revision,
    timestamp: entry.timestamp,
    type: entry.type,
    operations: entry.operations,
    state: entry.state,
    acknowledgedOpIds: entry.acknowledgedOpIds || [],
    tagIdRemap: entry.tagIdRemap || {},
    previousHash: entry.previousHash !== undefined ? entry.previousHash : null,
    storageVersion: entry.storageVersion || 1
  };
  return crypto.createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex');
}

function parseJsonWithSdkCompat(rawContent) {
  if (typeof rawContent !== 'string') {
    throw new Error('Input must be a string');
  }
  let str = rawContent.replace(/^\uFEFF/, '');

  let inString = false;
  let inSingleComment = false;
  let inMultiComment = false;
  let isEscaped = false;
  let strippedComments = '';

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const next = str[i + 1];

    if (inString) {
      strippedComments += ch;
      if (isEscaped) {
        isEscaped = false;
      } else if (ch === '\\') {
        isEscaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (inSingleComment) {
      if (ch === '\n' || ch === '\r') {
        inSingleComment = false;
        strippedComments += ch;
      }
      continue;
    }

    if (inMultiComment) {
      if (ch === '*' && next === '/') {
        inMultiComment = false;
        i++;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      strippedComments += ch;
      continue;
    }

    if (ch === '/' && next === '/') {
      inSingleComment = true;
      i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      inMultiComment = true;
      i++;
      continue;
    }

    strippedComments += ch;
  }

  let result = '';
  inString = false;
  isEscaped = false;
  for (let i = 0; i < strippedComments.length; i++) {
    const ch = strippedComments[i];
    if (inString) {
      result += ch;
      if (isEscaped) {
        isEscaped = false;
      } else if (ch === '\\') {
        isEscaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      result += ch;
      continue;
    }

    if (ch === ',') {
      let j = i + 1;
      while (j < strippedComments.length && /\s/.test(strippedComments[j])) {
        j++;
      }
      if (j < strippedComments.length && (strippedComments[j] === ']' || strippedComments[j] === '}')) {
        continue;
      }
    }

    result += ch;
  }

  return JSON.parse(result);
}

const OP_ALLOWED_KEYS = {
  tag_create: new Set(['opId', 'type', 'timestamp', 'tag']),
  tag_update: new Set(['opId', 'type', 'timestamp', 'tagId', 'updates']),
  tag_delete: new Set(['opId', 'type', 'timestamp', 'tagId']),
  session_tag_add: new Set(['opId', 'type', 'timestamp', 'sessionId', 'tagId']),
  session_tag_remove: new Set(['opId', 'type', 'timestamp', 'sessionId', 'tagId']),
  session_tag_clear: new Set(['opId', 'type', 'timestamp', 'sessionId']),
  session_color_set: new Set(['opId', 'type', 'timestamp', 'sessionId', 'color']),
  session_color_clear: new Set(['opId', 'type', 'timestamp', 'sessionId']),
  preferences_snapshot: new Set(['opId', 'type', 'timestamp', 'clientId', 'values']),
  workgroup_master_assign: new Set(['opId', 'type', 'timestamp', 'sessionId', 'tagId', 'color']),
  workgroup_worker_assign: new Set(['opId', 'type', 'timestamp', 'groupId', 'masterSessionId', 'sessionId', 'workerSessionId', 'tagId', 'color']),
  workgroup_adopt: new Set(['opId', 'type', 'timestamp', 'rootTagId', 'workers', 'groupId', 'masterSessionId'])
};

const TAG_CREATE_ALLOWED_KEYS = new Set(['id', 'name', 'color', 'createdAt', 'updatedAt']);
const TAG_UPDATE_ALLOWED_KEYS = new Set(['name', 'color']);
const WORKGROUP_ADOPT_WORKER_KEYS = new Set(['sessionId', 'tagId']);
const WORKGROUP_TYPES = new Set(['workgroup_master_assign', 'workgroup_worker_assign', 'workgroup_adopt']);
const WORKGROUP_KEYS = new Set(['id', 'groupId', 'groupCode', 'masterSessionId', 'masterTagId', 'rootTagId', 'nextWorkerIndex', 'createdAt', 'updatedAt', 'workers']);
const WORKGROUP_WORKER_KEYS = new Set(['sessionId', 'tagId', 'workerIndex', 'name', 'assignedAt']);
const masterLabel = (code) => `主控 ${code}`;
const workerLabel = (code, index) => `被控 ${code}${index}`;
const isWorkgroupCode = (value) => typeof value === 'string' && /^[A-Z]{1,80}$/.test(value);
const isWorkgroupId = (value, max) => isSafeIdString(value, max) && value === value.trim() && value.length <= max;

// 指纹版本固定；字段顺序无关，worker 别名统一，adopt 成员按身份排序。
// timestamp 也是请求内容的一部分，重试不得换用新的 timestamp。
function workgroupOperationFingerprint(op) {
  const normalized = { ...op };
  delete normalized.opId;
  if (op.type === 'workgroup_worker_assign') {
    normalized.sessionId = op.sessionId !== undefined ? op.sessionId : op.workerSessionId;
    delete normalized.workerSessionId;
  }
  if (op.color !== undefined) normalized.color = op.color.trim();
  if (op.type === 'workgroup_adopt') {
    normalized.workers = [...op.workers].sort((a, b) =>
      a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : a.tagId < b.tagId ? -1 : a.tagId > b.tagId ? 1 : 0);
  }
  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value).sort().filter((key) => value[key] !== undefined)
        .map((key) => [key, canonical(value[key])]));
    }
    return value;
  }
  return crypto.createHash('sha256').update(JSON.stringify(canonical(normalized))).digest('hex');
}

function workgroupCodeFromName(name) {
  if (typeof name !== 'string') return null;
  // 占名检查保守包含大小写/首尾空格变体，但登记与完整性核验只接受精确名称。
  const match = /^(?:主控 ([A-Z]+)|被控 ([A-Z]+)[0-9]+)$/i.exec(name.trim());
  return match ? (match[1] || match[2]).toUpperCase() : null;
}

function validWorkgroupMetadata(workgroups) {
  if (!workgroups || typeof workgroups !== 'object' || Array.isArray(workgroups) || checkPrototypePollution(workgroups)) return false;
  const sessions = new Set();
  const tags = new Set();
  const addMember = (sessionId, tagId) => {
    if (!isWorkgroupId(sessionId, 256) || !isWorkgroupId(tagId, 128) || sessions.has(sessionId) || tags.has(tagId)) return false;
    sessions.add(sessionId);
    tags.add(tagId);
    return true;
  };
  for (const [key, group] of Object.entries(workgroups)) {
    if (!isWorkgroupCode(key) || !group || typeof group !== 'object' || Array.isArray(group)) return false;
    if (Object.keys(group).some((field) => !WORKGROUP_KEYS.has(field))) return false;
    if (group.groupCode !== key || group.groupId !== key || (group.id !== undefined && group.id !== key)) return false;
    if (group.rootTagId !== group.masterTagId || !addMember(group.masterSessionId, group.masterTagId)) return false;
    if (!Array.isArray(group.workers) || !Number.isSafeInteger(group.nextWorkerIndex) || group.nextWorkerIndex < 1) return false;
    const indices = new Set();
    let maxIndex = 0;
    for (const worker of group.workers) {
      if (!worker || typeof worker !== 'object' || Array.isArray(worker)) return false;
      if (Object.keys(worker).some((field) => !WORKGROUP_WORKER_KEYS.has(field))) return false;
      if (!addMember(worker.sessionId, worker.tagId) || !Number.isSafeInteger(worker.workerIndex) || worker.workerIndex < 1 || indices.has(worker.workerIndex)) return false;
      if (worker.name !== undefined && worker.name !== workerLabel(key, worker.workerIndex)) return false;
      indices.add(worker.workerIndex);
      maxIndex = Math.max(maxIndex, worker.workerIndex);
    }
    if (group.nextWorkerIndex <= maxIndex) return false;
  }
  return true;
}

function assertExclusiveMember(state, sessionId, tagId, name) {
  const definitions = state.sessionTagsDefinitions.filter((tag) => tag && tag.id === tagId);
  const named = state.sessionTagsDefinitions.filter((tag) => tag && typeof tag.name === 'string' && tag.name.trim().toLowerCase() === name.toLowerCase());
  if (definitions.length !== 1 || definitions[0].name !== name || named.length !== 1 || named[0].id !== tagId) {
    throw new Error('WORKGROUP_CORRUPTED: Member tag definition or exact name is missing, changed or reused');
  }
  const owners = [];
  for (const [id, list] of Object.entries(state.sessionTagMappings)) {
    if (!Array.isArray(list)) throw new Error('WORKGROUP_CORRUPTED: Cannot prove ownership with historical nonarray mappings');
    const count = list.filter((value) => value === tagId).length;
    if (count > 1) throw new Error('WORKGROUP_CORRUPTED: Duplicate member tag mapping');
    if (count) owners.push(id);
  }
  if (owners.length !== 1 || owners[0] !== sessionId) {
    throw new Error('MAPPING_NOT_FOUND: WORKGROUP_CORRUPTED: Member tag must map exclusively to the specified session');
  }
  assertSessionLabels(state, sessionId, tagId);
  return definitions[0];
}

function assertSessionLabels(state, sessionId, allowedTagId) {
  const list = state.sessionTagMappings[sessionId];
  if (list === undefined) return;
  if (!Array.isArray(list)) throw new Error('MAPPING_NOT_ARRAY: preserve historical mapping until explicitly resolved');
  for (const tagId of list) {
    const definitions = state.sessionTagsDefinitions.filter((tag) => tag && tag.id === tagId);
    if (definitions.length !== 1 || (tagId !== allowedTagId && workgroupCodeFromName(definitions[0].name))) {
      throw new Error('WORKGROUP_CONFLICT: Session already has ambiguous or workgroup labels; explicit safe adoption is required');
    }
  }
}

function assertGroupNamespace(state, code, allowedIds) {
  for (const tag of state.sessionTagsDefinitions) {
    if (tag && workgroupCodeFromName(tag.name) === code && !allowedIds.has(tag.id)) {
      throw new Error('WORKGROUP_CONFLICT: Group label namespace is occupied by another tag');
    }
  }
}

function assertRegisteredMembers(state) {
  if (state.workgroups === undefined) return;
  if (!validWorkgroupMetadata(state.workgroups)) throw new Error('WORKGROUP_CORRUPTED: Invalid workgroup metadata');
  for (const group of Object.values(state.workgroups)) {
    const ids = new Set([group.masterTagId]);
    assertExclusiveMember(state, group.masterSessionId, group.masterTagId, masterLabel(group.groupCode));
    for (const worker of group.workers) {
      ids.add(worker.tagId);
      assertExclusiveMember(state, worker.sessionId, worker.tagId, workerLabel(group.groupCode, worker.workerIndex));
    }
    assertGroupNamespace(state, group.groupCode, ids);
  }
}

// 从唯一 journal 的完整状态历史重建证据，不增加标签持久存储或跨文件提交点。
function rebuildWorkgroupHistory(entries) {
  const tags = new Map();
  const labelIds = new Map();
  const bindings = new Map();
  const seenIds = new Set();
  const aliases = new Map();
  const recordFor = (id) => {
    if (!tags.has(id)) tags.set(id, { names: new Set(), owners: new Set(), deleted: false, duplicate: false, detached: false });
    return tags.get(id);
  };
  const rememberName = (id, name) => {
    recordFor(id).names.add(name);
    if (typeof name === 'string') {
      const key = name.trim().toLowerCase();
      if (!labelIds.has(key)) labelIds.set(key, new Set());
      labelIds.get(key).add(id);
    }
  };
  let previousTagIds = new Set();
  for (const entry of entries) {
    const fingerprints = entry.state.workgroupOperationFingerprints || {};
    for (const [id, fingerprint] of bindings) {
      if (fingerprints[id] !== fingerprint) throw new Error('CORRUPTED_JOURNAL: Workgroup fingerprint was removed or changed');
    }
    const operations = Array.isArray(entry.operations) ? entry.operations : [];
    for (const [id, fingerprint] of Object.entries(fingerprints)) {
      if (!bindings.has(id)) {
        const matches = operations.filter((op) => op && op.opId === id && WORKGROUP_TYPES.has(op.type));
        if (seenIds.has(id) || matches.length !== 1) throw new Error('CORRUPTED_JOURNAL: Unbound or reused workgroup opId');
        try {
          validateOperationSchema(matches[0]);
          if (workgroupOperationFingerprint(matches[0]) !== fingerprint) throw new Error('Fingerprint mismatch');
        } catch (_) {
          throw new Error('CORRUPTED_JOURNAL: Invalid workgroup operation fingerprint');
        }
        bindings.set(id, fingerprint);
      }
    }
    for (const op of operations) {
      if (op && op.opId !== undefined) seenIds.add(String(op.opId));
    }
    for (const id of entry.acknowledgedOpIds || []) seenIds.add(String(id));

    const currentIds = new Set();
    for (const tag of entry.state.sessionTagsDefinitions) {
      if (!tag || typeof tag.id !== 'string') continue;
      const record = recordFor(tag.id);
      if (currentIds.has(tag.id)) record.duplicate = true;
      currentIds.add(tag.id);
      rememberName(tag.id, tag.name);
    }
    for (const id of previousTagIds) {
      if (!currentIds.has(id)) tags.get(id).deleted = true;
    }
    previousTagIds = currentIds;
    for (const [sessionId, list] of Object.entries(entry.state.sessionTagMappings)) {
      if (!Array.isArray(list)) continue;
      for (const id of list) {
        if (!tags.has(id)) recordFor(id).deleted = true;
        recordFor(id).owners.add(sessionId);
      }
    }
    // 同一批次可先共享再移除、改名再恢复；最终快照不能证明这些中间行为不存在。
    for (const [from, to] of Object.entries(entry.tagIdRemap || {})) aliases.set(from, to);
    const resolve = (raw) => {
      let id = raw;
      for (let count = 0; count < 10 && aliases.has(id); count++) id = aliases.get(id);
      return id;
    };
    for (const op of operations) {
      if (!op) continue;
      const id = resolve(op.tagId || (op.tag && op.tag.id));
      if (op.type === 'tag_create' && op.tag && !tags.has(id)) rememberName(id, op.tag.name.trim());
      if (op.type === 'session_tag_add') recordFor(id).owners.add(op.sessionId);
      if (op.type === 'tag_delete' && tags.has(id)) tags.get(id).deleted = true;
      if (op.type === 'tag_update' && op.updates && op.updates.name !== undefined && tags.has(id)) {
        rememberName(id, op.updates.name.trim());
      }
      if (op.type === 'session_tag_remove' && tags.has(id) && tags.get(id).owners.has(op.sessionId)) {
        tags.get(id).detached = true;
      }
      if (op.type === 'session_tag_clear') {
        for (const record of tags.values()) {
          if (record.owners.has(op.sessionId)) record.detached = true;
        }
      }
    }
  }
  return { tags, labelIds };
}

function assertHistoricalMember(history, sessionId, tagId, name, required = false) {
  const record = history.tags.get(tagId);
  if (!record && !required) return; // 本批次刚新增的正规标签尚无历史。
  const ids = history.labelIds.get(name.toLowerCase());
  if (!record || record.deleted || record.duplicate || record.detached || record.names.size !== 1 || !record.names.has(name) ||
      record.owners.size !== 1 || !record.owners.has(sessionId) || !ids || ids.size !== 1 || !ids.has(tagId)) {
    throw new Error('WORKGROUP_CONFLICT: Journal cannot prove exclusive, unchanged tag identity and ownership');
  }
}

function indexToLetter(num) {
  let s = '';
  while (num > 0) {
    const mod = (num - 1) % 26;
    s = String.fromCharCode(65 + mod) + s;
    num = Math.floor((num - 1) / 26);
  }
  return s;
}

function findSessionWorkgroupRole(workgroups, sessionId) {
  if (!workgroups || typeof workgroups !== 'object') return null;
  const sId = String(sessionId);
  for (const group of Object.values(workgroups)) {
    if (!group) continue;
    if (group.masterSessionId === sId) {
      return { role: 'master', groupCode: group.groupCode };
    }
    if (Array.isArray(group.workers)) {
      for (const w of group.workers) {
        if (w && w.sessionId === sId) {
          return { role: 'worker', groupCode: group.groupCode, workerIndex: w.workerIndex };
        }
      }
    }
  }
  return null;
}

function findNextAvailableGroupCode(draftState, history, batchCodes) {
  const registeredCodes = new Set([...Object.keys(draftState.workgroups || {}), ...batchCodes]);
  // Deleted or renamed historical labels still reserve their group code.
  // Current state alone cannot prove a code was never assigned before adoption.
  for (const name of history?.labelIds?.keys() || []) {
    const code = workgroupCodeFromName(name);
    if (code) registeredCodes.add(code);
  }
  const tagNames = (draftState.sessionTagsDefinitions || [])
    .map((t) => (t && typeof t.name === 'string' ? t.name.trim() : ''))
    .filter(Boolean);

  let index = 1;
  while (index < 100000) {
    const candidate = indexToLetter(index);
    index++;

    if (registeredCodes.has(candidate)) {
      continue;
    }

    const hasConflict = tagNames.some((name) => workgroupCodeFromName(name) === candidate);

    if (!hasConflict) {
      return candidate;
    }
  }
  throw new Error('NO_AVAILABLE_GROUP_CODE: Failed to allocate group code');
}

function validateOperationSchema(op) {
  if (!op || typeof op !== 'object' || Array.isArray(op)) {
    throw new Error('Operation must be an object');
  }
  if (checkPrototypePollution(op)) {
    throw new Error('Dangerous prototype pollution key detected in operation');
  }

  const type = op.type;
  const allowedKeys = Object.hasOwn(OP_ALLOWED_KEYS, type) ? OP_ALLOWED_KEYS[type] : undefined;
  if (!allowedKeys) {
    throw new Error(`Unsupported operation type: ${type}`);
  }

  // 检查未知字段
  for (const key of Object.keys(op)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Unknown field in operation: ${key}`);
    }
  }

  // 基础字段检查
  if (!isSafeIdString(op.opId, 128)) {
    throw new Error('Invalid or dangerous opId in operation');
  }

  if (op.timestamp !== undefined && typeof op.timestamp !== 'number' && typeof op.timestamp !== 'string') {
    throw new Error('Invalid timestamp in operation');
  }

  if (WORKGROUP_TYPES.has(type)) {
    for (const key of ['opId', 'sessionId', 'workerSessionId', 'masterSessionId', 'tagId', 'rootTagId']) {
      if (op[key] !== undefined && !isWorkgroupId(op[key], key.endsWith('TagId') || key === 'tagId' || key === 'opId' ? 128 : 256)) {
        throw new Error(`Invalid workgroup identity: ${key}`);
      }
    }
    if (op.groupId !== undefined && !isWorkgroupCode(op.groupId)) throw new Error('Invalid workgroup groupId');
    if (typeof op.timestamp === 'number' && !Number.isFinite(op.timestamp)) throw new Error('Invalid workgroup timestamp');
  }

  switch (type) {
    case 'tag_create': {
      if (!op.tag || typeof op.tag !== 'object' || Array.isArray(op.tag)) {
        throw new Error('tag_create requires a tag object');
      }
      for (const k of Object.keys(op.tag)) {
        if (!TAG_CREATE_ALLOWED_KEYS.has(k)) {
          throw new Error(`Unknown field in tag object: ${k}`);
        }
      }
      if (!isSafeIdString(op.tag.id, 128)) {
        throw new Error('Invalid or dangerous tag.id in tag_create');
      }
      if (typeof op.tag.name !== 'string' || !op.tag.name.trim() || op.tag.name.trim().length > 100) {
        throw new Error('tag.name must be a non-empty string <= 100 chars');
      }
      if (op.tag.color !== undefined && (typeof op.tag.color !== 'string' || op.tag.color.length > 50)) {
        throw new Error('tag.color must be a string <= 50 chars');
      }
      if (op.tag.createdAt !== undefined && typeof op.tag.createdAt !== 'string' && typeof op.tag.createdAt !== 'number') {
        throw new Error('tag.createdAt must be string or number');
      }
      if (op.tag.updatedAt !== undefined && typeof op.tag.updatedAt !== 'string' && typeof op.tag.updatedAt !== 'number') {
        throw new Error('tag.updatedAt must be string or number');
      }
      break;
    }

    case 'tag_update': {
      if (!isSafeIdString(op.tagId, 128)) {
        throw new Error('Invalid or dangerous tagId in tag_update');
      }
      if (!op.updates || typeof op.updates !== 'object' || Array.isArray(op.updates)) {
        throw new Error('tag_update requires updates object');
      }
      for (const k of Object.keys(op.updates)) {
        if (!TAG_UPDATE_ALLOWED_KEYS.has(k)) {
          throw new Error(`Unknown field in tag_update updates: ${k}`);
        }
      }
      let hasUpdate = false;
      if (op.updates.name !== undefined) {
        if (typeof op.updates.name !== 'string' || !op.updates.name.trim() || op.updates.name.trim().length > 100) {
          throw new Error('updates.name must be a non-empty string <= 100 chars');
        }
        hasUpdate = true;
      }
      if (op.updates.color !== undefined) {
        if (typeof op.updates.color !== 'string' || !op.updates.color.trim() || op.updates.color.length > 50) {
          throw new Error('updates.color must be a non-empty string <= 50 chars');
        }
        hasUpdate = true;
      }
      if (!hasUpdate) {
        throw new Error('tag_update requires at least name or color');
      }
      break;
    }

    case 'tag_delete': {
      if (!isSafeIdString(op.tagId, 128)) {
        throw new Error('Invalid or dangerous tagId in tag_delete');
      }
      break;
    }

    case 'session_tag_add':
    case 'session_tag_remove': {
      if (!isSafeIdString(op.sessionId, 256)) {
        throw new Error(`Invalid or dangerous sessionId in ${type}`);
      }
      if (!isSafeIdString(op.tagId, 128)) {
        throw new Error(`Invalid or dangerous tagId in ${type}`);
      }
      break;
    }

    case 'session_tag_clear':
    case 'session_color_clear': {
      if (!isSafeIdString(op.sessionId, 256)) {
        throw new Error(`Invalid or dangerous sessionId in ${type}`);
      }
      break;
    }

    case 'session_color_set': {
      if (!isSafeIdString(op.sessionId, 256)) {
        throw new Error('Invalid or dangerous sessionId in session_color_set');
      }
      if (typeof op.color !== 'string' || !op.color.trim() || op.color.length > 50) {
        throw new Error('color must be a non-empty string <= 50 chars in session_color_set');
      }
      break;
    }

    case 'preferences_snapshot': {
      if (!isSafeIdString(op.clientId, 128)) {
        throw new Error('Invalid or dangerous clientId in preferences_snapshot');
      }
      if (!op.values || typeof op.values !== 'object' || Array.isArray(op.values)) {
        throw new Error('values must be an object in preferences_snapshot');
      }
      for (const [key, val] of Object.entries(op.values)) {
        if (isDangerousId(key)) {
          throw new Error(`Dangerous preference key detected: ${key}`);
        }
        const isValidKey = key === 'pi-enh-settings-v1' || key.startsWith('pi-enh-plugin-');
        if (!isValidKey) {
          throw new Error(`Illegal preference key: ${key}`);
        }
        if (typeof val !== 'string') {
          throw new Error(`Preference value for key ${key} must be a string`);
        }
        if (val.length > 256 * 1024) {
          throw new Error(`Preference value for key ${key} exceeds size limit`);
        }
      }
      break;
    }

    case 'workgroup_master_assign': {
      if (!isSafeIdString(op.sessionId, 256)) {
        throw new Error('Invalid or dangerous sessionId in workgroup_master_assign');
      }
      if (op.tagId !== undefined && !isSafeIdString(op.tagId, 128)) {
        throw new Error('Invalid or dangerous tagId in workgroup_master_assign');
      }
      if (op.color !== undefined && (typeof op.color !== 'string' || !op.color.trim() || op.color.length > 50)) {
        throw new Error('color must be a non-empty string <= 50 chars in workgroup_master_assign');
      }
      break;
    }

    case 'workgroup_worker_assign': {
      if (op.groupId === undefined && op.masterSessionId === undefined) {
        throw new Error('workgroup_worker_assign requires groupId or masterSessionId');
      }
      if (op.groupId !== undefined && !isSafeIdString(op.groupId, 128)) {
        throw new Error('Invalid or dangerous groupId in workgroup_worker_assign');
      }
      if (op.masterSessionId !== undefined && !isSafeIdString(op.masterSessionId, 256)) {
        throw new Error('Invalid or dangerous masterSessionId in workgroup_worker_assign');
      }
      const workerId = op.sessionId !== undefined ? op.sessionId : op.workerSessionId;
      if (workerId === undefined) {
        throw new Error('workgroup_worker_assign requires sessionId or workerSessionId');
      }
      if (op.sessionId !== undefined && op.workerSessionId !== undefined && op.sessionId !== op.workerSessionId) {
        throw new Error('sessionId and workerSessionId must match in workgroup_worker_assign');
      }
      if (!isSafeIdString(workerId, 256)) {
        throw new Error('Invalid or dangerous worker session ID in workgroup_worker_assign');
      }
      if (op.tagId !== undefined && !isSafeIdString(op.tagId, 128)) {
        throw new Error('Invalid or dangerous tagId in workgroup_worker_assign');
      }
      if (op.color !== undefined && (typeof op.color !== 'string' || !op.color.trim() || op.color.length > 50)) {
        throw new Error('color must be a non-empty string <= 50 chars in workgroup_worker_assign');
      }
      break;
    }

    case 'workgroup_adopt': {
      if (!isSafeIdString(op.rootTagId, 128)) {
        throw new Error('Invalid or dangerous rootTagId in workgroup_adopt');
      }
      if (op.groupId !== undefined && !isSafeIdString(op.groupId, 128)) {
        throw new Error('Invalid or dangerous groupId in workgroup_adopt');
      }
      if (op.masterSessionId !== undefined && !isSafeIdString(op.masterSessionId, 256)) {
        throw new Error('Invalid or dangerous masterSessionId in workgroup_adopt');
      }
      if (!Array.isArray(op.workers)) {
        throw new Error('workers must be an array in workgroup_adopt');
      }
      if (op.workers.length > 100) {
        throw new Error('workers array exceeds maximum size of 100 in workgroup_adopt');
      }
      for (const w of op.workers) {
        if (!w || typeof w !== 'object' || Array.isArray(w)) {
          throw new Error('Each worker in workgroup_adopt must be an object');
        }
        if (checkPrototypePollution(w)) {
          throw new Error('Dangerous prototype pollution key detected in worker item');
        }
        for (const k of Object.keys(w)) {
          if (!WORKGROUP_ADOPT_WORKER_KEYS.has(k)) {
            throw new Error(`Unknown field in worker item: ${k}`);
          }
        }
        if (!isWorkgroupId(w.sessionId, 256)) {
          throw new Error('Invalid or dangerous sessionId in worker item');
        }
        if (!isWorkgroupId(w.tagId, 128)) {
          throw new Error('Invalid or dangerous tagId in worker item');
        }
      }
      break;
    }
  }
}

class EnhancementStateStore {
  constructor({ agentDir }) {
    if (!agentDir || typeof agentDir !== 'string') {
      throw new Error('agentDir is required');
    }
    this.agentDir = agentDir;
    this.stateDir = path.join(agentDir, 'state', 'enhancement-state');
    this.snapshotsDir = path.join(this.stateDir, 'snapshots');
    this.currentFile = path.join(this.stateDir, 'current.json');
    this.journalFile = path.join(this.stateDir, 'journal.jsonl');

    this.revision = 0;
    this.state = null;
    this.lastHash = null;
    this.isInitialized = false;
    this.needsReload = true;
    this.seenOpIds = new Set();
    this.tagAliases = new Map();
    this.workgroupHistory = { tags: new Map(), labelIds: new Map() };
    this._lastJournalMtimeMs = null;
    this._lastJournalSize = null;
  }

  _resolveTargetTagId(tagId, batchTagIdRemap) {
    if (!tagId) return tagId;
    let curr = String(tagId);
    let guard = 0;
    while (guard < 10) {
      if (batchTagIdRemap && batchTagIdRemap[curr]) {
        curr = String(batchTagIdRemap[curr]);
      } else if (this.tagAliases.has(curr)) {
        curr = String(this.tagAliases.get(curr));
      } else {
        break;
      }
      guard++;
    }
    return curr;
  }

  _allocateWorkgroupTagId(state, requestedId, prefix, batchTagIdRemap) {
    const used = (id) => this.workgroupHistory.tags.has(id) || this.tagAliases.has(id) ||
      Object.hasOwn(batchTagIdRemap, id) || Object.values(batchTagIdRemap).includes(id) ||
      state.sessionTagsDefinitions.some((tag) => tag && tag.id === id) ||
      Object.values(state.sessionTagMappings).some((list) => Array.isArray(list) && list.includes(id));
    if (requestedId !== undefined) {
      if (used(requestedId)) throw new Error('TAG_ALREADY_EXISTS: Tag ID is occupied or historically used');
      return requestedId;
    }
    for (let attempt = 0; attempt < 100; attempt++) {
      const id = `tag-wg-${prefix}-${crypto.randomBytes(16).toString('hex')}`;
      if (!used(id)) return id;
    }
    throw new Error('WORKGROUP_CONFLICT: Could not allocate a unique tag ID');
  }

  _validateStateStructure(state) {
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      return false;
    }
    if (!Array.isArray(state.sessionTagsDefinitions)) {
      return false;
    }
    if (!state.sessionTagMappings || typeof state.sessionTagMappings !== 'object' || Array.isArray(state.sessionTagMappings)) {
      return false;
    }
    if (!state.sessionColors || typeof state.sessionColors !== 'object' || Array.isArray(state.sessionColors)) {
      return false;
    }
    if (!state.enhancementSettingsByClient || typeof state.enhancementSettingsByClient !== 'object' || Array.isArray(state.enhancementSettingsByClient)) {
      return false;
    }
    if (state.workgroups !== undefined && !validWorkgroupMetadata(state.workgroups)) return false;
    if (state.workgroupOperationFingerprints !== undefined) {
      const bindings = state.workgroupOperationFingerprints;
      if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings) || checkPrototypePollution(bindings)) return false;
      for (const [id, fingerprint] of Object.entries(bindings)) {
        if (!isWorkgroupId(id, 128) || typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) return false;
      }
    }
    return true;
  }

  _loadFromDisk(forceReload = false) {
    const hasJournal = fs.existsSync(this.journalFile);
    const hasCurrent = fs.existsSync(this.currentFile);

    if (!hasJournal && !hasCurrent) {
      this.isInitialized = false;
      this.needsReload = false;
      this.state = null;
      this.revision = 0;
      this._lastJournalMtimeMs = null;
      this._lastJournalSize = null;
      return;
    }

    let journalStat = null;
    if (hasJournal) {
      try {
        journalStat = fs.statSync(this.journalFile);
      } catch (_) {}
    }

    const isJournalChanged = journalStat && (
      this._lastJournalMtimeMs !== journalStat.mtimeMs ||
      this._lastJournalSize !== journalStat.size
    );

    if (this.isInitialized && !forceReload && !this.needsReload && !isJournalChanged) {
      return;
    }

    // 若 current.json 存在，先校验其格式与合法性
    let currentData = null;
    if (hasCurrent) {
      let content;
      try {
        content = fs.readFileSync(this.currentFile, 'utf8');
      } catch (err) {
        throw new Error(`CORRUPTED_CURRENT: Failed to read current.json: ${err.message}`);
      }
      try {
        currentData = JSON.parse(content);
      } catch (err) {
        throw new Error(`CORRUPTED_CURRENT: current.json is invalid JSON: ${err.message}`);
      }

      if (!currentData || typeof currentData !== 'object' || !this._validateStateStructure(currentData.state) || typeof currentData.revision !== 'number') {
        throw new Error('CORRUPTED_CURRENT: current.json missing valid state or revision');
      }
    }

    // 若缺少 journal.jsonl，但存在 current.json，则视为 journal 缺失损坏，安全拒绝
    if (!hasJournal) {
      throw new Error('CORRUPTED_JOURNAL: journal.jsonl is missing');
    }

    // 读取并逐行验证 journal.jsonl
    let journalEntries = [];
    const content = fs.readFileSync(this.journalFile, 'utf8');
    if (!content.endsWith('\n')) throw new Error('CORRUPTED_JOURNAL: incomplete trailing record');
    const lines = content.split('\n');
    let expectedRev = 1;
    let expectedPrevHash = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch (err) {
        throw new Error(`CORRUPTED_JOURNAL: Line ${i + 1} is invalid JSON: ${err.message}`);
      }

      if (!entry || typeof entry !== 'object' || entry.storageVersion !== 1) {
        throw new Error(`CORRUPTED_JOURNAL: Entry at line ${i + 1} has invalid schema`);
      }

      if (entry.revision !== expectedRev) {
        throw new Error(`CORRUPTED_JOURNAL: Non-monotonic revision at line ${i + 1}: expected ${expectedRev}, got ${entry.revision}`);
      }

      const recordedPrevHash = entry.previousHash !== undefined ? entry.previousHash : null;
      if (recordedPrevHash !== expectedPrevHash) {
        throw new Error(`CORRUPTED_JOURNAL: Hash chain broken at line ${i + 1}: previousHash mismatch`);
      }

      const computedHash = computeEntryHash(entry);
      if (entry.hash !== computedHash) {
        throw new Error(`CORRUPTED_JOURNAL: Entry hash mismatch at line ${i + 1}`);
      }

      if (!this._validateStateStructure(entry.state)) {
        throw new Error(`CORRUPTED_JOURNAL: Invalid state structure at line ${i + 1}`);
      }

      journalEntries.push(entry);
      expectedRev++;
      expectedPrevHash = entry.hash;
    }

    if (journalEntries.length === 0) {
      throw new Error('CORRUPTED_JOURNAL: journal.jsonl contains no valid entries');
    }

    const latestJournalEntry = journalEntries[journalEntries.length - 1];
    const latestJournalRev = latestJournalEntry.revision;

    // 校验 current 异常：current revision 不能大于 journal 最新 revision（唯一权威在 journal）
    if (currentData && currentData.revision > latestJournalRev) {
      throw new Error(`CORRUPTED_CURRENT: current.json revision (${currentData.revision}) exceeds journal latest revision (${latestJournalRev})`);
    }

    this.workgroupHistory = rebuildWorkgroupHistory(journalEntries);

    // 重建 seenOpIds 与 tagAliases
    this.seenOpIds.clear();
    this.tagAliases.clear();

    for (const entry of journalEntries) {
      if (entry.acknowledgedOpIds && Array.isArray(entry.acknowledgedOpIds)) {
        for (const opId of entry.acknowledgedOpIds) {
          this.seenOpIds.add(String(opId));
        }
      }
      if (entry.operations && Array.isArray(entry.operations)) {
        for (const op of entry.operations) {
          if (op && op.opId !== undefined) {
            this.seenOpIds.add(String(op.opId));
          }
        }
      }
      if (entry.tagIdRemap && typeof entry.tagIdRemap === 'object') {
        for (const [fromId, toId] of Object.entries(entry.tagIdRemap)) {
          this.tagAliases.set(String(fromId), String(toId));
        }
      }
    }

    // 权威状态以最新 journal 记录为准（journal 记录包含完整状态，绝不写回 current.json）
    this.revision = latestJournalRev;
    this.state = deepClone(latestJournalEntry.state);
    this.lastHash = latestJournalEntry.hash;
    this.isInitialized = true;
    this.needsReload = false;
    if (journalStat) {
      this._lastJournalMtimeMs = journalStat.mtimeMs;
      this._lastJournalSize = journalStat.size;
    }
  }

  _initializeFromLegacyLocked({ modelsConfigPath } = {}) {
    const targetModelsPath = modelsConfigPath || path.join(this.agentDir, 'models.json');

    // 核验是否已有 canonical 状态
    this._loadFromDisk(true);
    if (this.isInitialized) {
      throw new Error('ALREADY_INITIALIZED: canonical state already exists, cannot overwrite');
    }

    if (!fs.existsSync(targetModelsPath)) {
      throw new Error(`LEGACY_MODELS_NOT_FOUND: ${targetModelsPath} does not exist`);
    }

    let modelsConfig;
    let content;
    try {
      content = fs.readFileSync(targetModelsPath, 'utf8');
      modelsConfig = parseJsonWithSdkCompat(content);
    } catch (err) {
      throw new Error(`LEGACY_MODELS_INVALID: Failed to parse ${targetModelsPath}: ${err.message}`);
    }

    if (!modelsConfig || typeof modelsConfig !== 'object' || Array.isArray(modelsConfig)) {
      throw new Error('LEGACY_MODELS_INVALID: models.json root must be an object');
    }

    if (checkPrototypePollution(modelsConfig)) {
      throw new Error('LEGACY_MODELS_INVALID: Dangerous prototype pollution detected in models.json');
    }

    // 字段类型严格检查：missing 才默认为空，类型错拒绝！
    let initialTags = [];
    if (modelsConfig.sessionTagsDefinitions !== undefined) {
      if (!Array.isArray(modelsConfig.sessionTagsDefinitions)) {
        throw new Error('LEGACY_MODELS_INVALID: sessionTagsDefinitions must be an array');
      }
      for (const tag of modelsConfig.sessionTagsDefinitions) {
        if (!tag || typeof tag !== 'object' || Array.isArray(tag)) {
          throw new Error('LEGACY_MODELS_INVALID: sessionTagsDefinitions item must be an object');
        }
        if (checkPrototypePollution(tag)) {
          throw new Error('LEGACY_MODELS_INVALID: Dangerous prototype pollution detected in tag');
        }
        if (!isSafeIdString(tag.id, 128)) {
          throw new Error('LEGACY_MODELS_INVALID: Invalid or dangerous tag id in sessionTagsDefinitions');
        }
        if (typeof tag.name !== 'string' || !tag.name.trim() || tag.name.trim().length > 100) {
          throw new Error('LEGACY_MODELS_INVALID: tag.name must be a non-empty string <= 100 chars');
        }
        if (tag.color !== undefined && (typeof tag.color !== 'string' || tag.color.length > 50)) {
          throw new Error('LEGACY_MODELS_INVALID: tag.color must be a string <= 50 chars');
        }
        if (tag.createdAt !== undefined && typeof tag.createdAt !== 'string' && typeof tag.createdAt !== 'number') {
          throw new Error('LEGACY_MODELS_INVALID: tag.createdAt must be string or number');
        }
        if (tag.updatedAt !== undefined && typeof tag.updatedAt !== 'string' && typeof tag.updatedAt !== 'number') {
          throw new Error('LEGACY_MODELS_INVALID: tag.updatedAt must be string or number');
        }
      }
      initialTags = deepClone(modelsConfig.sessionTagsDefinitions);
    }

    let initialMappings = {};
    if (modelsConfig.sessionTagMappings !== undefined) {
      if (typeof modelsConfig.sessionTagMappings !== 'object' || modelsConfig.sessionTagMappings === null || Array.isArray(modelsConfig.sessionTagMappings)) {
        throw new Error('LEGACY_MODELS_INVALID: sessionTagMappings must be an object');
      }
      if (checkPrototypePollution(modelsConfig.sessionTagMappings)) {
        throw new Error('LEGACY_MODELS_INVALID: Dangerous prototype pollution detected in sessionTagMappings');
      }
      for (const [sessionId, val] of Object.entries(modelsConfig.sessionTagMappings)) {
        if (!isSafeIdString(sessionId, 256)) {
          throw new Error('LEGACY_MODELS_INVALID: Invalid or dangerous sessionId in sessionTagMappings');
        }
        // 已有契约保留曾故意 nonarray 拒 test：若 val 是 array，检查每个 tagId；若不是 array，不清洗保留
        if (Array.isArray(val)) {
          for (const tagId of val) {
            if (!isSafeIdString(tagId, 128)) {
              throw new Error('LEGACY_MODELS_INVALID: Invalid or dangerous tagId in sessionTagMappings');
            }
          }
        }
      }
      // 历史 mapping 值 deepClone 不清洗（非数组不改成 []）
      initialMappings = deepClone(modelsConfig.sessionTagMappings);
    }

    let initialColors = {};
    if (modelsConfig.sessionColors !== undefined) {
      if (typeof modelsConfig.sessionColors !== 'object' || modelsConfig.sessionColors === null || Array.isArray(modelsConfig.sessionColors)) {
        throw new Error('LEGACY_MODELS_INVALID: sessionColors must be an object');
      }
      if (checkPrototypePollution(modelsConfig.sessionColors)) {
        throw new Error('LEGACY_MODELS_INVALID: Dangerous prototype pollution detected in sessionColors');
      }
      for (const [sessionId, color] of Object.entries(modelsConfig.sessionColors)) {
        if (!isSafeIdString(sessionId, 256)) {
          throw new Error('LEGACY_MODELS_INVALID: Invalid or dangerous sessionId in sessionColors');
        }
        if (typeof color !== 'string' || !color.trim() || color.length > 50) {
          throw new Error('LEGACY_MODELS_INVALID: color must be a non-empty string <= 50 chars in sessionColors');
        }
      }
      initialColors = deepClone(modelsConfig.sessionColors);
    }

    const initialState = {
      sessionTagsDefinitions: initialTags,
      sessionTagMappings: initialMappings,
      sessionColors: initialColors,
      enhancementSettingsByClient: {}
    };

    if (!this._validateStateStructure(initialState)) {
      throw new Error('LEGACY_MODELS_INVALID: Invalid state structure');
    }

    const initialRevision = 1;
    const nowIso = new Date().toISOString();
    const timestamp = Date.now();

    ensureDir(this.stateDir);
    ensureDir(this.snapshotsDir);

    const initJournalEntry = {
      type: 'init',
      revision: initialRevision,
      timestamp,
      operations: [],
      state: initialState,
      acknowledgedOpIds: [],
      tagIdRemap: {},
      previousHash: null,
      storageVersion: 1
    };

    initJournalEntry.hash = computeEntryHash(initJournalEntry);

    // 1. 追加 journal.jsonl
    appendJournalLine(this.journalFile, initJournalEntry);

    // 2. snapshot
    const snapFileName = `snapshot_${String(initialRevision).padStart(8, '0')}.json`;
    const snapPath = path.join(this.snapshotsDir, snapFileName);
    atomicWriteJson(snapPath, {
      revision: initialRevision,
      timestamp,
      operations: [],
      state: initialState,
      storageVersion: 1
    });

    // 3. current.json
    atomicWriteJson(this.currentFile, {
      ok: true,
      revision: initialRevision,
      state: initialState,
      storageVersion: 1,
      updatedAt: nowIso
    });

    this.revision = initialRevision;
    this.state = initialState;
    this.lastHash = initJournalEntry.hash;
    this.isInitialized = true;
    this.needsReload = false;
    this.seenOpIds.clear();
    this.tagAliases.clear();

    try {
      const st = fs.statSync(this.journalFile);
      this._lastJournalMtimeMs = st.mtimeMs;
      this._lastJournalSize = st.size;
    } catch (_) {}

    return {
      ok: true,
      revision: this.revision,
      state: deepClone(this.state),
      storageVersion: 1
    };
  }

  initializeFromLegacyLocked(opts) {
    return this._initializeFromLegacyLocked(opts);
  }

  initializeFromLegacy(opts) {
    return withAgentStateLockSync(this.agentDir, () => {
      return this._initializeFromLegacyLocked(opts);
    });
  }

  _ensureInitializedFromLegacyLocked({ modelsConfigPath } = {}) {
    this._loadFromDisk(true);
    if (this.isInitialized && this.state) {
      return {
        ok: true,
        revision: this.revision,
        state: deepClone(this.state),
        storageVersion: 1,
        alreadyInitialized: true
      };
    }

    const targetModelsPath = modelsConfigPath || path.join(this.agentDir, 'models.json');
    if (fs.existsSync(targetModelsPath)) {
      return this._initializeFromLegacyLocked({ modelsConfigPath: targetModelsPath });
    }

    // 缺 models 时安全创建 empty tags 不创建 models 凭据
    const initialState = {
      sessionTagsDefinitions: [],
      sessionTagMappings: {},
      sessionColors: {},
      enhancementSettingsByClient: {}
    };

    const initialRevision = 1;
    const nowIso = new Date().toISOString();
    const timestamp = Date.now();

    ensureDir(this.stateDir);
    ensureDir(this.snapshotsDir);

    const initJournalEntry = {
      type: 'init',
      revision: initialRevision,
      timestamp,
      operations: [],
      state: initialState,
      acknowledgedOpIds: [],
      tagIdRemap: {},
      previousHash: null,
      storageVersion: 1
    };

    initJournalEntry.hash = computeEntryHash(initJournalEntry);

    appendJournalLine(this.journalFile, initJournalEntry);

    const snapFileName = `snapshot_${String(initialRevision).padStart(8, '0')}.json`;
    const snapPath = path.join(this.snapshotsDir, snapFileName);
    atomicWriteJson(snapPath, {
      revision: initialRevision,
      timestamp,
      operations: [],
      state: initialState,
      storageVersion: 1
    });

    atomicWriteJson(this.currentFile, {
      ok: true,
      revision: initialRevision,
      state: initialState,
      storageVersion: 1,
      updatedAt: nowIso
    });

    this.revision = initialRevision;
    this.state = initialState;
    this.lastHash = initJournalEntry.hash;
    this.isInitialized = true;
    this.needsReload = false;
    this.seenOpIds.clear();
    this.tagAliases.clear();

    try {
      const st = fs.statSync(this.journalFile);
      this._lastJournalMtimeMs = st.mtimeMs;
      this._lastJournalSize = st.size;
    } catch (_) {}

    return {
      ok: true,
      revision: this.revision,
      state: deepClone(this.state),
      storageVersion: 1
    };
  }

  ensureInitializedFromLegacyLocked(opts) {
    return this._ensureInitializedFromLegacyLocked(opts);
  }

  ensureInitializedFromLegacy(opts) {
    return withAgentStateLockSync(this.agentDir, () => {
      return this._ensureInitializedFromLegacyLocked(opts);
    });
  }

  read() {
    return withAgentStateReadLockSync(this.agentDir, () => {
      this._loadFromDisk(false);
      if (!this.isInitialized || !this.state) {
        const err = new Error('NOT_INITIALIZED: Enhancement state store has not been initialized');
        err.code = 'NOT_INITIALIZED';
        throw err;
      }
      return {
        ok: true,
        revision: this.revision,
        state: deepClone(this.state),
        storageVersion: 1
      };
    });
  }

  _commitLocked(operations) {
    this._loadFromDisk(true);
    if (!this.isInitialized || !this.state) {
      const err = new Error('NOT_INITIALIZED: Enhancement state store has not been initialized');
      err.code = 'NOT_INITIALIZED';
      throw err;
    }

    // 仅加强涉及 workgroup 的 opId：在去重/确认之前比较内容，普通旧操作保留原语义。
    const batchOperationsById = new Map();
    for (const op of operations) {
      const previous = batchOperationsById.get(op.opId);
      if (previous && (WORKGROUP_TYPES.has(previous.type) || WORKGROUP_TYPES.has(op.type))) {
        if (!WORKGROUP_TYPES.has(previous.type) || !WORKGROUP_TYPES.has(op.type) ||
            workgroupOperationFingerprint(previous) !== workgroupOperationFingerprint(op)) {
          throw new Error('WORKGROUP_OP_ID_CONFLICT: Same batch opId has different content');
        }
      }
      if (!previous) batchOperationsById.set(op.opId, op);
      if (WORKGROUP_TYPES.has(op.type) && this.seenOpIds.has(op.opId)) {
        const recorded = this.state.workgroupOperationFingerprints;
        if (!recorded || !Object.hasOwn(recorded, op.opId) || recorded[op.opId] !== workgroupOperationFingerprint(op)) {
          throw new Error('WORKGROUP_OP_ID_CONFLICT: Committed opId is unbound or has different content');
        }
      }
    }

    // 同批次 opId 去重
    const seenInBatch = new Set();
    const deduplicatedBatchOps = [];
    for (const op of operations) {
      const opIdStr = String(op.opId);
      if (!seenInBatch.has(opIdStr)) {
        seenInBatch.add(opIdStr);
        deduplicatedBatchOps.push(op);
      }
    }

    // 区分全新操作与已处理的重复操作
    const newOperations = [];
    const duplicateOpIds = [];
    for (const op of deduplicatedBatchOps) {
      const opIdStr = String(op.opId);
      if (this.seenOpIds.has(opIdStr)) {
        duplicateOpIds.push(opIdStr);
      } else {
        newOperations.push(op);
      }
    }

    // 无新 op 的幂等重试：不增 revision，不写盘，返回已有 ack 与 alias
    if (newOperations.length === 0) {
      const relevantAliases = {};
      for (const op of deduplicatedBatchOps) {
        const targetTagId = op.tagId || (op.tag && op.tag.id);
        if (targetTagId && this.tagAliases.has(String(targetTagId))) {
          relevantAliases[String(targetTagId)] = this.tagAliases.get(String(targetTagId));
        }
      }
      return {
        ok: true,
        revision: this.revision,
        state: deepClone(this.state),
        acknowledgedOpIds: [...seenInBatch],
        tagIdRemap: relevantAliases,
        storageVersion: 1
      };
    }

    // 执行新操作
    const draftState = deepClone(this.state);
    const acknowledgedOpIds = [...duplicateOpIds];
    const batchTagIdRemap = {};
    // Preserve names used transiently within the same atomic operation batch.
    const batchWorkgroupCodes = new Set();
    for (const op of newOperations) {
      const name = op.type === 'tag_create' ? op.tag?.name : op.type === 'tag_update' ? op.updates?.name : undefined;
      const code = workgroupCodeFromName(name);
      if (code) batchWorkgroupCodes.add(code);
    }

    for (const op of newOperations) {
      const opIdStr = String(op.opId);
      const type = op.type;

      if (WORKGROUP_TYPES.has(type)) {
        assertRegisteredMembers(draftState);
        for (const group of Object.values(draftState.workgroups || {})) {
          assertHistoricalMember(this.workgroupHistory, group.masterSessionId, group.masterTagId, masterLabel(group.groupCode));
          for (const worker of group.workers) {
            assertHistoricalMember(this.workgroupHistory, worker.sessionId, worker.tagId, workerLabel(group.groupCode, worker.workerIndex));
          }
        }
      }

      switch (type) {
        case 'tag_create': {
          const rawId = String(op.tag.id);
          const trimmedName = op.tag.name.trim().toLowerCase();
          const existingTag = draftState.sessionTagsDefinitions.find(
            (t) => (t && typeof t.name === 'string' ? t.name.trim().toLowerCase() : '') === trimmedName
          );

          if (existingTag) {
            batchTagIdRemap[rawId] = String(existingTag.id);
          } else {
            const targetId = this._resolveTargetTagId(rawId, batchTagIdRemap);
            const alreadyExistsId = draftState.sessionTagsDefinitions.some((t) => t && t.id === targetId);
            if (!alreadyExistsId) {
              const newTagDef = {
                id: targetId,
                name: op.tag.name.trim()
              };
              if (op.tag.color !== undefined) newTagDef.color = op.tag.color.trim();
              if (op.tag.createdAt !== undefined) newTagDef.createdAt = op.tag.createdAt;
              if (op.tag.updatedAt !== undefined) newTagDef.updatedAt = op.tag.updatedAt;
              draftState.sessionTagsDefinitions.push(newTagDef);
            }
          }
          break;
        }

        case 'tag_update': {
          const targetId = this._resolveTargetTagId(op.tagId, batchTagIdRemap);
          const targetTag = draftState.sessionTagsDefinitions.find((t) => t && t.id === targetId);
          if (targetTag) {
            if (op.updates.name !== undefined) {
              targetTag.name = op.updates.name.trim();
            }
            if (op.updates.color !== undefined) {
              targetTag.color = op.updates.color.trim();
            }
            if (targetTag.updatedAt !== undefined || op.updates.updatedAt !== undefined) {
              targetTag.updatedAt = new Date().toISOString();
            }
          }
          break;
        }

        case 'tag_delete': {
          const targetId = this._resolveTargetTagId(op.tagId, batchTagIdRemap);
          draftState.sessionTagsDefinitions = draftState.sessionTagsDefinitions.filter((t) => t?.id !== targetId);

          // 级联清理 mappings 中的 targetId
          for (const sId of Object.keys(draftState.sessionTagMappings)) {
            const list = draftState.sessionTagMappings[sId];
            if (Array.isArray(list) && list.includes(targetId)) {
              const filtered = list.filter((id) => id !== targetId);
              if (filtered.length === 0) {
                delete draftState.sessionTagMappings[sId];
              } else {
                draftState.sessionTagMappings[sId] = filtered;
              }
            }
          }
          break;
        }

        case 'session_tag_add': {
          const targetId = this._resolveTargetTagId(op.tagId, batchTagIdRemap);
          // 后续新关联不存在 tag 拒绝！
          const tagExists = draftState.sessionTagsDefinitions.some((t) => t && t.id === targetId);
          if (!tagExists) {
            throw new Error(`TAG_NOT_FOUND: Tag ${targetId} does not exist`);
          }

          const sId = String(op.sessionId);
          if (Object.hasOwn(draftState.sessionTagMappings, sId) && !Array.isArray(draftState.sessionTagMappings[sId])) {
            throw new Error('MAPPING_NOT_ARRAY: preserve historical mapping until explicitly resolved');
          }
          const currentList = Array.isArray(draftState.sessionTagMappings[sId])
            ? [...draftState.sessionTagMappings[sId]]
            : [];
          if (!currentList.includes(targetId)) {
            currentList.push(targetId);
            draftState.sessionTagMappings[sId] = currentList;
          }
          break;
        }

        case 'session_tag_remove': {
          const targetId = this._resolveTargetTagId(op.tagId, batchTagIdRemap);
          const sId = String(op.sessionId);
          if (Array.isArray(draftState.sessionTagMappings[sId])) {
            const filtered = draftState.sessionTagMappings[sId].filter((id) => id !== targetId);
            if (filtered.length === 0) {
              delete draftState.sessionTagMappings[sId];
            } else {
              draftState.sessionTagMappings[sId] = filtered;
            }
          }
          break;
        }

        case 'session_tag_clear': {
          const sId = String(op.sessionId);
          if (draftState.sessionTagMappings[sId]) {
            delete draftState.sessionTagMappings[sId];
          }
          break;
        }

        case 'session_color_set': {
          const sId = String(op.sessionId);
          draftState.sessionColors[sId] = op.color.trim();
          break;
        }

        case 'session_color_clear': {
          const sId = String(op.sessionId);
          if (draftState.sessionColors[sId]) {
            delete draftState.sessionColors[sId];
          }
          break;
        }

        case 'preferences_snapshot': {
          const cId = String(op.clientId);
          const existingClientPrefs = draftState.enhancementSettingsByClient[cId] || {};
          const newClientPrefs = { ...existingClientPrefs };

          for (const [key, val] of Object.entries(op.values)) {
            newClientPrefs[key] = val;
          }
          draftState.enhancementSettingsByClient[cId] = newClientPrefs;
          break;
        }

        case 'workgroup_master_assign': {
          if (!draftState.workgroups || typeof draftState.workgroups !== 'object') {
            draftState.workgroups = {};
          }
          const mSessionId = String(op.sessionId);
          const existingRole = findSessionWorkgroupRole(draftState.workgroups, mSessionId);
          if (existingRole) {
            throw new Error(`SESSION_ALREADY_IN_WORKGROUP: Session ${mSessionId} is already assigned as ${existingRole.role} in group ${existingRole.groupCode}`);
          }

          assertSessionLabels(draftState, mSessionId);
          const groupCode = findNextAvailableGroupCode(draftState, this.workgroupHistory, batchWorkgroupCodes);
          const masterTagId = this._allocateWorkgroupTagId(draftState, op.tagId, groupCode.toLowerCase(), batchTagIdRemap);

          const nowIso = new Date().toISOString();
          const tagColor = op.color ? String(op.color).trim() : '#2563eb';

          const newTagDef = {
            id: masterTagId,
            name: masterLabel(groupCode),
            color: tagColor,
            createdAt: nowIso,
            updatedAt: nowIso
          };
          draftState.sessionTagsDefinitions.push(newTagDef);

          if (Object.hasOwn(draftState.sessionTagMappings, mSessionId) && !Array.isArray(draftState.sessionTagMappings[mSessionId])) {
            throw new Error('MAPPING_NOT_ARRAY: preserve historical mapping until explicitly resolved');
          }
          const currentMappings = Array.isArray(draftState.sessionTagMappings[mSessionId])
            ? [...draftState.sessionTagMappings[mSessionId]]
            : [];
          if (!currentMappings.includes(masterTagId)) {
            currentMappings.push(masterTagId);
            draftState.sessionTagMappings[mSessionId] = currentMappings;
          }

          const timestamp = op.timestamp !== undefined ? op.timestamp : Date.now();
          draftState.workgroups[groupCode] = {
            id: groupCode,
            groupId: groupCode,
            groupCode,
            masterSessionId: mSessionId,
            masterTagId,
            rootTagId: masterTagId,
            nextWorkerIndex: 1,
            createdAt: timestamp,
            updatedAt: timestamp,
            workers: []
          };

          break;
        }

        case 'workgroup_worker_assign': {
          if (!draftState.workgroups || typeof draftState.workgroups !== 'object') {
            draftState.workgroups = {};
          }
          let targetGroup = null;
          if (op.groupId !== undefined) {
            targetGroup = draftState.workgroups[String(op.groupId)];
          } else if (op.masterSessionId !== undefined) {
            const mId = String(op.masterSessionId);
            targetGroup = Object.values(draftState.workgroups).find((g) => g && g.masterSessionId === mId);
          }

          if (!targetGroup) {
            throw new Error(`WORKGROUP_NOT_FOUND: Target workgroup not found`);
          }

          if (op.groupId !== undefined && op.masterSessionId !== undefined) {
            if (targetGroup.groupId !== String(op.groupId) || targetGroup.masterSessionId !== String(op.masterSessionId)) {
              throw new Error(`WORKGROUP_MISMATCH: groupId and masterSessionId do not match`);
            }
          }

          const groupCode = targetGroup.groupCode;

          // 上方已在锁内核验所有已登记成员的精确中文名称及唯一映射。
          const masterTag = draftState.sessionTagsDefinitions.find((t) => t && t.id === targetGroup.masterTagId);

          const wSessionId = String(op.sessionId !== undefined ? op.sessionId : op.workerSessionId);
          if (wSessionId === targetGroup.masterSessionId) {
            throw new Error(`SESSION_IS_MASTER: Worker session ${wSessionId} cannot be the master of group ${groupCode}`);
          }

          const existingRole = findSessionWorkgroupRole(draftState.workgroups, wSessionId);
          if (existingRole) {
            throw new Error(`SESSION_ALREADY_IN_WORKGROUP: Session ${wSessionId} is already assigned as ${existingRole.role} in group ${existingRole.groupCode}`);
          }

          assertSessionLabels(draftState, wSessionId);
          const wIndex = targetGroup.nextWorkerIndex;
          if (!Number.isSafeInteger(wIndex + 1)) throw new Error('WORKGROUP_CONFLICT: Worker counter exhausted');
          const workerTagName = workerLabel(groupCode, wIndex);
          if (draftState.sessionTagsDefinitions.some((tag) => tag && typeof tag.name === 'string' && tag.name.trim().toLowerCase() === workerTagName.toLowerCase())) {
            throw new Error('WORKGROUP_CONFLICT: Worker label is occupied; refusing to skip or hijack it');
          }
          targetGroup.nextWorkerIndex = wIndex + 1;
          const workerTagId = this._allocateWorkgroupTagId(draftState, op.tagId, `${groupCode.toLowerCase()}${wIndex}`, batchTagIdRemap);

          const nowIso = new Date().toISOString();
          const workerColor = op.color ? String(op.color).trim() : (masterTag.color || '#2563eb');

          const newTagDef = {
            id: workerTagId,
            name: workerTagName,
            color: workerColor,
            createdAt: nowIso,
            updatedAt: nowIso
          };
          draftState.sessionTagsDefinitions.push(newTagDef);

          if (Object.hasOwn(draftState.sessionTagMappings, wSessionId) && !Array.isArray(draftState.sessionTagMappings[wSessionId])) {
            throw new Error('MAPPING_NOT_ARRAY: preserve historical mapping until explicitly resolved');
          }
          const currentMappings = Array.isArray(draftState.sessionTagMappings[wSessionId])
            ? [...draftState.sessionTagMappings[wSessionId]]
            : [];
          if (!currentMappings.includes(workerTagId)) {
            currentMappings.push(workerTagId);
            draftState.sessionTagMappings[wSessionId] = currentMappings;
          }

          const timestamp = op.timestamp !== undefined ? op.timestamp : Date.now();
          targetGroup.workers.push({
            sessionId: wSessionId,
            tagId: workerTagId,
            workerIndex: wIndex,
            name: workerTagName,
            assignedAt: timestamp
          });
          targetGroup.updatedAt = timestamp;

          break;
        }

        case 'workgroup_adopt': {
          if (!draftState.workgroups || typeof draftState.workgroups !== 'object') {
            draftState.workgroups = {};
          }
          const rootTagId = String(op.rootTagId);
          const masterTag = draftState.sessionTagsDefinitions.find((t) => t && t.id === rootTagId);
          if (!masterTag) {
            throw new Error(`TAG_NOT_FOUND: rootTagId ${rootTagId} does not exist in sessionTagsDefinitions`);
          }

          const rootMatch = typeof masterTag.name === 'string' ? /^主控 ([A-Z]{1,80})$/.exec(masterTag.name) : null;
          if (!rootMatch) {
            throw new Error('INVALID_GROUP_CODE: Root tag name must be exactly 主控 <uppercase group code>');
          }
          const groupCode = rootMatch[1];

          if (op.groupId !== undefined && String(op.groupId) !== groupCode) {
            throw new Error(`GROUP_ID_MISMATCH: Provided groupId "${op.groupId}" does not match rootTag name "${groupCode}"`);
          }

          if (draftState.workgroups[groupCode]) {
            throw new Error(`WORKGROUP_ALREADY_EXISTS: Workgroup ${groupCode} is already registered`);
          }

          const matchedSessions = Object.entries(draftState.sessionTagMappings)
            .filter(([, list]) => Array.isArray(list) && list.includes(rootTagId)).map(([id]) => id);
          if (matchedSessions.length !== 1) throw new Error('MAPPING_NOT_FOUND: Root tag must have exactly one master session');
          const masterSessionId = op.masterSessionId !== undefined ? op.masterSessionId : matchedSessions[0];
          assertExclusiveMember(draftState, masterSessionId, rootTagId, masterLabel(groupCode));
          assertHistoricalMember(this.workgroupHistory, masterSessionId, rootTagId, masterLabel(groupCode), true);

          const existingMasterRole = findSessionWorkgroupRole(draftState.workgroups, masterSessionId);
          if (existingMasterRole) {
            throw new Error(`SESSION_ALREADY_IN_WORKGROUP: Master session ${masterSessionId} is already assigned in group ${existingMasterRole.groupCode}`);
          }

          const workersInput = op.workers;
          const seenWorkerSessions = new Set();
          const seenWorkerTagIds = new Set();
          const seenWorkerIndices = new Set();
          const validatedWorkers = [];

          const workerRegex = new RegExp(`^被控 ${groupCode}([1-9][0-9]*)$`);

          for (const w of workersInput) {
            const wSessionId = String(w.sessionId);
            const wTagId = String(w.tagId);

            if (wSessionId === masterSessionId) {
              throw new Error(`SESSION_IS_MASTER: Worker session ${wSessionId} cannot be the master session`);
            }

            if (seenWorkerSessions.has(wSessionId)) {
              throw new Error(`DUPLICATE_WORKER_SESSION: Duplicate worker sessionId ${wSessionId} in adopt payload`);
            }
            seenWorkerSessions.add(wSessionId);

            if (seenWorkerTagIds.has(wTagId)) {
              throw new Error(`DUPLICATE_WORKER_TAG: Duplicate worker tagId ${wTagId} in adopt payload`);
            }
            seenWorkerTagIds.add(wTagId);

            const wTag = draftState.sessionTagsDefinitions.find((t) => t && t.id === wTagId);
            if (!wTag) {
              throw new Error(`TAG_NOT_FOUND: Worker tag ${wTagId} does not exist`);
            }

            const match = typeof wTag.name === 'string' ? wTag.name.match(workerRegex) : null;
            if (!match) {
              throw new Error(`WORKER_TAG_NAME_MISMATCH: Worker tag must be exactly 被控 ${groupCode}<positive number>`);
            }

            const wIndex = Number(match[1]);
            if (!Number.isSafeInteger(wIndex) || !Number.isSafeInteger(wIndex + 1)) {
              throw new Error('WORKGROUP_CONFLICT: Worker index is outside the safe integer range');
            }
            if (seenWorkerIndices.has(wIndex)) {
              throw new Error(`DUPLICATE_WORKER_INDEX: Duplicate worker index ${wIndex} in adopt payload`);
            }
            seenWorkerIndices.add(wIndex);

            const wMappings = draftState.sessionTagMappings[wSessionId];
            if (!Array.isArray(wMappings) || !wMappings.includes(wTagId)) {
              throw new Error(`MAPPING_NOT_FOUND: Worker session ${wSessionId} is not mapped to tag ${wTagId}`);
            }

            assertExclusiveMember(draftState, wSessionId, wTagId, workerLabel(groupCode, wIndex));
            assertHistoricalMember(this.workgroupHistory, wSessionId, wTagId, workerLabel(groupCode, wIndex), true);
            const existingWRole = findSessionWorkgroupRole(draftState.workgroups, wSessionId);
            if (existingWRole) {
              throw new Error(`SESSION_ALREADY_IN_WORKGROUP: Worker session ${wSessionId} is already assigned in group ${existingWRole.groupCode}`);
            }

            validatedWorkers.push({
              sessionId: wSessionId,
              tagId: wTagId,
              workerIndex: wIndex,
              name: wTag.name,
              assignedAt: op.timestamp !== undefined ? op.timestamp : Date.now()
            });
          }

          assertGroupNamespace(draftState, groupCode, new Set([rootTagId, ...validatedWorkers.map((worker) => worker.tagId)]));
          const maxWorkerIndex = validatedWorkers.reduce((max, w) => Math.max(max, w.workerIndex), 0);
          const nextWorkerIndex = maxWorkerIndex + 1;

          const timestamp = op.timestamp !== undefined ? op.timestamp : Date.now();

          draftState.workgroups[groupCode] = {
            id: groupCode,
            groupId: groupCode,
            groupCode,
            masterSessionId,
            masterTagId: rootTagId,
            rootTagId,
            nextWorkerIndex,
            createdAt: timestamp,
            updatedAt: timestamp,
            workers: validatedWorkers
          };

          break;
        }
      }

      if (WORKGROUP_TYPES.has(type)) {
        assertRegisteredMembers(draftState);
        if (draftState.workgroupOperationFingerprints === undefined) draftState.workgroupOperationFingerprints = {};
        draftState.workgroupOperationFingerprints[opIdStr] = workgroupOperationFingerprint(op);
      }
      acknowledgedOpIds.push(opIdStr);
    }

    const newRevision = this.revision + 1;
    const timestamp = Date.now();
    const nowIso = new Date().toISOString();

    const journalEntry = {
      type: 'commit',
      revision: newRevision,
      timestamp,
      operations: deepClone(newOperations),
      state: draftState,
      acknowledgedOpIds: [...acknowledgedOpIds],
      tagIdRemap: { ...batchTagIdRemap },
      previousHash: this.lastHash,
      storageVersion: 1
    };

    journalEntry.hash = computeEntryHash(journalEntry);

    // 唯一提交点：写入并 fsync 追加 journal.jsonl
    try {
      appendJournalLine(this.journalFile, journalEntry);
    } catch (appendErr) {
      this.needsReload = true;
      throw appendErr;
    }

    // 投影更新：snapshot 与 current.json
    try {
      const snapFileName = `snapshot_${String(newRevision).padStart(8, '0')}.json`;
      const snapPath = path.join(this.snapshotsDir, snapFileName);
      atomicWriteJson(snapPath, {
        revision: newRevision,
        timestamp,
        operations: deepClone(newOperations),
        state: draftState,
        storageVersion: 1
      });

      atomicWriteJson(this.currentFile, {
        ok: true,
        revision: newRevision,
        state: draftState,
        storageVersion: 1,
        updatedAt: nowIso
      });
    } catch (projectionErr) {
      // 写日志后投影失败，后续调用必须重新加载已提交日志，不能继续旧缓存
      this.needsReload = true;
      throw projectionErr;
    }

    // 提交成功，更新内存缓存
    this.revision = newRevision;
    this.state = draftState;
    this.lastHash = journalEntry.hash;
    this.needsReload = false;

    try {
      const st = fs.statSync(this.journalFile);
      this._lastJournalMtimeMs = st.mtimeMs;
      this._lastJournalSize = st.size;
    } catch (_) {}

    for (const opId of acknowledgedOpIds) {
      this.seenOpIds.add(String(opId));
    }
    for (const [k, v] of Object.entries(batchTagIdRemap)) {
      this.tagAliases.set(String(k), String(v));
    }

    return {
      ok: true,
      revision: this.revision,
      state: deepClone(this.state),
      acknowledgedOpIds,
      tagIdRemap: batchTagIdRemap,
      storageVersion: 1
    };
  }

  commitLocked(operations) {
    if (!Array.isArray(operations)) {
      throw new Error('operations must be an array');
    }
    if (operations.length > 100) {
      throw new Error('Batch size exceeds maximum limit of 100 operations');
    }
    for (const op of operations) {
      validateOperationSchema(op);
    }
    return this._commitLocked(operations);
  }

  commitSync(operations) {
    if (!Array.isArray(operations)) {
      throw new Error('operations must be an array');
    }
    if (operations.length > 100) {
      throw new Error('Batch size exceeds maximum limit of 100 operations');
    }
    for (const op of operations) {
      validateOperationSchema(op);
    }

    return withAgentStateLockSync(this.agentDir, () => {
      return this._commitLocked(operations);
    });
  }

  commit(operations) {
    if (!Array.isArray(operations)) {
      return Promise.reject(new Error('operations must be an array'));
    }
    if (operations.length > 100) {
      return Promise.reject(new Error('Batch size exceeds maximum limit of 100 operations'));
    }

    for (const op of operations) {
      try {
        validateOperationSchema(op);
      } catch (err) {
        return Promise.reject(err);
      }
    }

    return withAgentStateLock(this.agentDir, async () => {
      return this._commitLocked(operations);
    });
  }
}

function createStateStore({ agentDir }) {
  const store = new EnhancementStateStore({ agentDir });
  return {
    initializeFromLegacy: (opts) => store.initializeFromLegacy(opts),
    initializeFromLegacyLocked: (opts) => store.initializeFromLegacyLocked(opts),
    ensureInitializedFromLegacy: (opts) => store.ensureInitializedFromLegacy(opts),
    ensureInitializedFromLegacyLocked: (opts) => store.ensureInitializedFromLegacyLocked(opts),
    read: () => store.read(),
    commit: (operations) => store.commit(operations),
    commitSync: (operations) => store.commitSync(operations),
    commitLocked: (operations) => store.commitLocked(operations),
    recoverStaleLock: (opts) => recoverStaleLock(agentDir, opts),
    withLock: (fn, opts) => withAgentStateLock(agentDir, fn, opts),
    withLockSync: (fn, opts) => withAgentStateLockSync(agentDir, fn, opts),
    withReadLockSync: (fn, opts) => withAgentStateReadLockSync(agentDir, fn, opts)
  };
}

module.exports = {
  createStateStore,
  withAgentStateLock,
  withAgentStateLockSync,
  withAgentStateReadLockSync,
  recoverStaleLock,
  EnhancementStateStore
};
