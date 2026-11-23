import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { configuredWorkgroupHandoffStoreOptions, createWorkgroupHandoffStore, getWorkgroupHandoffStorePath } from './workgroup-handoff-store.ts';
const base=process.env.AWP_TEST_PRIVATE_ROOT || os.homedir();
test('configured handoff root preserves isolated state and refuses to hide an older ledger',t=>{
 const fsType=fs.statfsSync(base).type;if(fsType!==0xef53&&fsType!==0x9123683e){t.skip('requires a private ext4 or btrfs test root');return}
 const root=fs.mkdtempSync(path.join(base,'config-'));fs.chmodSync(root,0o700);const prior=process.env.PI_WEB_WORKGROUP_STATE_DIR;
 t.after(()=>{if(prior===undefined)delete process.env.PI_WEB_WORKGROUP_STATE_DIR;else process.env.PI_WEB_WORKGROUP_STATE_DIR=prior;fs.rmSync(root,{recursive:true,force:true})});
 const agentDir=path.join(root,'agent'),privateRoot=path.join(root,'private');fs.mkdirSync(agentDir,{mode:0o700});fs.mkdirSync(path.join(agentDir,'state'),{mode:0o700});fs.mkdirSync(privateRoot,{mode:0o700});
 delete process.env.PI_WEB_WORKGROUP_STATE_DIR;assert.deepEqual(configuredWorkgroupHandoffStoreOptions(agentDir),{agentDir});assert.throws(()=>configuredWorkgroupHandoffStoreOptions('relative'),e=>e.code==='PATH_REJECTED');
 for(const invalid of ['', 'relative', '/tmp', `${privateRoot}/../escape`, ` ${privateRoot}`]){process.env.PI_WEB_WORKGROUP_STATE_DIR=invalid;assert.throws(()=>configuredWorkgroupHandoffStoreOptions(agentDir),e=>e.code==='PATH_REJECTED')}
 process.env.PI_WEB_WORKGROUP_STATE_DIR=privateRoot;const options=configuredWorkgroupHandoffStoreOptions(agentDir),store=createWorkgroupHandoffStore(options);
 const input={operationId:'op-1',sourceSessionId:'source',sourceRequestId:'req-1',targetSessionId:'target',targetRequestId:'req-2',requestIdentity:'req-1',payload:{text:'隔离任务',images:[]}};
 const saved=store.createIntent(input);assert.equal(createWorkgroupHandoffStore(configuredWorkgroupHandoffStoreOptions(agentDir)).getHandoff('op-1').payloadHash,saved.payloadHash);
 const alias=path.join(root,'agent-alias');fs.symlinkSync(agentDir,alias);assert.throws(()=>createWorkgroupHandoffStore(configuredWorkgroupHandoffStoreOptions(alias)),e=>e.code==='PATH_REJECTED');
 const legacy=getWorkgroupHandoffStorePath(agentDir);fs.mkdirSync(legacy,{mode:0o700});assert.throws(()=>configuredWorkgroupHandoffStoreOptions(agentDir),e=>e.code==='LEGACY_STORE_REQUIRES_REVIEW');
 assert.equal(fs.existsSync(path.join(legacy,'index.json')),false,'legacy ledger must not be mutated');
});
