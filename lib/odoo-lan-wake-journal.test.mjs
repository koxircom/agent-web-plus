import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createOdooWakeJournal} from './odoo-lan-wake-journal.ts';

const intent = {resource:'qa_outbox',sessionId:'original-session',sessionName:'原会话',instanceId:'local',instanceLabel:'本地',ownerPid:123,
  handoffId:'h-1',token:'private-grant',generation:3,resumeTask:'继续原授权任务',createdAt:new Date().toISOString()};
const fresh = () => {
  const directory=fs.mkdtempSync('/workspace/work/tmp/odoo-wake-journal-test-');
  return {directory,journal:createOdooWakeJournal(directory)};
};

test('intent survives a new journal instance with exact credentials and private mode',()=>{
 const {directory,journal}=fresh();journal.put(intent);journal.put(intent);
 const files=fs.readdirSync(directory).filter(name=>name.endsWith('.json'));assert.equal(files.length,1);
 assert.equal(fs.statSync(path.join(directory,files[0])).mode&0o777,0o600);
 const recovered=createOdooWakeJournal(directory);assert.deepEqual(recovered.list('local','original-session'),[intent]);
 assert.deepEqual(recovered.list('remote'),[]);recovered.remove(intent);assert.deepEqual(recovered.list('local'),[]);
});

test('conflicting token or resume instruction cannot overwrite an existing intent',()=>{
 const {journal}=fresh();journal.put(intent);
 assert.throws(()=>journal.put({...intent,token:'different-token'}),/冲突/);
 assert.throws(()=>journal.put({...intent,resumeTask:'不同任务'}),/冲突/);
 assert.throws(()=>journal.remove({...intent,token:'different-token'}),/变化/);
 assert.deepEqual(journal.list('local'),[intent]);
});

test('corrupt or oversized journal is not silently interpreted as no pending delivery',()=>{
 const {directory,journal}=fresh();fs.writeFileSync(path.join(directory,'unexpected.json'),'{bad-json');
 assert.throws(()=>journal.list('local'));
 fs.writeFileSync(path.join(directory,'unexpected.json'),'x'.repeat(17000));assert.throws(()=>journal.list('local'),/结构异常/);
});

test('invalid identity never enters the delivery journal',()=>{
 const {journal}=fresh();assert.throws(()=>journal.put({...intent,resource:'../../outside'}),/无效/);
 assert.throws(()=>journal.put({...intent,generation:0}),/无效/);
 assert.throws(()=>journal.put({...intent,resumeTask:''}),/无效/);
 assert.deepEqual(journal.list('local'),[]);
});
