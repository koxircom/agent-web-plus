import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';

const source=readFileSync(new URL('./SessionSidebar.tsx',import.meta.url),'utf8');
const start=source.indexOf('  // Auto-select cwd and restore session from URL on first load');
const end=source.indexOf('  // Prefer an exact UI selection',start);
assert(start>=0&&end>start,'restore effects are present');
const code=transformSync(`globalThis.renderRestore=()=>{${source.slice(start,end)}\n}`,{loader:'ts',target:'es2022'}).code;
const id='codex:cc_11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222';
const target={id,cwd:'/workspace/demo',name:'测试会话',firstMessage:'',created:'2026-01-01T00:00:00Z',modified:'2026-01-01T00:00:00Z',path:id,messageCount:0};
const other={...target,id:'codex:33333333-3333-4333-8333-333333333333'};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function harness(fetchImpl){
 const events=[];const context={URLSearchParams,AbortController,AbortSignal,Error,Promise,window:{location:{search:'?session='+encodeURIComponent(id)}},restoredRef:{current:false},selectedCatalogCandidateRef:{current:null},initialSessionId:id,executionEngine:'codex',isCodexEngine:true,isAcpEngine:false,registeredCodexProjects:[],hiddenProjects:[],hiddenScope:{engine:'codex',connectionId:null},recentProjects:[],useCallback:fn=>fn,onSessionDeleted:()=>{},skipInitialProjectSelection:false,selectedSessionId:null,selectedCwd:null,allSessions:[other],fetch:fetchImpl,getRecentProjects:()=>[],useEffect:fn=>fn(),setSelectedCwd:v=>events.push(['cwd',v]),onSelectSession:(v,r)=>events.push(['select',v.id,r]),setAllSessions:fn=>events.push(['catalog',fn(context.allSessions).map(x=>x.id)]),setInitialRestoreError:v=>events.push(['error',v]),onInitialRestoreDone:()=>events.push(['done'])};vm.createContext(context);vm.runInContext(code,context);return {context,events};
}
test('explicit Codex link resolves without waiting for a missing catalogue row',async()=>{
 let requested='';const {context,events}=harness(async url=>{requested=url;return {ok:true,json:async()=>({exists:true,info:target})}});context.renderRestore();await flush();assert.match(requested,/\?lookup=1&restore=1$/);assert.equal(context.restoredRef.current,true);assert(events.some(x=>x[0]==='select'&&x[1]===id&&x[2]===true));
});
test('late catalogue row wins without a stale metadata response selecting twice',async()=>{
 let resolve;const {context,events}=harness(()=>new Promise(r=>resolve=r));context.renderRestore();assert.equal(context.restoredRef.current,false);assert.equal(events.some(x=>x[0]==='done'),false);context.allSessions=[other,target];context.renderRestore();resolve({ok:true,json:async()=>({info:target})});await flush();assert.equal(events.filter(x=>x[0]==='select').length,1);assert.equal(events.find(x=>x[0]==='select')[1],id);
});
test('manual navigation prevents a late restore from replacing the user choice',async()=>{
 let resolve;const {context,events}=harness(()=>new Promise(r=>resolve=r));context.renderRestore();context.restoredRef.current=true;context.window.location.search='?session='+encodeURIComponent(other.id);resolve({ok:true,json:async()=>({info:target})});await flush();assert.equal(events.some(x=>x[0]==='select'),false);
});
test('missing target and network errors preserve URL ownership with Chinese feedback',async()=>{
 for(const fetchImpl of [async()=>({ok:false,status:404}),async()=>{throw new TypeError('private upstream detail')}]){const {context,events}=harness(fetchImpl);context.renderRestore();await flush();assert.equal(context.restoredRef.current,false);assert.equal(events.some(x=>x[0]==='done'),false);assert.equal(events.some(x=>x[0]==='select'),false);const error=events.find(x=>x[0]==='error')[1];assert.match(error,/会话/);assert.doesNotMatch(error,/private/);}
});
