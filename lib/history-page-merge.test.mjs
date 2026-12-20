import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from 'jiti';
const {selectUnloadedHistoryPage}=await createJiti(import.meta.url).import('./history-page-merge.ts');
const page=(ids,oldest='prior',hasMore=true)=>({messages:ids.map(id=>({role:'user',id})),entryIds:ids,oldestEntryId:oldest,hasMore});
test('only unseen IDs are prepended, preserving aligned message order and server cursor',()=>{
 const original=page(['a','b','c'],'a',true);Object.freeze(original.entryIds);Object.freeze(original.messages);Object.freeze(original);
 const next=selectUnloadedHistoryPage(original,['b','tail'],'boundary');
 assert.deepEqual(next.entryIds,['a','c']);assert.deepEqual(next.messages.map(x=>x.id),['a','c']);assert.equal(next.oldestEntryId,'a');assert.equal(next.hasMore,true);assert.deepEqual(original.entryIds,['a','b','c']);
});
test('discarding a stale request cannot consume IDs in the next accepted page',()=>{
 const response=page(['a','b'],'a',false);const stale=selectUnloadedHistoryPage(response,['tail'],'boundary');assert.equal(stale.entryIds.length,2);
 const accepted=selectUnloadedHistoryPage(response,['tail'],'boundary');assert.deepEqual(accepted.entryIds,['a','b']);
});
test('entirely overlapping pages still advance using the authoritative cursor',()=>{
 const next=selectUnloadedHistoryPage(page(['older'],'older',true),['older','tail'],'boundary');assert.deepEqual(next.entryIds,[]);assert.equal(next.oldestEntryId,'older');assert.equal(next.hasMore,true);
 const end=selectUnloadedHistoryPage(page([],null,false),['tail'],'boundary');assert.deepEqual(end.entryIds,[]);assert.equal(end.hasMore,false);
});
test('malformed, duplicate and looping pages are rejected without altering loaded IDs',()=>{
 const loaded=['tail'];for(const data of [{messages:[{}],entryIds:[],oldestEntryId:null,hasMore:false},page(['a','a'],'a'),page(['boundary'],'a'),page([],'boundary',true)])assert.throws(()=>selectUnloadedHistoryPage(data,loaded,'boundary'));assert.deepEqual(loaded,['tail']);
});
