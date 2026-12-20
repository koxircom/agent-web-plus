import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const recSource = fs.readFileSync(new URL('../hooks/use-agent-session/usePendingSubmissionRecovery.ts', import.meta.url), 'utf8');
const psSource = fs.readFileSync(new URL('../lib/prompt-submissions.ts', import.meta.url), 'utf8');

test('markPromptSubmissionsRecalled persists optional recoveryReason', () => {
  assert.match(psSource, /export function markPromptSubmissionsRecalled\([^)]*recoveryReason\?:/);
  assert.match(psSource, /\.\.\.\(recoveryReason \? \{ recoveryReason \} : \{\}\)/);
});

test('runtime_exit automatic recovery keeps prompt in backup tray instead of bouncing into composer', () => {
  const guardIdx = recSource.indexOf('if (receipt.reason === "runtime_exit" && !manualCheck)');
  const restoreIdx = recSource.indexOf('await handleRestoreRecall({', guardIdx);
  const earlyReturn = recSource.slice(guardIdx, restoreIdx);

  assert.ok(guardIdx > 0, 'runtime_exit auto-bounce guard missing');
  assert.ok(restoreIdx > guardIdx, 'manual restore path must follow guard');
  assert.ok(earlyReturn.includes('return true;'), 'guard must return before calling handleRestoreRecall');
  assert.ok(earlyReturn.includes('未反弹到输入框'), 'notice must clarify no bounce into composer');
  assert.ok(recSource.includes('receipt.reason,'), 'must forward receipt.reason to markPromptSubmissionsRecalled');
});
