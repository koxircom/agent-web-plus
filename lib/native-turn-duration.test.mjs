import assert from 'node:assert/strict';
import test from 'node:test';
import { createJiti } from 'jiti';
const { buildNativeTurnDurations } = await createJiti(import.meta.url, { tsconfigPaths: true }).import('./native-turn-duration.ts');
const user=(time,content='synthetic request')=>({role:'user',timestamp:time,content});
const assistant=(time,end,content=[{type:'text',text:'ok'}],stopReason='stop')=>({role:'assistant',timestamp:time,...(end==null?{}:{completedAt:end}),content,stopReason,model:'fixture',provider:'fixture'});
const result=(id,time)=>({role:'toolResult',toolCallId:id,timestamp:time,toolName:'bash',content:[{type:'text',text:'ok'}],isError:false});
const run=(messages,ids,options={})=>buildNativeTurnDurations(messages,ids,{engine:'pi',...options});

test('uses the user start and persisted assistant completion on the matching entry',()=>{
 const map=run([user(1000),assistant(2000,8000)],['u','a']);const metric=map.get('a');
 assert.equal(map.size,1);assert.equal(metric.totalSec,7);assert.equal(metric.queueSec,1);assert.equal(metric.uTime,1000);assert.equal(metric.aTime,8000);assert.equal(metric.approximate,false);assert.equal(metric.toolSec,0);assert.equal(metric.thinkingSec,null);
});

test('counts tool calls and computes only intervals with persisted start and end',()=>{
 const call={type:'toolCall',toolCallId:'call',toolName:'bash',input:{}};
 const messages=[user(1000),assistant(2000,3000,[call],'toolUse'),result('call',6000),assistant(7000,9000)];
 const m=run(messages,['u','call-entry','result-entry','final']).get('final');
 assert.deepEqual(m.toolCounts,{bash:1});assert.equal(m.toolSec,3);assert.equal(m.totalSec,8);
 const missing=run([user(1000),assistant(2000,null,[call],'toolUse'),result('call',6000),assistant(7000,9000)],['u','call-entry','result-entry','final']).get('final');
 assert.equal(missing.toolSec,null);
});

test('preserves steering and pause grouping while marking inferred boundaries approximate',()=>{
 const call={type:'toolCall',toolCallId:'c',toolName:'bash',input:{}};
 const messages=[user(1000),assistant(2000,3000,[call],'toolUse'),user(4000,'guide'),assistant(5000,6000,[{type:'text',text:'part'}],'aborted'),user(9000,'继续'),assistant(10000,14000)];
 const m=run(messages,['u1','tool','u2','abort','u3','final']).get('final');
 assert.equal(m.totalSec,13);assert.equal(m.steerCount,1);assert.equal(m.interruptCount,1);assert.equal(m.pausedSec,3);assert.equal(m.activeSec,10);assert.equal(m.approximate,true);
});

test('does not treat an active or unidentified history item as a completed turn',()=>{
 const messages=[user(1000),assistant(2000,4000),user(5000),assistant(6000,7000)];
 const map=run(messages,['u1','a1','u2','a2'],{isRunning:true});assert.equal(map.has('a1'),true);assert.equal(map.has('a2'),false);
 assert.equal(run([user(1000),assistant(2000,4000)],['u',null]).size,0);
 assert.equal(run([assistant(2000,4000)],['a'],{hasEarlier:true}).size,0);
});

test('marks truncated or timestamp-fallback history approximate and avoids invented Codex completion',()=>{
 const messages=[user(1000),assistant(2000,4000)];assert.equal(run(messages,['u','a'],{hasEarlier:true}).get('a').approximate,true);
 assert.equal(run([user(1000),assistant(2000,null)],['u','a']).get('a').approximate,true);
 assert.equal(run([user(1000),assistant(2000,null)],['u','a'],{engine:'codex'}).size,0);
});

test('overlapping tool intervals are counted once in elapsed time',()=>{
 const calls=[{type:'toolCall',toolCallId:'c1',toolName:'bash',input:{}},{type:'toolCall',toolCallId:'c2',toolName:'read',input:{}}];
 const m=run([user(1000),assistant(2000,3000,calls,'toolUse'),result('c1',7000),result('c2',9000),assistant(10000,12000)],['u','tool','r1','r2','a']).get('a');
 assert.equal(m.toolSec,6);assert.deepEqual(m.toolCounts,{bash:1,read:1});
});

test('does not attach a terminal message to a different entry when its identity is missing',()=>{
 const call={type:'toolCall',toolCallId:'c',toolName:'read',input:{}};
 const messages=[user(1000),assistant(2000,3000),assistant(4000,5000,[call],'toolUse'),user(6000),assistant(7000,8000)];
 const map=run(messages,['u1',null,'different','u2','a2']);assert.equal(map.has('different'),false);assert.equal(map.has('a2'),true);
});

test('does not claim exact queue or tool timing when timestamps are inconsistent',()=>{
 const missingStart=run([user(1000),assistant(undefined,4000)],['u','a']).get('a');
 assert.equal(missingStart.approximate,true);
 const call={type:'toolCall',toolCallId:'c',toolName:'bash',input:{}};
 const outside=run([user(1000),assistant(2000,3000,[call],'toolUse'),result('c',11000),assistant(4000,6000)],['u','call','result','final']).get('final');
 assert.equal(outside.toolSec,null);
 assert.equal(run([user(1000),assistant(2000,4000)],['a','a']).size,0);
});
