import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createJiti} from 'jiti';
const j=createJiti(import.meta.url);const {createWorkgroupHandoffStore}=await j.import('./workgroup-handoff-store.ts');const {listWorkgroupHandoffReviews,readWorkgroupHandoffReview,readWorkgroupHandoffImage}=await j.import('./workgroup-handoff-review.ts');
test('review exposes only the owning session and never changes or replays the saved original',t=>{
 const agentDir=fs.mkdtempSync(path.join(process.env.AWP_TEST_PRIVATE_ROOT||'/workspace/work/tmp','wg-review-'));fs.mkdirSync(path.join(agentDir,'state'));t.after(()=>fs.rmSync(agentDir,{recursive:true,force:true}));
 assert.deepEqual(listWorkgroupHandoffReviews(agentDir,'source'),[]);const store=createWorkgroupHandoffStore({agentDir});
 let row=store.createIntent({operationId:'operation-123456789',sourceSessionId:'source-123456789',sourceRequestId:'request-123456789',targetSessionId:'target-123456789',targetRequestId:'target-request-12345',requestIdentity:'request-123456789',payload:{text:'保留的合成任务',images:[{mimeType:'image/png',data:'aGVsbG8='}]}});
 row=store.transitionState(row.operationId,{expectedState:'intent',expectedRevision:row.revision,newState:'parking'});row=store.markNeedsReview(row.operationId,{expectedState:'parking',expectedRevision:row.revision,reviewReason:'unknown'});
 assert.deepEqual(listWorkgroupHandoffReviews(agentDir,'other'),[]);const result=listWorkgroupHandoffReviews(agentDir,row.sourceSessionId);assert.equal(result.length,1);assert(!JSON.stringify(result).includes('保留的合成任务'));assert.equal(readWorkgroupHandoffReview(agentDir,'other',row.operationId),null);const details=readWorkgroupHandoffReview(agentDir,row.sourceSessionId,row.operationId);assert.equal(details.message,'保留的合成任务');assert.equal(details.imageCount,1);assert(!JSON.stringify(details).includes('aGVsbG8='));assert.equal(readWorkgroupHandoffImage(agentDir,'other',row.operationId,0),null);assert.equal(readWorkgroupHandoffImage(agentDir,row.sourceSessionId,row.operationId,1),null);assert.equal(readWorkgroupHandoffImage(agentDir,row.sourceSessionId,row.operationId,0).bytes.toString(),'hello');assert.deepEqual(store.getHandoff(row.operationId),row);assert.equal(store.readPayload(row.operationId).images[0].data,'aGVsbG8=');
});
