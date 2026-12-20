import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transformSync} from 'esbuild';
import {createJiti} from 'jiti';
const {reconcileOmittedCodexSession}=await createJiti(import.meta.url).import('../lib/codex-session-membership.ts');
const source=readFileSync(new URL('./SessionSidebar.tsx',import.meta.url),'utf8');
const start=source.indexOf('  const loadSessions = useCallback('),end=source.indexOf('  }, [executionEngine, connectionId, clearCatalogRetryTimer]);',start);
assert(start>=0&&end>start);
const code=transformSync(source.slice(start,end)+'  }, [executionEngine, connectionId, clearCatalogRetryTimer]);\nglobalThis.load=loadSessions;', {loader:'ts',target:'es2022'}).code;
const id='codex:11111111-1111-4111-8111-111111111111',other={id:'codex:22222222-2222-4222-8222-222222222222'},candidate={id,cwd:'/demo'};
function fixture(membership) {
 let resolveStarted;const started=new Promise(r=>resolveStarted=r),updates=[];
 const ctx={URLSearchParams,AbortSignal,Set,Error,window:{location:{search:'?session='+encodeURIComponent(id)}},executionEngine:'codex',connectionId:'a',sessionLoadIdRef:{current:0},sessionListLoadingRef:{current:false},sessionListVersionRef:{current:null},selectedCatalogCandidateRef:{current:candidate},selectedGenerationRef:{current:1},selectedIdentityRef:{current:id},selectedSourceRef:{current:{executionEngine:'codex',connectionId:'a'}},sidebarBridgeStateRef:{current:{}},runningPollAuthoritativeRef:{current:false},currentSuppressedCompletionSessionIdsRef:{current:new Set()},useCallback:fn=>fn,clearCatalogRetryTimer:()=>{},catalogRetryNeededRef:{current:false},catalogConsecutiveFailuresRef:{current:0},sessionListUrl:()=>'/api/sessions',setLoading:()=>{},setWaitingSessions:()=>{},setRunningSessionIds:()=>{},setUnreadSessionIds:fn=>updates.push(['unread',Array.from(fn(new Set([id])))]),setAllSessions:rows=>updates.push(['rows',Array.from(rows,r=>r.id)]),setError:value=>updates.push(['error',value]),reconcileOmittedCodexSession,fetch:async url=>{if(url==='/api/sessions')return {ok:true,json:async()=>({sessions:[other],sessionListVersion:1})};resolveStarted();return membership(url)}};
 vm.createContext(ctx);vm.runInContext(code,ctx);return {ctx,updates,started};
}
test('only a confirmed active omitted selection is retained without clearing unread',async()=>{
 const f=fixture(async()=>({ok:true,json:async()=>({sessionId:id,membership:'active'})}));await f.ctx.load();assert.deepEqual(f.updates.find(x=>x[0]==='rows')[1],[id,other.id]);assert.deepEqual(f.updates.find(x=>x[0]==='unread')[1],[id]);
});
test('archived, deleted and unknown results do not claim active membership',async()=>{
 for(const state of ['archived','missing','unknown']){const f=fixture(async()=>({ok:true,json:async()=>({sessionId:id,membership:state})}));await f.ctx.load();assert.deepEqual(f.updates.find(x=>x[0]==='rows')[1],[other.id]);if(state==='unknown')assert.match(f.updates.find(x=>x[0]==='error')[1],/无法核对/);assert.equal(f.ctx.selectedCatalogCandidateRef.current,candidate)}
});
test('external unarchive restores the still-selected active session while the catalogue omits it',async()=>{
 let status='archived';const f=fixture(async()=>({ok:true,json:async()=>({sessionId:id,membership:status})}));
 await f.ctx.load();assert.deepEqual(f.updates.filter(x=>x[0]==='rows').at(-1)[1],[other.id]);
 status='active';await f.ctx.load();assert.deepEqual(f.updates.filter(x=>x[0]==='rows').at(-1)[1],[id,other.id]);
});
test('a delayed membership reply cannot restore the previous user selection',async()=>{
 let finish;const response=new Promise(r=>finish=r);const f=fixture(()=>response);const pending=f.ctx.load();await f.started;f.ctx.selectedCatalogCandidateRef.current=other;f.ctx.selectedGenerationRef.current++;f.ctx.selectedIdentityRef.current=other.id;finish({ok:true,json:async()=>({sessionId:id,membership:'active'})});await pending;assert.deepEqual(f.updates.find(x=>x[0]==='rows')[1],[other.id]);
});
test('a newer catalogue refresh prevents an older membership reply from replacing it',async()=>{
 let finish;const response=new Promise(r=>finish=r);const f=fixture(()=>response);const pending=f.ctx.load();await f.started;f.ctx.sessionLoadIdRef.current++;finish({ok:true,json:async()=>({sessionId:id,membership:'active'})});await pending;assert.equal(f.updates.some(x=>x[0]==='rows'),false);
});

test('a changed source prevents a delayed membership reply from committing an old catalogue',async()=>{
 let finish;const response=new Promise(r=>finish=r);const f=fixture(()=>response);const pending=f.ctx.load();await f.started;f.ctx.selectedSourceRef.current={executionEngine:'codex',connectionId:'b'};finish({ok:true,json:async()=>({sessionId:id,membership:'active'})});await pending;assert.equal(f.updates.some(x=>x[0]==='rows'),false);
});
