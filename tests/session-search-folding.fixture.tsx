import React from 'react';
import {createRoot} from 'react-dom/client';
import {I18nProvider} from '../hooks/useI18n';
import {SessionSearch, SessionSearchTagFilter} from '../components/SessionSearch';

const rows=[['c1','current','',6],['a1','archived','',5],['p1','other','/other',4],['c2','current','',3],['p2','other','/other',2],['a2','archived','',1]].map(([id,group,key,t])=>({session:{id,name:id,cwd:key||'/here',modified:new Date(Number(t)*1000).toISOString(),codexWorkspaceKey:key?'codex-other':'codex-here'},searchTimestamp:Number(t)*1000,searchGroup:group,searchProjectKey:key,searchProjectTitle:key,isArchived:group==='archived',blockIndex:0,before:'',match:'needle',after:''}));
rows[0].session.name='Needle <tag> & needle';
rows[0].before='before needle <tag> ';
(window as any).fixtureRows=rows;

(window as any).foldEnabled=true;
(window as any).archiveEnabled=true;
(window as any).archivedIds=new Set(['a1','a2']);
(window as any).__PI_ENH_IS_PLUGIN_ENABLED__=(id:string)=>id==='session-search-project-folding'?(window as any).foldEnabled:id==='session-pin-archive'?(window as any).archiveEnabled:true;
(window as any).__PI_ENH_GET_SEARCH_ARCHIVE_SNAPSHOT__=()=>({enabled:(window as any).archiveEnabled,ready:true,blocked:false,generation:1,ids:(window as any).archiveEnabled?[...(window as any).archivedIds]:[]});
(window as any).__PI_ENH_PROCESS_SEARCH_RESULTS__=()=>{throw new Error('legacy search classifier must not run')};
(window as any).searchTagState={
  enabled:true,
  activeTagId:'all',
  tags:[
    {id:'kept',name:'保留',color:'#38bdf8',bg:'rgba(56, 189, 248, 0.16)',border:'rgba(56, 189, 248, 0.35)'},
    {id:'other',name:'另一类',color:'#34d399',bg:'rgba(52, 211, 153, 0.16)',border:'rgba(52, 211, 153, 0.35)'},
    {id:'mixed',name:'项目与归档',color:'#fb923c',bg:'rgba(251, 146, 60, 0.16)',border:'rgba(251, 146, 60, 0.35)'},
    {id:'empty',name:'无匹配',color:'#f472b6',bg:'rgba(244, 114, 182, 0.16)',border:'rgba(244, 114, 182, 0.35)'},
    {id:'special<&"',name:'特殊 <标签> & "引用"',color:'#a78bfa',bg:'rgba(167, 139, 250, 0.16)',border:'rgba(167, 139, 250, 0.35)'},
  ],
  mappings:{c2:['kept'],p1:['other','mixed'],a1:['mixed'],c1:['special<&"'],p2:['special<&"'],a2:[]},
};
(window as any).__PI_ENH_GET_SEARCH_TAG_FILTER__=()=> (window as any).searchTagState;
(window as any).__PI_ENH_SET_SEARCH_TAG_FILTER__=(id:string)=>{
  const current=(window as any).searchTagState;
  current.activeTagId=id==='all'||id===current.activeTagId?'all':id;
  window.dispatchEvent(new Event('pi:session-tag-filter-change'));
};

(window as any).restoreCalls=[];
(window as any).restoreMode='pending';
(window as any).__PI_ENH_RESTORE_SEARCH_RESULT__=(id:string)=>{(window as any).restoreCalls.push(id);if((window as any).restoreMode==='pending')return new Promise(resolve=>(window as any).resolveRestore=resolve);(window as any).archivedIds.delete(id);window.dispatchEvent(new Event('pi-enh:archive-state-changed'));return Promise.resolve({ok:true})};
(window as any).lookupCount=0;
(window as any).searchRequests=[];
(window as any).pendingSearches=[];
(window as any).deferNextSearch=false;
window.fetch=async(input, init)=>{
  const url=String(input);
  if(url.includes('/api/sessions/search')){
    const request={url,signal:init?.signal};
    (window as any).searchRequests.push(request);
    if((window as any).deferNextSearch){
      (window as any).deferNextSearch=false;
      return new Promise(resolve=>(window as any).pendingSearches.push({resolve}));
    }
    return new Response(JSON.stringify({results:rows,truncated:false}),{headers:{'content-type':'application/json'}});
  }
  if(url.includes('lookup=1'))(window as any).lookupCount++;
  return new Response(JSON.stringify({exists:true}),{headers:{'content-type':'application/json'}});
};

const root=createRoot(document.getElementById('root')!);
(window as any).renderSearch=(open:boolean,engine:"pi"|"codex"="pi",query="needle")=>root.render(<I18nProvider><>
  <div data-pi-native-tag-filter-host="true"><SessionSearchTagFilter open={open}/></div>
  <SessionSearch executionEngine={engine} currentProjectKey={engine==="codex"?"codex-here":"/here"} open={open} query={query} sessions={[]} selectedSessionId={null} onSelectSession={()=>{}}><div>closed</div></SessionSearch>
</></I18nProvider>);
(window as any).renderSearch(true);
