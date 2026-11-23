import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createJiti} from 'jiti';
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const {readScopedCodexUsage}=await createJiti(import.meta.url).import('./usage-ledger-scoped.ts');
test('production scoped Codex reader rejects without any bridge lookup',async()=>{
 await assert.rejects(readScopedCodexUsage('cc_00000000-0000-0000-0000-000000000000',true),e=>e.status===410);
});
test('authorized bridge usage route cannot dispatch collector',()=>{
 const source=read('../connectors/codex-bridge/bridge/api/httpd.py');
 const route=source.slice(source.indexOf("if path == '/api/usage/ledger':"),source.indexOf('receipt = SUBMISSION_RECEIPT_ROUTE'));
 assert.match(route,/CODEX_USAGE_DISABLED/);assert.doesNotMatch(route,/usage_snapshot/);
 assert.doesNotMatch(source,/import usage_snapshot/);
});
test('UI has only Pi stats selection and hides Codex session summary',()=>{
 const panel=read('../enhancements/pi-usage-panel.js');
 assert.match(panel,/VALID_ENGINES = new Set\(\["pi"\]\)/);assert.doesNotMatch(panel,/<option value="codex"/);
 assert.match(read('../components/AppShell.tsx'),/!showChat \|\| activeExecutionEngine === "codex"/);
});
