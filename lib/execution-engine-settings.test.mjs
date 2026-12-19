import assert from 'node:assert/strict';
import test,{after} from 'node:test';
import {chmod,mkdtemp,readFile,stat,rm,symlink,writeFile} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {createJiti} from 'jiti';
const require=createRequire(import.meta.url);
const windowsConfigStore=require('./windows-private-config-store.cjs');
const testTempDir=process.platform==='win32'?homedir():tmpdir();
async function writeConfigFixture(agentDir,fileName,contents){
 if(process.platform==='win32') return windowsConfigStore.withPrivateConfigLock(agentDir,()=>windowsConfigStore.writePrivateConfigFile(agentDir,fileName,contents));
 return writeFile(join(agentDir,fileName),contents,{mode:0o600});
}
const dir=await mkdtemp(join(testTempDir,'pi-codex-settings-'));
process.env.PI_CODING_AGENT_DIR=dir;
after(()=>rm(dir,{recursive:true,force:true}));
const jiti=createJiti(import.meta.url,{alias:{'server-only':'next/dist/compiled/server-only/empty.js'}});
const api=await jiti.import('./execution-engine-settings.ts');
test('opt-in settings remain private, masked and do not connect to any backend',async()=>{
 const savedFetch=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw Error('must not connect')};
 try {
  const initial=await api.readExecutionEngineSettings();assert.equal(initial.defaultEngine,'pi');assert.equal(initial.codex.enabled,false);
  const saved=await api.saveExecutionEngineSettings({defaultEngine:'codex',codex:{enabled:true,url:'http://127.0.0.1:19097/',username:'operator',password:'private-password'}});
  assert.equal(saved.codex.hasPassword,true);assert(!JSON.stringify(saved).includes('private-password'));
  if(process.platform!=='win32') assert.equal((await stat(join(dir,'execution-engines.json'))).mode&0o777,0o600);
  await api.saveExecutionEngineSettings({codex:{password:''}});assert.equal((await api.readExecutionEngineSettings()).codex.password,'private-password');
  await assert.rejects(()=>api.saveExecutionEngineSettings({codex:{url:'http://user:password@localhost/'}}));
  await assert.rejects(()=>api.saveExecutionEngineSettings({codex:{clearPassword:'yes'}}));
  assert.equal(calls,0);
  assert.equal(api.isCodexSessionId('codex:'+'-'.repeat(36)),true);
  assert.equal(api.isCodexSessionId('codex:cc_123e4567-e89b-12d3-a456-426614174000:123e4567-e89b-12d3-a456-426614174001'),true);
  assert.equal(JSON.parse(await readFile(join(dir,'execution-engines.json'))).defaultEngine,'codex');
 } finally {globalThis.fetch=savedFetch;await rm(dir,{recursive:true,force:true})}
});

