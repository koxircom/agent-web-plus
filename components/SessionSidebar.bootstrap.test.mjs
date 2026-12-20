import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import React from 'react';
import { renderToString } from 'react-dom/server';
const jiti = createJiti(import.meta.url, { jsx: { runtime: 'automatic' }, tsconfigPaths: true });
const {SessionSidebar} = await jiti.import('./SessionSidebar.tsx');
const {I18nProvider} = await jiti.import('../hooks/useI18n.tsx');
const {getSessionTagsForRow} = await jiti.import('../lib/sidebar-decorations-store.ts');
const {invalidateEnhancementPreferencesCache} = await jiti.import('../lib/enhancement-preferences-store.ts');
const state = {sessionTagsDefinitions:[{id:'done',name:'完成任务',color:'#34d399'}],sessionTagMappings:{s:['done','removed']},sessionColors:{},enhancementSettingsByClient:{}};
const bootstrap={renderedAt:Date.parse('2026-10-10T12:01:00Z'),sessions:[{id:'s',path:'/tmp/s.jsonl',cwd:'/workspace/work',name:'首屏验收',modified:'2026-10-10T12:00:00Z',created:'2026-10-10T12:00:00Z',messageCount:2,firstMessage:'首屏验收'}],sessionListVersion:1,runningSessionIds:[],completionNotificationSuppressedSessionIds:[],decorations:{ok:true,revision:42,state,storageVersion:1}};
test('initial directory and tag are in server HTML before client fetch or enhancement script',()=>{
 const html=renderToString(React.createElement(I18nProvider,null,React.createElement(SessionSidebar,{bootstrap,initialSessionId:'s',onSelectSession(){},onNewSession(){}})));
 assert.match(html,/\/workspace\/work/);
 assert.match(html,/完成任务/);
 assert.match(html,/pi-enh-session-tags-row/);
 assert.match(html,/height:60px/);
 assert.doesNotMatch(html,/正在加载/);
});
test('initial decoration snapshot respects plugin disable state cleanly without window bridges',()=>{
 assert.deepEqual(getSessionTagsForRow('s',state),[state.sessionTagsDefinitions[0]]);
 const before = globalThis.window;
 globalThis.window = {
   localStorage: {
     getItem: (key) => key === 'pi-enh-settings-v1'
       ? JSON.stringify({ schemaVersion: 1, modules: {}, features: { 'session-tags': { enabled: false } }, settings: {} })
       : null,
   },
 };
 try {
   assert.deepEqual(getSessionTagsForRow('s',state),[]);
 } finally {
   invalidateEnhancementPreferencesCache();
   if (before === undefined) delete globalThis.window;
   else globalThis.window = before;
 }
});

test('server HTML and initial browser render share the snapshot clock across a relative-time boundary',()=>{
 const OriginalDate=globalThis.Date;
 const snapshot={...bootstrap,renderedAt:Date.parse('2026-10-10T12:00:59Z')};
 const renderAt=now=>{
  globalThis.Date=class extends OriginalDate {
   constructor(...args){super(...(args.length?args:[now]));}
   static now(){return now;}
  };
  return renderToString(React.createElement(I18nProvider,null,React.createElement(SessionSidebar,{bootstrap:snapshot,initialSessionId:'s',onSelectSession(){},onNewSession(){}}))).match(/title="2026-10-10T12:00:00Z"[^>]*>([^<]+)</)[1];
 };
 try {assert.equal(renderAt(snapshot.renderedAt),renderAt(snapshot.renderedAt+2000));}
 finally {globalThis.Date=OriginalDate;}
});

test('browser unread persistence cannot change the first hydration tree',()=>{
 const before=globalThis.window;
 const render=()=>renderToString(React.createElement(I18nProvider,null,React.createElement(SessionSidebar,{bootstrap,initialSessionId:'s',onSelectSession(){},onNewSession(){}})));
 const server=render();
 globalThis.window={localStorage:{getItem:key=>key==='pi-web:unread-session-ids'?'["s"]':null}};
 try {assert.equal(render(),server);}
 finally {if(before===undefined)delete globalThis.window;else globalThis.window=before;}
});

