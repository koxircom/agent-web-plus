import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from 'jiti';
import {readFileSync} from 'node:fs';
const {syntheticMaintenanceEnabled}=await createJiti(import.meta.url).import('./synthetic-maintenance.ts');
test('synthetic maintenance requires exact explicit opt-in, never port alone',()=>{
 for(const value of [undefined,'','0','true','yes','1 ']) assert.equal(syntheticMaintenanceEnabled({PORT:'30140',PI_WEB_SYNTHETIC_MAINTENANCE:value}),false);
 assert.equal(syntheticMaintenanceEnabled({PI_WEB_SYNTHETIC_MAINTENANCE:'1'}),true);
});
test('all three frozen synthetic service chains require common default-off switch',()=>{
 for(const name of ['codex-synthetic-delete-safety.ts','codex-restore-server.ts','codex-reconcile-server.ts'])assert.match(readFileSync(new URL(name,import.meta.url),'utf8'),/!syntheticMaintenanceEnabled\(\)/);
});

import vm from 'node:vm';
import ts from 'typescript';
test('actual Restore and Reconcile admission refuses before connection or bridge lookup by default',async()=>{
 for(const name of ['codex-restore-server.ts','codex-reconcile-server.ts']){
  const source=readFileSync(new URL(name,import.meta.url),'utf8');
  const start=source.indexOf('async function sourceFor('),end=source.indexOf('export async',start);
  assert(start>=0&&end>start);let calls=0;
  const context={process:{env:{PORT:'30140'}},syntheticMaintenanceEnabled:()=>false,
   restoreProfile:()=>({}),reconcileProfile:()=>({}),CodexBridgeError:class extends Error{constructor(m,status){super(m);this.status=status}},
   codexBridgeConnectionIdentity:()=>{calls++;throw Error('must not query connection')},codexBridgeJson:()=>{calls++;throw Error('must not dispatch')}};
  vm.createContext(context);vm.runInContext(ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
  await assert.rejects(context.sourceFor('frozen-fixture'),e=>e.status===403);assert.equal(calls,0);
 }
});
