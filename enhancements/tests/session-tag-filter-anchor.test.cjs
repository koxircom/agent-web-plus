'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../modules/03-session-cache-and-sync-engine.js'), 'utf8');
test('tag filter no longer depends on the removed repo-root placeholder', () => {
  const start = source.indexOf('  function syncSessionSearchTagFilterBar()');
  const end = source.indexOf('\n  function ', start + 3);
  assert.ok(start >= 0 && end > start);
  const body = source.slice(start, end);
  assert.doesNotMatch(body, /openRepoBtn|打开仓库根目录|Open repo root/);
  assert.match(body, /anchor = input/);
  assert.match(body, /anchor = projectBtn\.parentElement/);
  assert.match(body, /anchor = sidebar\.firstElementChild\?\.firstElementChild \|\| sidebar\.firstElementChild/);
  assert.match(body, /anchor\.after\(filterBar\)/);
});