test('旧设置写入与显式迁移串行，迁移后旧 PUT 不能静默分叉',async()=>{
 const agentDir=await mkdtemp(join(testTempDir,'pi-codex-migration-'));
 const options={agentDir};
 try {
  await api.saveExecutionEngineSettings({
   defaultEngine:'codex',
   codex:{enabled:true,url:'http://legacy.example/',username:'legacy-user',password:'synthetic-legacy-secret'}
  },options);
  const oldPath=join(agentDir,'execution-engines.json');
  const oldBytes=await readFile(oldPath);
  await assert.rejects(
   ()=>api.createCodexConnectionWithLegacyGuard({name:'new',url:'http://new.example'},0,options),
   error=>error.code==='LEGACY_MIGRATION_REQUIRED'
  );

  const migrated=await api.migrateLegacyCodexSettings(0,options);
  assert.equal(migrated.connections[0].id,'legacy');
  assert.equal(migrated.connections[0].url,'http://legacy.example');
  assert.equal(await readFile(oldPath,'utf8'),oldBytes.toString('utf8'));
  const publicSnapshot=await api.readCodexConnectionServiceSnapshot(options);
  const publicJson=JSON.stringify(publicSnapshot);
  assert.equal(publicSnapshot.migrationRequired,false);
  assert.equal(publicJson.includes('synthetic-legacy-secret'),false);
  assert.equal(Object.hasOwn(publicSnapshot.registry.connections[0],'password'),false);

  const stableBytes=await readFile(oldPath);
  await assert.rejects(
   ()=>api.saveExecutionEngineSettings({codex:{url:'http://silently-changed.example'}},options),
   error=>error.code==='LEGACY_SETTINGS_MIGRATED'
  );
  await assert.rejects(
   ()=>api.saveExecutionEngineSettings({codex:{clearPassword:true}},options),
   error=>error.code==='LEGACY_SETTINGS_MIGRATED'
  );
  assert.equal(await readFile(oldPath,'utf8'),stableBytes.toString('utf8'));

  await api.saveExecutionEngineSettings({defaultEngine:'pi',codex:{password:''}},options);
  assert.equal((await api.readExecutionEngineSettings(options)).codex.url,'http://legacy.example');
  const created=await api.createCodexConnectionWithLegacyGuard(
   {name:'第二连接',url:'http://new.example',password:'synthetic-new-secret'},
   migrated.revision,
   options,
  );
  assert.match(created.connections[1].id,/^cc_[0-9a-f-]{36}$/);
  await assert.rejects(
   ()=>api.migrateLegacyCodexSettings(0,options),
   error=>error.code==='REVISION_CONFLICT'
  );
 } finally {
  await rm(agentDir,{recursive:true,force:true});
 }
});

test('旧执行引擎配置拒绝符号链接和过宽权限，不自动修复权限',async(t)=>{
 if(process.platform==='win32') return t.skip('Windows ACL 与重解析点由 native helper 合成测试覆盖');
 const agentDir=await mkdtemp(join(testTempDir,'pi-codex-settings-safe-'));
 const path=join(agentDir,'execution-engines.json');
 const target=join(agentDir,'target.json');
 try {
  await writeFile(target,JSON.stringify({defaultEngine:'pi'}),{mode:0o600});
  await symlink(target,path);
  await assert.rejects(()=>api.readExecutionEngineSettings({agentDir}),error=>error.code==='CONFIG_SYMLINK');
  await rm(path);
  await writeFile(path,JSON.stringify({defaultEngine:'pi'}),{mode:0o600});
  await chmod(path,0o644);
  await assert.rejects(()=>api.readExecutionEngineSettings({agentDir}),error=>error.code==='CONFIG_PERMISSIONS_TOO_WIDE');
  assert.equal((await stat(path)).mode&0o777,0o644);
 } finally {
  await rm(agentDir,{recursive:true,force:true});
 }
});


test('旧配置更新与迁移竞争时共享锁阻止地址分叉',async()=>{
 const agentDir=await mkdtemp(join(testTempDir,'pi-codex-lock-race-'));
 const options={agentDir};
 try {
  await api.saveExecutionEngineSettings({
   codex:{enabled:true,url:'http://before.example',username:'race-user',password:'synthetic-race-secret'}
  },options);
  const outcomes=await Promise.allSettled([
   api.saveExecutionEngineSettings({codex:{url:'http://after.example'}},options),
   api.migrateLegacyCodexSettings(0,options),
  ]);
  const finalSettings=await api.readExecutionEngineSettings(options);
  const finalRegistry=await api.readCodexConnectionServiceSnapshot(options);
  const legacy=finalRegistry.registry.connections.find(item=>item.id==='legacy');
  assert.ok(legacy);
  assert.equal(legacy.url,finalSettings.codex.url);
  assert.ok(outcomes.some(result=>result.status==='fulfilled'));
  const rejected=outcomes.filter(result=>result.status==='rejected');
  assert.ok(rejected.every(result=>result.reason.code==='LEGACY_SETTINGS_MIGRATED'));
 } finally {
  await rm(agentDir,{recursive:true,force:true});
 }
});


