import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const source=fs.readFileSync(new URL('../enhancements/modules/04-sidebar-and-session-management.js',import.meta.url),'utf8');
function fn(name){const start=source.indexOf('function '+name+'('); let i=source.indexOf('{',start),level=1,end=i+1; for(;level;end++){if(source[end]==='{')level++;if(source[end]==='}')level--;}return source.slice(start,end);}
function setup(){const calls=[];const c={NATIVE_UNREAD_POLICY:true,window:{__PI_ENH_NATIVE_UNREAD_OWNER__:true,__PI_ENH_UNREAD_READY__:()=>true,__PI_ENH_IS_SESSION_UNREAD__:()=>false,__PI_ENH_SET_UNREAD_SESSION__:(...args)=>calls.push(args),dispatchEvent(){}},readUnreadSessionIds:()=>new Set(['s']),projectStatusModel:{entry:()=>({unread:true}),setUnread(){}},writeUnreadSessionIds(){},recordSessionManualUnread(){},recordSessionReadWatermark(){},StorageEvent:class{},crossDeviceSyncChannel:null,getSessionMetaForWatermark:()=>null};vm.createContext(c); for(const name of ['isSessionUnread','markSessionAsRead','reconcileUnreadSessions','filterUnreadValue','toggleSessionUnread'])vm.runInContext(fn(name),c);return {c,calls};}
test('native false is authoritative despite stale local and project receipts',()=>{const{c}=setup();assert.equal(c.isSessionUnread('s'),false);c.window.__PI_ENH_IS_SESSION_UNREAD__=()=>true;assert.equal(c.isSessionUnread('s'),true);});
test('navigation, focus and old explicit navigation cannot auto-clear native unread',()=>{const{c,calls}=setup();c.markSessionAsRead('s');c.markSessionAsRead('s',true);c.reconcileUnreadSessions();assert.deepEqual(calls,[]);});
test('storage watchdog cannot purge native completion through legacy watermark',()=>{const{c}=setup();assert.equal(c.filterUnreadValue('["s"]').value,'["s"]');assert.equal(c.filterUnreadValue('["s"]').purgedIds.length,0);});
test('manual menu mark-read is explicit and still reaches native bridge',()=>{const{c,calls}=setup();c.window.__PI_ENH_IS_SESSION_UNREAD__=()=>true;assert.equal(c.toggleSessionUnread('s',false),false);assert.deepEqual(calls,[['s',false,true]]);});
test('build policy survives missing sidebar handle: early navigation/reconcile/watchdog cannot change migration source',()=>{const{c,calls}=setup();delete c.window.__PI_ENH_NATIVE_UNREAD_OWNER__;delete c.window.__PI_ENH_UNREAD_READY__;c.writeUnreadSessionIds=()=>{throw Error('must preserve legacy migration source')};c.markSessionAsRead('s',true);c.reconcileUnreadSessions();assert.equal(c.filterUnreadValue('["s"]').value,'["s"]');assert.equal(c.toggleSessionUnread('s',true),false);assert.deepEqual(calls,[]);});
import { createJiti } from 'jiti';
const jiti=createJiti(import.meta.url,{tsconfigPaths:true});
const {registerEnhancementSidebarBridge}=await jiti.import('./enhancement-sidebar-bridge.ts');
test('native authority lifetime and explicit-read propagation are owned by registered bridge',()=>{const win={},calls=[];const cleanup=registerEnhancementSidebarBridge({refreshSessions(){},getRawSessions:()=>[],rerenderSessions(){},notifySessionDeleted(){},setUnreadSession:(...args)=>calls.push(args),isSessionUnread:()=>false},win);assert.equal(win.__PI_ENH_NATIVE_UNREAD_OWNER__,true);win.__PI_ENH_SET_UNREAD_SESSION__('s',false);win.__PI_ENH_SET_UNREAD_SESSION__('s',true);win.__PI_ENH_SET_UNREAD_SESSION__('s',false,true);assert.deepEqual(calls,[['s',false,true]]);cleanup();assert.equal(win.__PI_ENH_NATIVE_UNREAD_OWNER__,undefined);});
test('unhydrated native owner rejects manual toggle before any legacy storage write',()=>{const{c,calls}=setup();c.window.__PI_ENH_UNREAD_READY__=()=>false;c.writeUnreadSessionIds=()=>{throw Error('must not write')};assert.equal(c.toggleSessionUnread('s',true),false);assert.deepEqual(calls,[]);});

test('manual toggle under NATIVE_UNREAD_POLICY delegates without writing legacy localStorage',()=>{
  let wroteLegacy=false;
  const{c,calls}=setup();
  c.writeUnreadSessionIds=()=>{wroteLegacy=true;throw Error('must not write legacy pi-web:unread-session-ids')};
  assert.equal(c.toggleSessionUnread('s',false),false);
  assert.equal(c.toggleSessionUnread('s',true),true);
  assert.equal(wroteLegacy,false);
  assert.deepEqual(calls,[['s',false,true],['s',true,true]]);
});
