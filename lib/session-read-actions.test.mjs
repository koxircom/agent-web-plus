import test from 'node:test';import assert from 'node:assert/strict';import{createJiti}from'jiti';import{readFileSync}from'node:fs';
const j=createJiti(import.meta.url,{tsconfigPaths:true});const{captureReadReceipt,acknowledgeExplicitRead,updateUnreadIds,unreadGeneration,recordUnreadCompletions,isCurrentUnreadGeneration,renderedReadContentKey,restoreNativeUnread,persistNativeUnread,nativeUnreadLedgerKey,recordNativeUnreadDelta,diffNativeUnreadLedger}=await j.import('./session-read-actions.ts');
const packet=()=>({engine:'codex',observedAt:100,payload:{completionReview:{version:1,available:true,sourceRevision:5,sessions:[{sessionId:'codex:a',pendingTurnIds:['turn-a']}]}}});
test('explicit read freezes exact receipt and never clears a newer unread result on completion',async()=>{const p=packet();let finish;let sent;let ids=new Set(['codex:a']);const pending=acknowledgeExplicitRead(p,'codex','codex:a',200,(id,view)=>{sent={id,view};return new Promise(r=>finish=r)});ids=updateUnreadIds(ids,['codex:a'],false);p.payload.completionReview.sessions[0].pendingTurnIds.push('turn-b');ids=updateUnreadIds(ids,['codex:a'],true);finish();assert.equal(await pending,true);assert.deepEqual(sent.view,{turnIds:['turn-a'],sourceRevision:5});assert(ids.has('codex:a'));});
test('expired/foreign snapshots do not acknowledge and failed acknowledgement does not clear state',async()=>{assert.equal(captureReadReceipt(packet(),'pi','codex:a',200),null);assert.equal(captureReadReceipt(packet(),'codex','codex:a',13000),null);let calls=0;assert.equal(await acknowledgeExplicitRead(packet(),'codex','codex:a',200,async()=>{calls++;throw Error('timeout')}),false);assert.equal(calls,1);});
test('batch read clears only frozen targets; later completion remains unread',()=>{let ids=new Set(['a','b','c']);ids=updateUnreadIds(ids,['a','b'],false);ids=updateUnreadIds(ids,['b'],true);assert.deepEqual([...ids].sort(),['b','c']);});
test('native integration shares one read action and does not extend server freshness',()=>{const side=readFileSync(new URL('../components/SessionSidebar.tsx',import.meta.url),'utf8');assert(side.includes("const detail = { ...previous, unreadSessionIds:"));assert(side.includes("markSessionsRead([sessionId], explicit)"));const menu=readFileSync(new URL('../components/SessionRowMenu.tsx',import.meta.url),'utf8');assert.doesNotMatch(menu,/completion-viewed|标记完成内容已查看/);const chat=readFileSync(new URL('../components/ChatWindow.tsx',import.meta.url),'utf8')+'\n'+readFileSync(new URL('../components/chat-window/useChatWindowSwarmAndStats.ts',import.meta.url),'utf8');assert(chat.includes("loading || historySyncing || error || dataSessionId !== id")||chat.includes("loading || historySyncing || error || data?.sessionId !== id"));assert.match(chat,/document.visibilityState !== "visible"/);});

test('old content generation cannot clear a later completion',()=>{const id='generation-race';const old=unreadGeneration(id);recordUnreadCompletions([id]);assert.equal(isCurrentUnreadGeneration(id,old),false);assert.equal(isCurrentUnreadGeneration(id,unreadGeneration(id)),true);});
test('new runs preserve unread and completion does not assume selected means viewed',()=>{const side=[readFileSync(new URL('../components/SessionSidebar.tsx',import.meta.url),'utf8'),readFileSync(new URL('../components/session-sidebar/useSessionSidebarCatalogEffects.ts',import.meta.url),'utf8'),readFileSync(new URL('../components/session-sidebar/useSessionSidebarPinAndRead.ts',import.meta.url),'utf8')].join('\n');assert(!side.includes('runningSessionIds.forEach((id) => next.delete(id))'));assert(side.includes('const completedInBackground = [...previous].filter((id) => !runningSessionIds.has(id));'));assert(side.includes('if (!sidebarBridgeStateRef.current.unreadHydrated) return;'));assert(side.includes('isCurrentUnreadGeneration(detail.sessionId, detail.generation)'));});

