import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const source=fs.readFileSync(new URL('../enhancements/modules/03-session-cache-and-sync-engine.js',import.meta.url),'utf8');
const tree=ts.createSourceFile('search.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
const names=new Set(['getSearchCacheKey','getFromSearchCache','setToSearchCache','isSearchDataIncomplete','getSearchCoverage','addSearchCoverageReason','invalidateSearchCache','findNarrowableParentCache','handleEnhancedSessionSearch']);
const nodes=[];function visit(n){if(ts.isFunctionDeclaration(n)&&names.has(n.name?.text))nodes.push(n.getText(tree));ts.forEachChild(n,visit)}visit(tree);
assert.equal(nodes.length,names.size);
function harness(payload){
 const calls=[];const row={id:'a',name:'alpha bravo',firstMessage:'',modified:'2026-01-01'};
 const deps={window:{location:{href:'http://fixture/'}},originalWindowFetch:async(input)=>{calls.push(input);return new Response(JSON.stringify(payload))},baseFetch:null,activeSessionFilterTagId:'all',knownSessionsMap:new Map([['a',row]]),createCachedResponse:data=>new Response(JSON.stringify(data)),scheduleSearchResultsHighlight(){},prewarmSessionSearchIndex(){},isPluginEnabled:()=>false,readSessionTagMappings:()=>({}),URL,Headers,Response,AbortController,Map,Set,Date};
 const body=`const SESSION_SEARCH_CACHE=new Map();const SEARCH_CACHE_MAX_SIZE=120,SEARCH_CACHE_TTL=300000;let sessionSearchCacheGeneration=0,activeSearchAbortController=null;${nodes.join('\n')} return {search:handleEnhancedSessionSearch};`;
 const api=new Function('deps',`with(deps){${body}}`)(deps);
 return {calls,search:async q=>(await api.search('/api/sessions/search?q='+encodeURIComponent(q),{},'http://fixture/api/sessions/search?q='+encodeURIComponent(q))).json()};
}
test('partial reason and scan progress survive enhancement and cache',async()=>{
 const h=harness({results:[],truncated:true,coverage:{reasons:['total_bytes_limit'],candidateSessions:306,scannedSessions:239}});
 for(let i=0;i<2;i++){const r=await h.search('alpha');assert.equal(r.truncated,true);assert.equal(r.coverage.scannedSessions,239);assert.ok(r.coverage.reasons.includes('total_bytes_limit'))}assert.equal(h.calls.length,1);
});
test('multiword and prefix snippet filtering are explicitly incomplete',async()=>{
 const payload={results:[{session:{id:'a'},before:'alpha ',match:'bravo',after:''}],truncated:false};
 let h=harness(payload);let r=await h.search('alpha bravo');assert.equal(r.truncated,true);assert.ok(r.coverage.reasons.includes('history_or_source_incomplete'));
 h=harness(payload);await h.search('alpha');r=await h.search('alpha bravo');assert.equal(r.truncated,true);assert.ok(r.coverage.reasons.includes('history_or_source_incomplete'));
});
