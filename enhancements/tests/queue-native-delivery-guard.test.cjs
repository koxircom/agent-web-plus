'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const hook = fs.readFileSync(path.join(__dirname, '../../hooks/useAgentSession.ts'), 'utf8');
const recallClient = fs.readFileSync(path.join(__dirname, '../../lib/queue-recall-client.ts'), 'utf8');

test('legacy DOM queue recall writer is retired and native queue-recall-client owns delivery', () => {
  assert.equal(fs.existsSync(path.join(__dirname, '../modules/05-composer-and-input-workflow.js')), false);
  assert.match(hook, /restoreRecalledPrompts\(payload, restoreSubmission\)/);
  assert.match(recallClient, /export async function restoreRecalledPrompts\(/);
});