test('server-rendered native session row owns its compact setting',()=>{
 const html=renderToString(React.createElement(I18nProvider,null,React.createElement(SessionSidebar,{bootstrap,initialSessionId:'s',onSelectSession(){},onNewSession(){}})));
 assert.match(html,/data-pi-native-session-menu-owner="true"[^>]*data-pi-native-session-compact="true"|data-pi-native-session-compact="true"[^>]*data-pi-native-session-menu-owner="true"/);
});

test('sidebar tagged row height matches CSS and virtualizer without overlap (v1.51.60)',async()=>{
 const { readFile } = await import('node:fs/promises');
 const mixedState = {
  sessionTagsDefinitions: [
   { id: 'pi', name: 'Pi未完成', color: '#f59e0b' },
   { id: 'ops', name: '运维', color: '#38bdf8' },
  ],
  sessionTagMappings: {
   tagged1: ['pi'],
   tagged2: ['pi', 'ops'],
  },
  sessionColors: {},
  enhancementSettingsByClient: {},
 };
 const mixedBootstrap = {
  ...bootstrap,
  sessions: [
   { id: 'untagged', path: '/tmp/u.jsonl', cwd: '/workspace/work', name: '测试', modified: '2026-10-10T12:00:00Z', created: '2026-10-10T12:00:00Z', messageCount: 2, firstMessage: '测试' },
   { id: 'tagged1', path: '/tmp/t1.jsonl', cwd: '/workspace/work', name: 'NVMe与SATA固态硬盘SMART状态分析', modified: '2026-10-10T11:00:00Z', created: '2026-10-10T11:00:00Z', messageCount: 3, firstMessage: 'SMART' },
   { id: 'tagged2', path: '/tmp/t2.jsonl', cwd: '/workspace/work', name: '多标签会话测试', modified: '2026-10-10T10:00:00Z', created: '2026-10-10T10:00:00Z', messageCount: 4, firstMessage: 'multi' },
   { id: 'next', path: '/tmp/n.jsonl', cwd: '/workspace/work', name: '无法打开问题排查修复', modified: '2026-10-10T09:00:00Z', created: '2026-10-10T09:00:00Z', messageCount: 2, firstMessage: 'next' },
  ],
  decorations: { ok: true, revision: 43, state: mixedState, storageVersion: 1 },
 };
 const html = renderToString(React.createElement(I18nProvider, null, React.createElement(SessionSidebar, { bootstrap: mixedBootstrap, initialSessionId: 'untagged', onSelectSession(){}, onNewSession(){} })));
 const tops = [...html.matchAll(/style="position:absolute;top:(\d+)(?:px)?;left:0;right:0"/g)].map((m) => Number(m[1]));
 const heights = [...html.matchAll(/class="[^"]*pi-native-session-row[^"]*"[^>]*style="height:(\d+)px;/g)].map((m) => Number(m[1]));
 assert.deepEqual(heights, [36, 60, 60, 36]);
 assert.deepEqual(tops, [0, 36, 96, 156]);
 for (let i = 0; i < heights.length - 1; i++) {
  assert.ok(tops[i] + heights[i] <= tops[i + 1], `row ${i} overlaps row ${i + 1}`);
 }
 const css = await readFile(new URL('../app/enhancements.css', import.meta.url), 'utf8');
 assert.doesNotMatch(css, /\[data-pi-enh-has-tags="true"\][^{]*\{[^}]*height:\s*72px/);
 assert.match(css, /\.pi-enh-session-row-host\[data-pi-enh-has-tags="true"\]:not\(\[data-pi-enh-has-odoo-addons="true"\]\)\s*\{[^}]*height:\s*60px\s*!important;/);
});
