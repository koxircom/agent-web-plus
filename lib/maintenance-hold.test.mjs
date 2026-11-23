import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createJiti} from 'jiti';
const jiti=createJiti(import.meta.url,{tsconfigPaths:true});
const {maintenanceHold,assertMaintenanceAllowsOdoo,localMemoryActivitySummary}=await jiti.import('./maintenance-hold.ts');
test('hold parser is fail-closed for unexpected nonempty values',()=>{
 for(const x of ['1','true','typo']) assert.equal(maintenanceHold({PI_WEB_MAINTENANCE_HOLD:x}),true);
 for(const x of [undefined,'','0']) assert.equal(maintenanceHold({PI_WEB_MAINTENANCE_HOLD:x}),false);
 assert.throws(()=>assertMaintenanceAllowsOdoo({PI_WEB_MAINTENANCE_HOLD:'1'}),/no request sent/);
});
test('empty local memory never certifies restart safety',()=>{
 const x=localMemoryActivitySummary([]);assert.equal(x.safeToRestart,false);assert.equal(x.durableQueues,'not-inspected');assert.equal(x.externalAuthority,'not-queried');
});
test('metadata summary contains no IDs or task text',()=>{
 const x=localMemoryActivitySummary([{running:true,alive:true,pending:2}]);assert.equal(x.running,1);assert.equal(x.pending,2);assert.equal(x.checkpointAvailable,false);assert.equal('sessions' in x,false);
});
test('all real client commands refuse before ensureChild or config lookup',async()=>{
 const old=process.env.PI_WEB_MAINTENANCE_HOLD;process.env.PI_WEB_MAINTENANCE_HOLD='1';
 try {const {getOdooLanClient}=await jiti.import('./odoo-lan-client.ts');const c=getOdooLanClient({configFile:'/nonexistent/maintenance-synthetic.json'});
 for(const action of ['status','acquire','release','cancel','ack'])await assert.rejects(c.request({action}),/maintenance hold/);
 assert.equal(c.getCachedSnapshot(),undefined);
 }finally{if(old===undefined)delete process.env.PI_WEB_MAINTENANCE_HOLD;else process.env.PI_WEB_MAINTENANCE_HOLD=old;}
});
test('lifecycle and direct dispatcher guards precede external work',()=>{
 const s=fs.readFileSync(new URL('./odoo-lan-runtime.ts',import.meta.url),'utf8');
 assert.match(s,/startOdooLanLifecycle[\s\S]*?if \(maintenanceHold\(\)\) return;[\s\S]*?resolveOdooLanClient/);
 assert.match(s,/const triggerScan = \(\): Promise<void> => \{\n    if \(maintenanceHold\(\)\) return Promise.resolve\(\);/);
 assert.match(s,/const start = \(\) => \{\n    assertMaintenanceAllowsOdoo\(\);/);
});

test('actual lifecycle and dispatcher never call authority or restore during hold',async()=>{
 const old=process.env.PI_WEB_MAINTENANCE_HOLD;process.env.PI_WEB_MAINTENANCE_HOLD='1';let calls=0;
 try {
  const m=await jiti.import('./odoo-lan-runtime.ts');
  const forbidden=()=>{calls++;throw new Error('unexpected authority/restore call')};
  const client=new Proxy({}, {get:()=>forbidden});
  await m.startOdooLanLifecycle();
  const d=m.createOdooLanDispatcher({client,startSession:forbidden,resolveSessionPath:forbidden,getRpcSession:forbidden});
  assert.throws(()=>d.start(),/maintenance hold/);
  await d.triggerScan(); await d.stop();assert.equal(calls,0);
 }finally{if(old===undefined)delete process.env.PI_WEB_MAINTENANCE_HOLD;else process.env.PI_WEB_MAINTENANCE_HOLD=old;}
});

test('maintenance quiesce waits boundedly without cancellation, transport close or new work',async()=>{
 const old=process.env.PI_WEB_MAINTENANCE_HOLD;delete process.env.PI_WEB_MAINTENANCE_HOLD;
 let resolveStatus;let commands=0,restores=0,closes=0;
 const pending=new Promise(resolve=>{resolveStatus=resolve});
 try {
  const m=await jiti.import('./odoo-lan-runtime.ts');
  const client={getCachedSnapshot:()=>undefined,status:()=>{commands++;return pending},close:()=>{closes++},instanceId:'synthetic-maintenance'};
  const d=m.createOdooLanDispatcher({client,startSession:()=>{restores++;throw Error('must not restore')}});
  const scan=d.triggerScan();assert.equal(commands,1);
  const receipt=await d.quiesceForMaintenance(5);
  assert.equal(receipt.scanSettled,false);assert.equal(receipt.safeToRestart,false);assert.equal(receipt.remoteState,'unknown');assert.equal(closes,0);
  resolveStatus({resources:[]});await scan;
  await d.triggerScan();const settled=await d.quiesceForMaintenance(5);
  assert.equal(settled.scanSettled,true);assert.equal(settled.safeToRestart,false);assert.equal(commands,1);assert.equal(restores,0);assert.equal(closes,0);
 }finally{if(old===undefined)delete process.env.PI_WEB_MAINTENANCE_HOLD;else process.env.PI_WEB_MAINTENANCE_HOLD=old;}
});
