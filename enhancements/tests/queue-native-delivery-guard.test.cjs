'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const hook = fs.readFileSync(path.join(__dirname, '../../hooks/useAgentSession.ts'), 'utf8');
const recallClient = fs.readFileSync(path.join(__dirname, '../../lib/queue-recall-client.ts'), 'utf8');

test('legacy DOM queue recall writer is retired and native queue-recall-client owns delivery', () => {
  { const p = path.join(__dirname, '../modules/05-composer-and-input-workflow.js'); const body = fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : ''; assert.ok(!body || (/^\/\/.*retired/i.test(body) && body.split(/\r?\n/).length <= 1), 'legacy module must be absent or a 1-line retired stub'); }
  assert.match(hook, /restoreRecalledPrompts\(payload, restoreSubmission\)/);
  assert.match(recallClient, /export async function restoreRecalledPrompts\(/);
});
