import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { projectCodexPage } from './codex-projection.ts';

const sourceText = fs.readFileSync(new URL('./codex-engine.ts', import.meta.url), 'utf8');
const file = ts.createSourceFile('engine.ts', sourceText, ts.ScriptTarget.Latest, true);
const names = ['rowTextForSource', 'rowText', 'codexSessionPage', 'codexSessionPageForSource', 'readCodexSession'];
const code = file.statements
  .filter(statement => ts.isFunctionDeclaration(statement) && names.includes(statement.name?.text))
  .map(statement => statement.getText(file).replace('export ', ''))
  .join('\n');
const js = ts.transpileModule(code, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

class BridgeError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const id = 'codex:12345678-1234-4234-8234-123456789ab0';
const defaultSource = { identity: 'fixture', connectionId: undefined, cacheKey: 'legacy' };
const meta = { id, cwd: '/project', title: 'history', status: 'idle', historyComplete: true };
const page = (rows = []) => ({ epoch: 'e', sequence: 1, rows, meta, hasMore: false });

function build(reader, configuredSources = new Map([[id, defaultSource]])) {
  const currentIdentities = new Map(
    [...configuredSources.values()].map(item => [item.connectionId, item.identity]),
  );
  let sourceReads = 0;
  let currentSourceChecks = 0;
  const api = new Function(
    'codexBridgeJson', 'CodexBridgeError', 'projectCodexPage', 'codexThreadId',
    'codexSessionContext', 'codexBridgeOptions', 'assertCurrentCodexSource',
    js + ';return {readCodexSession,codexSessionPage,rowText}',
  )(
    async (path, body, options = {}) => {
      const currentIdentity = currentIdentities.get(options.connectionId);
      if (options.connectionIdentity !== currentIdentity) {
        throw new BridgeError('Codex source changed', 409);
      }
      return reader(path, body, options);
    },
    BridgeError,
    projectCodexPage,
    value => value.split(':').at(-1),
    async sessionId => {
      sourceReads++;
      const resolved = configuredSources.get(sessionId);
      if (!resolved) throw new BridgeError('Unknown Codex session source', 409);
      return resolved;
    },
    (resolved, extra = {}) => ({
      connectionIdentity: resolved.identity,
      ...(resolved.connectionId ? { connectionId: resolved.connectionId } : {}),
      ...extra,
    }),
    async resolved => {
      currentSourceChecks++;
      if (currentIdentities.get(resolved.connectionId) !== resolved.identity) {
        throw new BridgeError('Codex source changed', 409);
      }
    },
  );

  return {
    api,
    sourceReads: () => sourceReads,
    currentSourceChecks: () => currentSourceChecks,
    setCurrentIdentity: (connectionId, identity) => currentIdentities.set(connectionId, identity),
  };
}

test('initial read forwards tail and cancellation rather than expanding all history', async () => {
  const calls = [];
  const signal = new AbortController().signal;
  const request = new Request('http://test/?tail=1', { signal });
  const harness = build(async (path, _body, options) => {
    calls.push({ path, options });
    return page();
  });

  await harness.api.readCodexSession(id, request);

  assert.match(calls[0].path, /limit=1$/);
  assert.equal(calls[0].options.signal, request.signal);
  assert.equal(calls.length, 1);
  assert.equal(harness.sourceReads(), 1, 'initial history reuses the resolved source');
  assert.equal(harness.currentSourceChecks(), 1, 'source is revalidated before returning');
});

test('older page reset is rejected before duplicate tail can be prepended', async () => {
  const harness = build(async () => ({ ...page(), reset: true }));

  await assert.rejects(harness.api.codexSessionPage(id, { before: 'old.key' }), error => error.status === 409);
});

test('history expands multiple replies with one source read and keeps cancellation', async () => {
  let active = 0;
  let maximumActive = 0;
  const detailOptions = [];
  const signal = new AbortController().signal;
  const rows = Array.from({ length: 9 }, (_, index) => ({
    key: String(index), role: 'assistant', truncated: true, text: 'preview', version: 'v',
  }));
  const harness = build(async (path, _body, options) => {
    if (path.includes('/timeline?')) return page(rows);
    detailOptions.push(options);
    active++;
    maximumActive = Math.max(maximumActive, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    return { version: 'v', offset: 0, text: 'full', next: null };
  });

  const result = await harness.api.codexSessionPage(id, { signal });

  assert.equal(maximumActive, 4);
  assert.equal(harness.sourceReads(), 1, 'truncated rows reuse the history request source');
  assert.equal(harness.currentSourceChecks(), 1, 'the original source is revalidated before returning');
  assert.equal(detailOptions.length, rows.length);
  assert(detailOptions.every(options => options.signal === signal));
  assert(result.rows.every(row => row.text === 'full' && !row.truncated));
});

test('history rejects a source change between the timeline and detail requests', async () => {
  const rows = [{ key: 'reply', role: 'assistant', truncated: true, text: 'preview', version: 'v' }];
  let detailCalls = 0;
  let harness;
  harness = build(async path => {
    if (path.includes('/timeline?')) {
      harness.setCurrentIdentity(undefined, 'replacement');
      return page(rows);
    }
    detailCalls++;
    return { version: 'v', offset: 0, text: 'full', next: null };
  });

  await assert.rejects(harness.api.codexSessionPage(id), error => error.status === 409);
  assert.equal(detailCalls, 0, 'a stale source must not send the detail request');
  assert.equal(harness.sourceReads(), 1);
});

test('history rejects a source change before returning an otherwise completed page', async () => {
  const rows = [{ key: 'reply', role: 'assistant', truncated: true, text: 'preview', version: 'v' }];
  let harness;
  harness = build(async path => {
    if (path.includes('/timeline?')) return page(rows);
    harness.setCurrentIdentity(undefined, 'replacement');
    return { version: 'v', offset: 0, text: 'full', next: null };
  });

  await assert.rejects(harness.api.codexSessionPage(id), error => error.status === 409);
  assert.equal(harness.currentSourceChecks(), 1, 'the original source is revalidated after detail reads');
  assert.equal(harness.sourceReads(), 1);
});

test('history detail reads remain isolated to the connection encoded in each session ID', async () => {
  const alphaId = 'codex:cc_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:12345678-1234-4234-8234-123456789ab1';
  const betaId = 'codex:cc_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb:12345678-1234-4234-8234-123456789ab2';
  const alpha = { identity: 'alpha-source', connectionId: 'cc_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', cacheKey: 'alpha' };
  const beta = { identity: 'beta-source', connectionId: 'cc_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', cacheKey: 'beta' };
  const sources = new Map([[alphaId, alpha], [betaId, beta]]);
  const calls = [];
  const rows = [{ key: 'reply', role: 'assistant', truncated: true, text: 'preview', version: 'v' }];
  const harness = build(async (path, _body, options) => {
    calls.push({ path, connectionId: options.connectionId, identity: options.connectionIdentity });
    return path.includes('/timeline?') ? page(rows.map(row => ({ ...row })))
      : { version: 'v', offset: 0, text: 'full', next: null };
  }, sources);

  await Promise.all([
    harness.api.codexSessionPage(alphaId),
    harness.api.codexSessionPage(betaId),
  ]);

  assert.deepEqual(calls.filter(call => call.path.includes('12345678-1234-4234-8234-123456789ab1')).map(call => [call.connectionId, call.identity]), [
    ['cc_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'alpha-source'],
    ['cc_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'alpha-source'],
  ]);
  assert.deepEqual(calls.filter(call => call.path.includes('12345678-1234-4234-8234-123456789ab2')).map(call => [call.connectionId, call.identity]), [
    ['cc_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'beta-source'],
    ['cc_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'beta-source'],
  ]);
  assert.equal(harness.sourceReads(), 2);
  assert.equal(harness.currentSourceChecks(), 2);
});