test('identical content in replacement objects cannot advance read watermark',()=>{const a=[{role:'assistant',content:[{type:'text',text:'old'}]}];const key=renderedReadContentKey('a',['entry-1'],a);assert.equal(key,renderedReadContentKey('a',['entry-1'],structuredClone(a)));const b=structuredClone(a);b[0].content[0].text='new result';assert.notEqual(key,renderedReadContentKey('a',['entry-1'],b));assert.notEqual(key,renderedReadContentKey('a',['entry-2'],a));});

test('manual unread advances generation so a queued old view cannot clear it',()=>{const side=readFileSync(new URL('../components/SessionSidebar.tsx',import.meta.url),'utf8');assert.match(side,/if \(!shouldBeUnread\)[^\n]+\n\s+recordUnreadCompletions\(\[sessionId\]\)/);const id='manual-unread-race';const queued=unreadGeneration(id);recordUnreadCompletions([id]);assert.equal(isCurrentUnreadGeneration(id,queued),false);});

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  const writes = [];
  return {
    map,
    writes,
    getItem: k => map.has(k) ? map.get(k) : null,
    setItem: (k, v) => { map.set(k, String(v)); writes.push([k, String(v)]); },
    removeItem: k => { map.delete(k); writes.push([k, null]); },
  };
}

test('reading a session prunes legacy unread storage and never resurrects in a new tab', () => {
  const legacyKey = 'pi-web:unread-session-ids';
  const local = makeStorage({ [legacyKey]: JSON.stringify(['read-1', 'still-unread']) });
  const tabA = makeStorage();
  assert.deepEqual([...restoreNativeUnread(local, tabA, legacyKey, 'pi')].sort(), ['read-1', 'still-unread']);

  recordNativeUnreadDelta(local, legacyKey, 'pi', ['read-1'], false, { now: 100 });
  assert.deepEqual(JSON.parse(local.getItem(legacyKey)), ['still-unread']);

  // Brand-new tab with empty sessionStorage must not resurrect 'read-1'
  const tabNew = makeStorage();
  assert.deepEqual([...restoreNativeUnread(local, tabNew, legacyKey, 'pi')], ['still-unread']);

  // Same-tab refresh on Tab B reconciles 'read-1' away while keeping 'still-unread'
  const tabB = makeStorage({ 'awp-native-unread-v1:pi': JSON.stringify(['read-1', 'still-unread']) });
  assert.deepEqual([...restoreNativeUnread(local, tabB, legacyKey, 'pi')], ['still-unread']);

  // A later real completion marks 'read-1' unread again and propagates to new tabs
  recordNativeUnreadDelta(local, legacyKey, 'pi', ['read-1'], true, { now: 200 });
  assert.deepEqual([...restoreNativeUnread(local, makeStorage(), legacyKey, 'pi')].sort(), ['read-1', 'still-unread']);
});

test('onlyIfTracked avoids unnecessary localStorage writes and diffNativeUnreadLedger isolates per-ID deltas', () => {
  const legacyKey = 'pi-web:unread-session-ids';
  const local = makeStorage();
  assert.equal(recordNativeUnreadDelta(local, legacyKey, 'pi', ['clean-session'], false, { onlyIfTracked: true, now: 100 }), false);
  assert.equal(local.writes.length, 0);

  local.setItem(legacyKey, JSON.stringify(['stale-legacy']));
  assert.equal(recordNativeUnreadDelta(local, legacyKey, 'pi', ['stale-legacy'], false, { onlyIfTracked: true, now: 200 }), true);
  assert.equal(local.getItem(legacyKey), null);

  const oldRaw = JSON.stringify({ version: 1, entries: { a: { unread: true, at: 10 }, b: { unread: true, at: 10 } } });
  const newRaw = JSON.stringify({ version: 1, entries: { a: { unread: false, at: 20 }, b: { unread: true, at: 10 }, c: { unread: true, at: 20 } } });
  assert.deepEqual(diffNativeUnreadLedger(oldRaw, newRaw), { newlyRead: ['a'], newlyUnread: ['c'] });
});
