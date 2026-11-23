import test from 'node:test';
import assert from 'node:assert/strict';
import { safeSessionId, sessionIdFromDiagnosticUrl, diagnosticRoute, sanitizeConnectionDiagnostic } from './connection-diagnostics.ts';

const thread = '22222222-2222-4222-8222-222222222222';
const source = 'cc_11111111-1111-4111-8111-111111111111';
const scoped = `codex:${source}:${thread}`;
const trace = '33333333-3333-4333-8333-333333333333';

test('connection-scoped Codex IDs survive diagnostic sanitization', () => {
  const path = `/api/sessions/${encodeURIComponent(scoped)}/timeline?secret=private`;
  assert.equal(safeSessionId(scoped), scoped);
  assert.equal(sessionIdFromDiagnosticUrl(path), scoped);
  assert.equal(diagnosticRoute(path), '/api/sessions/:id/timeline');
  const event = sanitizeConnectionDiagnostic({version:1,at:'2026-11-13T00:00:00Z',event:'failure',source:'browser',operation:'session_read',reason:'request_timeout',route:path,traceId:trace,sessionId:scoped,status:504});
  assert.equal(event.sessionId, scoped);
  assert.equal(event.route, '/api/sessions/:id/timeline');
  assert.equal(JSON.stringify(event).includes('private'), false);
});

test('legacy IDs remain accepted; invalid IDs and arbitrary route segments remain redacted', () => {
  assert.equal(safeSessionId(thread), thread);
  assert.equal(safeSessionId('codex:'+thread), 'codex:'+thread);
  for (const invalid of [`codex:cc_bad:${thread}`,`codex:${source}:not-a-uuid`,`${source}:${thread}`,`${scoped}:suffix`,'customer-private-text']) assert.equal(safeSessionId(invalid), undefined);
  assert.equal(diagnosticRoute(`/api/sessions/${encodeURIComponent(scoped)}/detail?token=secret`), '/api/sessions/:id/detail');
  assert.equal(diagnosticRoute(`/api/sessions/${encodeURIComponent(scoped)}/private-content`), '/api/sessions/:id/:id');
});
