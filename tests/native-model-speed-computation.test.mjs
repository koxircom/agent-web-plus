import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from 'jiti';
const j=createJiti(import.meta.url,{jsx:{runtime:'automatic'},tsconfigPaths:true});
const {completedModelSpeed}=await j.import('../lib/native-model-speed.ts');
const base={role:'assistant',timestamp:1_700_000_000_000,completedAt:1_700_000_010_000,usage:{output:120}};
test('computes the completed step from provider output and its own persisted timestamps',()=>{
 assert.deepEqual(completedModelSpeed(base),{tps:12,output:120});
 assert.deepEqual(completedModelSpeed({...base,completedAt:'2023-11-14T22:13:30.000Z'}),{tps:12,output:120});
});
test('rejects partial, malformed and unreasonably short measurements',()=>{
 for(const patch of [{completedAt:undefined},{completedAt:base.timestamp+99},{completedAt:base.timestamp-1},{timestamp:0},{usage:{output:0}},{usage:{output:Infinity}},{usage:{output:-1}},{usage:{output:'not-a-number'}}])assert.equal(completedModelSpeed({...base,...patch}),null);
});
test('an assistant split retains the original source usage for speed even when a displayed segment omits it',async()=>{
 const {splitAssistantDisplayRuns}=await j.import('../lib/enhancement-chat-bridge.ts');const source={...base,provider:'pi',model:'test',content:[{type:'text',text:'before'},{type:'thinking',thinking:'step'},{type:'text',text:'after'}]};const parts=splitAssistantDisplayRuns(source);assert.ok(parts.length>=2);assert.equal(parts[0].message.usage,undefined);assert.deepEqual(completedModelSpeed(source),{tps:12,output:120});assert.equal(completedModelSpeed(parts[0].message),null);
});