test('单连接设置写入不能在多连接注册表旁重新创建另一份 Codex 配置',async()=>{
 const agentDir=await mkdtemp(join(testTempDir,'pi-codex-no-split-'));
 const options={agentDir};
 try {
  const first=await api.createCodexConnectionWithLegacyGuard(
   {name:'连接一',url:'http://one.example',password:'synthetic-one'},
   0,
   options,
  );
  await assert.rejects(
   ()=>api.saveExecutionEngineSettings({codex:{enabled:true,url:'http://other.example'}},options),
   error=>error.code==='MULTI_CONNECTION_SETTINGS_MANAGED'
  );
  await api.saveExecutionEngineSettings({defaultEngine:'pi'},options);
  const snapshot=await api.readCodexConnectionServiceSnapshot(options);
  assert.equal(snapshot.migrationRequired,false);
  const second=await api.createCodexConnectionWithLegacyGuard(
   {name:'连接二',url:'http://two.example'},
   first.revision,
   options,
  );
  assert.equal(second.connections.length,2);
 } finally {
  await rm(agentDir,{recursive:true,force:true});
 }
});


test('条件归档只在同锁快照确认 legacy 注册项与旧设置一致后返回服务端身份摘要',async()=>{
 const agentDir=await mkdtemp(join(testTempDir,'pi-codex-legacy-source-'));
 const options={agentDir};
 try {
  await api.saveExecutionEngineSettings({
   codex:{enabled:true,url:'http://legacy-source.example',username:'source-user',password:'synthetic-source-secret'}
  },options);
  const registry=await api.migrateLegacyCodexSettings(0,options);
  const captured=await api.readValidatedLegacyCodexSource(registry.revision,options);
  assert.deepEqual(
   {connectionId:captured.connectionId,registryRevision:captured.registryRevision},
   {connectionId:'legacy',registryRevision:registry.revision}
  );
  assert.match(captured.identity,/^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(captured).includes('synthetic-source-secret'),false);
  await assert.rejects(
   ()=>api.readValidatedLegacyCodexSource(registry.revision-1,options),
   error=>error.code==='REGISTRY_REVISION_CONFLICT'
  );

  const settingsPath=join(agentDir,'execution-engines.json');
  const altered=JSON.parse(await readFile(settingsPath,'utf8'));
  altered.codex.url='http://different-source.example';
  await writeConfigFixture(agentDir,'execution-engines.json',JSON.stringify(altered));
  await assert.rejects(
   ()=>api.readValidatedLegacyCodexSource(registry.revision,options),
   error=>error.code==='LEGACY_SOURCE_MISMATCH'
  );
 } finally {
  await rm(agentDir,{recursive:true,force:true});
 }
});

test('迁移后的 legacy 连接被停用或编辑时，仅切换 defaultEngine（含 acp）不会被 LEGACY_SETTINGS_MIGRATED 误拦',async()=>{
 const agentDir=await mkdtemp(join(testTempDir,'pi-codex-switch-after-legacy-edit-'));
 const options={agentDir};
 try {
  await api.saveExecutionEngineSettings({
   defaultEngine:'pi',
   codex:{enabled:true,url:'http://legacy-edit.example/',username:'op',password:'synthetic-secret'}
  },options);
  await api.migrateLegacyCodexSettings(0,options);
  const registryPath=join(agentDir,'codex-connections.json');
  const registryData=JSON.parse(await readFile(registryPath,'utf8'));
  registryData.connections[0].enabled=false;
  registryData.selectedConnectionId=null;
  await writeConfigFixture(agentDir,'codex-connections.json',JSON.stringify(registryData));

  const switchedToAcp=await api.saveExecutionEngineSettings({defaultEngine:'acp'},options);
  assert.equal(switchedToAcp.defaultEngine,'acp');
  const switchedToPi=await api.saveExecutionEngineSettings({defaultEngine:'pi'},options);
  assert.equal(switchedToPi.defaultEngine,'pi');

  await assert.rejects(
   ()=>api.saveExecutionEngineSettings({codex:{url:'http://other.example'}},options),
   error=>error.code==='LEGACY_SETTINGS_MIGRATED'
  );
 } finally {
  await rm(agentDir,{recursive:true,force:true});
 }
});
