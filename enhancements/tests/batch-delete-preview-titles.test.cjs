'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../modules/05-composer-and-input-workflow.js'), 'utf8');

test('legacy single localStorage pointer is retired in favor of validated IDB batch recovery and title lookup', () => {
  assert.doesNotMatch(source, /function\s+saveBatchDeleteJobPointer\s*\(/);
  assert.doesNotMatch(source, /function\s+readBatchDeleteJobPointer\s*\(/);
  assert.match(source, /const BATCH_DELETE_DB_NAME = "pi-web-session-batch-delete-v2"/);

  const valStart = source.indexOf('  function validateLegacyBatchDeleteJobs(');
  const valEnd = source.indexOf('\n  async function migrateLegacyBatchDeleteRecovery(', valStart);
  assert.ok(valStart >= 0 && valEnd > valStart);

  const ctx = { Array, Set, JSON, Error };
  vm.createContext(ctx);
  vm.runInContext(source.slice(valStart, valEnd) + '\nthis.validate = validateLegacyBatchDeleteJobs;', ctx);

  const validId = '0123456789abcdef0123456789abcdef';
  const parsed = ctx.validate(JSON.stringify([{ id: validId, ids: ['a', 'b'], unresolved: ['b'] }]));
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0].unresolved, ['b']);
  assert.throws(() => ctx.validate('not-json'), /无法核验/);
  assert.throws(() => ctx.validate(JSON.stringify([{ id: 'bad', ids: ['a'], unresolved: ['a'] }])), /无法核验/);
  assert.throws(() => ctx.validate(JSON.stringify([{ id: validId, ids: ['a'], unresolved: ['ghost'] }])), /无法核验/);
});
