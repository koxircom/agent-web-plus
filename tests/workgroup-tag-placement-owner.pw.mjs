// Isolated React-component fixture with synthetic sessions and mock HTTP APIs.
// This is not a built-product, live-session, production, or physical-phone test.
import http from 'node:http';import fs from 'node:fs';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';
const load=createRequire(import.meta.url),esbuild=load('esbuild'),{chromium}=load('playwright'),root=fileURLToPath(new URL('..',import.meta.url));
const make=(id,n,stamp)=>({id,path:'/workspace/work/fixture/'+id+'.jsonl',cwd:'/workspace/work',name:n,created:'2026-11-01T10:00:00Z',modified:`2026-11-01T${stamp}:00:00Z`,messageCount:2,firstMessage:n});
const sessions=[make('master','主控任务',15),make('a1','被控任务一',14),make('a2','被控任务二',13),make('a3','被控任务三',12),make('other','其他任务',11),make('next','下一任务',10)];
const workgroups={A:{groupId:'A',groupCode:'A',masterSessionId:'master',masterTagId:'t0',rootTagId:'t0',nextWorkerIndex:4,workers:['a1','a2','a3'].map((sessionId,i)=>({sessionId,tagId:'t'+(i+1),workerIndex:i+1}))}};
const state={sessionTagsDefinitions:[{id:'t0',name:'主控 A',color:'#a855f7'},...[1,2,3].map(i=>({id:'t'+i,name:'被控 A'+i,color:'#3b82f6'})),{id:'ordinary',name:'待完成',color:'#3b82f6'}],sessionTagMappings:{master:['t0','ordinary'],a1:['t1'],a2:['t2'],a3:['t3'],other:['ordinary']},sessionColors:{},enhancementSettingsByClient:{},workgroups};
const data={sessions,sessionListVersion:1,runningSessionIds:[],completionNotificationSuppressedSessionIds:[]};const bootstrap={...data,renderedAt:Date.now(),decorations:{ok:true,revision:1,state}};
const bundle=await esbuild.build({stdin:{resolveDir:root,loader:'tsx',contents:`
 import React from 'react'; import{createRoot}from'react-dom/client';
 import{SessionSidebar}from'./components/SessionSidebar';import{I18nProvider}from'./hooks/useI18n';
 const bootstrap=${JSON.stringify(bootstrap)};const cache=new URLSearchParams(location.search).get('cache'); const engine=new URLSearchParams(location.search).get('engine')||'pi';
 window.__PI_ENH_GET_SESSION_TAGS__=id=>cache==='empty'?[]:(bootstrap.decorations.state.sessionTagMappings[id]||[]).map(id=>bootstrap.decorations.state.sessionTagsDefinitions.find(t=>t.id===id));
 
let sessionLayoutSnapshot=null;
const PINNED_SESSION_STORAGE_KEY='pin',SESSION_TAG_MAPPING_STORAGE_KEY='map',SESSION_TAGS_STORAGE_KEY='tags',SESSION_NORMAL_ITEM_HEIGHT=54,SESSION_TAG_ROW_EXTRA=18,SESSION_PINNED_HEADER_HEIGHT=28,SESSION_RECENTS_HEADER_HEIGHT=34;
const safeGetLocalStorageItem=()=>null,getPinnedManifestSignature=()=>'',readStoredSessionIds=()=>new Set();
const isPluginEnabled=n=>n==='session-tags'&&cache==='cached';
const readSessionTagMappings=()=>cache==='cached'?bootstrap.decorations.state.sessionTagMappings:{},readSessionTagsDefinitions=()=>cache==='cached'?bootstrap.decorations.state.sessionTagsDefinitions:[];
const getSessionOdooAddons=()=>[],getSessionOdooAddonsExtraHeight=n=>4+n*24;
  function isSessionLayoutSnapshotValid(snapshot) {
    if (!snapshot) return false;

    const rawPinned = safeGetLocalStorageItem(PINNED_SESSION_STORAGE_KEY);
    if (snapshot.rawPinned !== rawPinned) return false;
    if (rawPinned === null && snapshot.pinnedManifestSig !== getPinnedManifestSignature()) return false;

    const rawTagMappings = safeGetLocalStorageItem(SESSION_TAG_MAPPING_STORAGE_KEY);
    if (snapshot.rawTagMappings !== rawTagMappings) return false;

    const rawTagDefs = safeGetLocalStorageItem(SESSION_TAGS_STORAGE_KEY);
    if (snapshot.rawTagDefs !== rawTagDefs) return false;

    const tagsEnabled = isPluginEnabled("session-tags");
    if (snapshot.tagsEnabled !== tagsEnabled) return false;

    const addonsEnabled = isPluginEnabled("session-odoo-addons");
    if (snapshot.addonsEnabled !== addonsEnabled) return false;

    const pinArchiveEnabled = isPluginEnabled("session-pin-archive");
    if (snapshot.pinArchiveEnabled !== pinArchiveEnabled) return false;

    const sectionHeadersEnabled = isPluginEnabled("session-section-headers");
    if (snapshot.sectionHeadersEnabled !== sectionHeadersEnabled) return false;

    const manifest = (typeof window !== "undefined" && window?.__PI_ENH_ODOO_ADDONS_MANIFEST__) || null;
    if (snapshot.manifest !== manifest) return false;

    return true;
  }

  function ensureSessionLayoutSnapshot(groups) {
    if (!Array.isArray(groups)) return null;

    if (
      sessionLayoutSnapshot &&
      sessionLayoutSnapshot.groups === groups &&
      sessionLayoutSnapshot.groupsLength === groups.length &&
      isSessionLayoutSnapshotValid(sessionLayoutSnapshot)
    ) {
      return sessionLayoutSnapshot;
    }

    const rawPinned = safeGetLocalStorageItem(PINNED_SESSION_STORAGE_KEY);
    const pinnedManifestSig = rawPinned === null ? getPinnedManifestSignature() : null;
    const rawTagMappings = safeGetLocalStorageItem(SESSION_TAG_MAPPING_STORAGE_KEY);
    const rawTagDefs = safeGetLocalStorageItem(SESSION_TAGS_STORAGE_KEY);

    const tagsEnabled = isPluginEnabled("session-tags");
    const addonsEnabled = isPluginEnabled("session-odoo-addons");
    const pinArchiveEnabled = isPluginEnabled("session-pin-archive");
    const sectionHeadersEnabled = isPluginEnabled("session-section-headers");
    const manifest = (typeof window !== "undefined" && window?.__PI_ENH_ODOO_ADDONS_MANIFEST__) || null;

    // 1. 置顶统计 (单次批次仅读取/解析 1 次)
    let pinnedCount = 0;
    if (pinArchiveEnabled && sectionHeadersEnabled) {
      const pinnedIds = readStoredSessionIds(PINNED_SESSION_STORAGE_KEY);
      if (pinnedIds && pinnedIds.size > 0) {
        for (const group of groups) {
          const rootId = group?.root?.id;
          if (rootId && pinnedIds.has(rootId)) {
            pinnedCount += 1;
          } else {
            break;
          }
        }
      }
    }

    // 2. 标签定义与映射解析 (单次批次各仅解析 1 次，内部只读查表，不写全局可变缓存)
    let tagMappings = null;
    let validTagIds = null;
    if (tagsEnabled) {
      try {
        tagMappings = readSessionTagMappings();
      } catch (e) {}
      try {
        const validTags = readSessionTagsDefinitions();
        if (Array.isArray(validTags) && validTags.length > 0) {
          validTagIds = new Set(validTags.map((t) => t?.id).filter(Boolean));
        }
      } catch (e) {}
    }

    const total = groups.length;
    let baseHeadersHeight = 0;
    if (pinnedCount > 0) {
      baseHeadersHeight = (pinnedCount < total)
        ? (SESSION_PINNED_HEADER_HEIGHT + SESSION_RECENTS_HEADER_HEIGHT)
        : SESSION_PINNED_HEADER_HEIGHT;
    }

    // 3. 单次 O(N) 遍历预计算：单项高度、前缀 Top 累加数组、Recents 标题位置与总高度补偿
    const itemHeightsMap = new Map();
    const itemTops = new Array(total + 1);
    let extraHeight = 0;

    let currentTop = pinnedCount > 0 ? SESSION_PINNED_HEADER_HEIGHT : 0;
    itemTops[0] = currentTop;
    let recentsHeaderTop = 0;

    // A visible workgroup is one virtual item with its own root and nested
    // independent session rows. The map retains each actual row height, while
    // the prefix sum includes all expanded children and moves later headers.
    const measureRow = (sessionId, nativeTagRow) => {
      let height = SESSION_NORMAL_ITEM_HEIGHT;
      if (sessionId) {
        if (typeof nativeTagRow === "boolean") {
          if (nativeTagRow) height += SESSION_TAG_ROW_EXTRA;
        } else if (tagsEnabled && tagMappings && validTagIds) {
          const tIds = tagMappings[sessionId];
          if (Array.isArray(tIds) && tIds.some((id) => validTagIds.has(id))) height += SESSION_TAG_ROW_EXTRA;
        }
        if (addonsEnabled) {
          try {
            const addons = getSessionOdooAddons(sessionId);
            if (addons && addons.length > 0) height += getSessionOdooAddonsExtraHeight(addons.length);
          } catch (e) {}
        }
        itemHeightsMap.set(sessionId, height);
      }
      return height;
    };

    for (let i = 0; i < total; i++) {
      const group = groups[i];
      let h = measureRow(group?.root?.id, group?.root?.nativeTagRow);
      if (Array.isArray(group?.visibleWorkgroupChildren)) {
        for (const child of group.visibleWorkgroupChildren) h += measureRow(child?.root?.id, child?.root?.nativeTagRow);
      }

      if (h > SESSION_NORMAL_ITEM_HEIGHT) {
        extraHeight += (h - SESSION_NORMAL_ITEM_HEIGHT);
      }

      currentTop += h;
      if (pinnedCount > 0 && i === pinnedCount - 1 && pinnedCount < total) {
        recentsHeaderTop = currentTop;
        currentTop += SESSION_RECENTS_HEADER_HEIGHT;
      }
      itemTops[i + 1] = currentTop;
    }

    const headersHeight = baseHeadersHeight + extraHeight;

    sessionLayoutSnapshot = {
      groups,
      groupsLength: total,
      rawPinned,
      pinnedManifestSig,
      rawTagMappings,
      rawTagDefs,
      tagsEnabled,
      addonsEnabled,
      pinArchiveEnabled,
      sectionHeadersEnabled,
      manifest,
      pinnedCount,
      headersHeight,
      itemHeightsMap,
      itemTops,
      recentsHeaderTop,
    };

    return sessionLayoutSnapshot;
  }

  function getSessionItemHeight(sessionId) {
    if (!sessionId) return SESSION_NORMAL_ITEM_HEIGHT;
    if (sessionLayoutSnapshot && isSessionLayoutSnapshotValid(sessionLayoutSnapshot)) {
      if (sessionLayoutSnapshot.itemHeightsMap && sessionLayoutSnapshot.itemHeightsMap.has(sessionId)) {
        return sessionLayoutSnapshot.itemHeightsMap.get(sessionId);
      }
    } else {
      sessionLayoutSnapshot = null;
    }

    let h = SESSION_NORMAL_ITEM_HEIGHT;
    if (isPluginEnabled("session-tags")) {
      try {
        const mappings = readSessionTagMappings();
        const tagIds = mappings[sessionId];
        if (Array.isArray(tagIds) && tagIds.length > 0) {
          const validTags = readSessionTagsDefinitions();
          const validTagIds = new Set(validTags.map((t) => t.id));
          if (tagIds.some((id) => validTagIds.has(id))) {
            h += SESSION_TAG_ROW_EXTRA;
          }
        }
      } catch (e) {}
    }
    if (isPluginEnabled("session-odoo-addons")) {
      try {
        const addons = getSessionOdooAddons(sessionId);
        if (addons && addons.length > 0) {
          h += getSessionOdooAddonsExtraHeight(addons.length);
        }
      } catch (e) {}
    }
    return h;
  }

  function getPinnedSessionCount(groups) {
    if (!Array.isArray(groups) || groups.length === 0) return 0;
    const isPinArchiveEnabled = isPluginEnabled("session-pin-archive");
    const isSectionHeadersEnabled = isPluginEnabled("session-section-headers");
    if (!isPinArchiveEnabled || !isSectionHeadersEnabled) return 0;

    const snapshot = ensureSessionLayoutSnapshot(groups);
    if (snapshot) {
      return snapshot.pinnedCount;
    }

    const pinnedIds = readStoredSessionIds(PINNED_SESSION_STORAGE_KEY);
    if (!pinnedIds || pinnedIds.size === 0) return 0;
    let count = 0;
    for (const group of groups) {
      const rootId = group?.root?.id;
      if (rootId && pinnedIds.has(rootId)) {
        count += 1;
      } else {
        break;
      }
    }
    return count;
  }

  function getSessionHeadersHeight(groups) {
    if (!Array.isArray(groups) || groups.length === 0) return 0;
    const snapshot = ensureSessionLayoutSnapshot(groups);
    return snapshot ? snapshot.headersHeight : 0;
  }

  function getSessionItemTop(index, groups) {
    if (Array.isArray(groups)) {
      const snapshot = ensureSessionLayoutSnapshot(groups);
      if (snapshot && Array.isArray(snapshot.itemTops)) {
        if (index <= 0) return snapshot.itemTops[0] || 0;
        if (index < snapshot.itemTops.length) return snapshot.itemTops[index];
        return snapshot.itemTops[snapshot.itemTops.length - 1];
      }
    }
    const pinnedCount = getPinnedSessionCount(groups);
    const defaultTop = 54 * index;
    if (pinnedCount <= 0) return defaultTop;
    if (index < pinnedCount) {
      return SESSION_PINNED_HEADER_HEIGHT + defaultTop;
    }
    return SESSION_PINNED_HEADER_HEIGHT + SESSION_RECENTS_HEADER_HEIGHT + defaultTop;
  }


window.__PI_ENH_GET_SESSION_ITEM_TOP__=getSessionItemTop;
window.__PI_ENH_GET_SESSION_ITEM_HEIGHT__=getSessionItemHeight;
window.__PI_ENH_GET_SESSION_HEADERS_HEIGHT__=getSessionHeadersHeight;

window.fixture={selected:[]};
 createRoot(document.getElementById('root')).render(<I18nProvider><div style={{height:'800px',width:'320px',display:'flex'}}><SessionSidebar executionEngine={engine} bootstrap={bootstrap} initialCwd="/workspace/work" initialSessionId="master" selectedSessionId="master" onSelectSession={s=>window.fixture.selected.push(s.id)} onNewSession={()=>{}} /></div></I18nProvider>);
 `},bundle:true,write:false,format:'iife',alias:{'@':root},loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'}});
const requests=[],errors=[];const server=http.createServer((req,res)=>{requests.push({method:req.method,path:req.url});if(req.url==='/bundle.js'){res.setHeader('content-type','application/javascript');return res.end(bundle.outputFiles[0].text)}if(req.url.startsWith('/api/enhancement-state')){res.setHeader('content-type','application/json');return res.end(JSON.stringify({ok:true,revision:1,state}))}if(req.url.startsWith('/api/')){res.setHeader('content-type','application/json');return res.end(JSON.stringify({...data,isGit:false,entries:[],files:[],home:'/workspace/work'}))}res.setHeader('content-type','text/html');res.end('<!doctype html><html><head><style>*{box-sizing:border-box}#root>div>div{width:100%}body{margin:0;font-family:sans-serif;background:#222;color:#ccc} :root{--text:#ccc;--bg-panel:#222;--bg:#222;--text-muted:#aaa;--text-dim:#888;--bg-selected:#333;--border:#444}.pi-enh-session-row-host{border-bottom:1px solid #ddd}'+fs.readFileSync(new URL('../app/enhancements.css',import.meta.url),'utf8')+'</style><script>window.process={env:{NODE_ENV:"production"}}</script></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>')});
let browser;try{await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/home/koxir/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',args:['--no-sandbox']});const results=[];
for(const engine of ['pi','codex']) for(const cache of ['cached','empty']) for(const spec of [{name:'desktop',width:1280,height:900},{name:'tablet',width:768,height:1024},{name:'phone-viewport',width:390,height:844}]){const context=await browser.newContext({viewport:{width:spec.width,height:spec.height}});const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(origin+'?cache='+cache+'&engine='+engine);const master=page.locator('[data-pi-enh-session-id="master"]'),toggle=master.locator('[data-pi-workgroup-toggle]');try { await toggle.waitFor({timeout:5000}); } catch(error) { await page.screenshot({path:'/workspace/work/tmp/workgroup-fixture-failure.png'});fs.writeFileSync('/workspace/work/tmp/workgroup-fixture-failure.html',await page.content());fs.writeFileSync('/workspace/work/tmp/workgroup-fixture-failure.json',JSON.stringify({errors,requests},null,2));throw error; }await page.locator('[data-pi-workgroup-children="master"] [data-pi-enh-session-id="a3"]').waitFor();
 const inspect=async()=>page.locator('[data-pi-enh-session-id]').evaluateAll(nodes=>nodes.map(e=>{const r=e.getBoundingClientRect();return{id:e.getAttribute('data-pi-enh-session-id'),x:r.x,y:r.y,bottom:r.bottom,right:r.right,width:r.width}}).sort((a,b)=>a.y-b.y));
 for(const id of ['master','a1','a2','a3']) {
 const row=page.locator('[data-pi-enh-session-id="'+id+'"]'),tag=row.locator('[data-pi-native-workgroup-role]');
 assert.equal(await tag.count(),1);
 assert.equal(await row.locator('.pi-native-session-title [data-pi-native-workgroup-role]').count(),0);
 const title=await row.locator('.pi-native-session-title').boundingBox(),badge=await tag.boundingBox(),box=await row.boundingBox();
 assert(badge.y>=title.y+title.height,'role must be below title');
 if(!(badge.y+badge.height<=box.y+box.height+1)) console.log({id,cache,title,badge,box}); assert(badge.y+badge.height<=box.y+box.height+1,'tag contained in row');
}
fs.mkdirSync(new URL('../qa',import.meta.url),{recursive:true});
await page.screenshot({path:new URL('../qa/'+engine+'-'+cache+'-'+spec.width+'.png',import.meta.url).pathname});
let expanded=await inspect();assert.deepEqual(expanded.map(x=>x.id),['master','a1','a2','a3','other','next']);for(let i=1;i<expanded.length;i++)assert(expanded[i].y>=expanded[i-1].bottom-0.1,'rows must not overlap');assert(expanded[1].x>=expanded[0].x);assert.equal(await toggle.getAttribute('aria-expanded'),'true');const arrow=await toggle.boundingBox(),parent=await master.boundingBox();assert(arrow&&parent&&parent.x+parent.width-(arrow.x+arrow.width)<15,'arrow is at title right edge');
 const before=await page.evaluate(()=>window.fixture.selected);await page.locator('[data-pi-enh-session-id="a2"]').click();const after=[...before,'a2'];assert.deepEqual(await page.evaluate(()=>window.fixture.selected),after);await toggle.click();assert.equal(await toggle.getAttribute('aria-expanded'),'false');assert.equal(await page.locator('[data-pi-workgroup-children="master"]').count(),0);assert.deepEqual((await inspect()).map(x=>x.id),['master','other','next']);assert.deepEqual(await page.evaluate(()=>window.fixture.selected),after,'arrow cannot open parent');
 await toggle.focus();await page.keyboard.press('Enter');assert.equal(await toggle.getAttribute('aria-expanded'),'true');expanded=await inspect();for(let i=1;i<expanded.length;i++)assert(expanded[i].y>=expanded[i-1].bottom-0.1);assert.deepEqual(await page.evaluate(()=>window.fixture.selected),after);results.push({viewport:spec.name,engine,cache,expandedRows:expanded.length,collapseAndKeyboard:true,topology:true});await context.close()}
 assert.deepEqual(errors,[]);assert.deepEqual(requests.filter(r=>!['GET','HEAD'].includes(r.method)),[]);console.log(JSON.stringify({status:'passed',scope:'isolated-real-react-component-mock-api',results,serverWrites:0}));
}finally{if(browser)await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
