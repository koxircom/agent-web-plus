import test from 'node:test';import assert from 'node:assert/strict';import{createJiti}from'jiti';import{readFileSync}from'node:fs';
const j=createJiti(import.meta.url,{tsconfigPaths:true});const{captureReadReceipt,acknowledgeExplicitRead,updateUnreadIds,unreadGeneration,recordUnreadCompletions,isCurrentUnreadGeneration,renderedReadContentKey,restoreNativeUnread,persistNativeUnread,nativeUnreadLedgerKey,recordNativeUnreadDelta,diffNativeUnreadLedger,recordOptimisticRead,settleOptimisticRead,clearOptimisticRead,reconcileServerUnreadWithOptimisticReads,shouldClearOptimisticReadOnCatalogAdvance,OPTIMISTIC_READ_GUARD_TTL_MS,OPTIMISTIC_READ_POST_SETTLE_GRACE_MS}=await j.import('./session-read-actions.ts');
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

test('optimistic read guard suppresses stale in-flight polls without blocking future background unread', () => {
  const guard = new Map();
  // User clicks unread session 's1' at t=1000
  recordOptimisticRead(guard, ['s1'], 1000);

  // 1. Stale poll started BEFORE click (t=900) arrives at t=1200 with 's1' still unread -> suppressed
  const afterStalePreClick = reconcileServerUnreadWithOptimisticReads(['s1', 's2'], guard, {
    snapshotStartedAt: 900,
    now: 1200,
  });
  assert.deepEqual([...afterStalePreClick], ['s2']);
  assert.equal(guard.has('s1'), true);

  // 2. Poll while PATCH read sync is still in flight -> suppressed even past TTL
  const afterInFlight = reconcileServerUnreadWithOptimisticReads(['s1', 's2'], guard, {
    inFlightReadIds: new Set(['s1']),
    snapshotStartedAt: 1500,
    now: 1000 + OPTIMISTIC_READ_GUARD_TTL_MS + 5000,
  });
  assert.deepEqual([...afterInFlight], ['s2']);

  // 3. Poll started shortly after click (t=1050) before server cache invalidates -> suppressed inside grace window
  const afterBriefCacheLag = reconcileServerUnreadWithOptimisticReads(['s1', 's2'], guard, {
    snapshotStartedAt: 1050,
    now: 1500,
  });
  assert.deepEqual([...afterBriefCacheLag], ['s2']);

  // 4. Fresh post-read poll (t=1600) confirms 's1' is read -> guard releases immediately
  const afterConfirmedRead = reconcileServerUnreadWithOptimisticReads(['s2'], guard, {
    snapshotStartedAt: 1600,
    now: 1700,
  });
  assert.deepEqual([...afterConfirmedRead], ['s2']);
  assert.equal(guard.has('s1'), false);

  // 5. Subsequent genuine background reply on 's1' at t=2000 turns blue dot back on immediately
  const afterNewReply = reconcileServerUnreadWithOptimisticReads(['s1', 's2'], guard, {
    snapshotStartedAt: 2000,
    now: 2100,
  });
  assert.deepEqual([...afterNewReply].sort(), ['s1', 's2']);

  // 6. New run / manual mark-unread clears guard even within grace window
  recordOptimisticRead(guard, ['s3'], 3000);
  clearOptimisticRead(guard, ['s3']);
  const afterManualOrNewRun = reconcileServerUnreadWithOptimisticReads(['s3'], guard, {
    snapshotStartedAt: 3100,
    now: 3200,
  });
  assert.deepEqual([...afterManualOrNewRun], ['s3']);

  // 7. After PATCH settles, fast post-settle reply (>1.5s) is NOT swallowed for 8s,
  // while pre-click polls and brief <1.5s cache-lag polls are still suppressed.
  recordOptimisticRead(guard, ['s4'], 5000);
  settleOptimisticRead(guard, ['s4'], 5150);
  const preClickAfterSettle = reconcileServerUnreadWithOptimisticReads(['s4'], guard, {
    snapshotStartedAt: 4900,
    now: 7000,
  });
  assert.deepEqual([...preClickAfterSettle], []);
  const briefLagAfterSettle = reconcileServerUnreadWithOptimisticReads(['s4'], guard, {
    snapshotStartedAt: 5150 + OPTIMISTIC_READ_POST_SETTLE_GRACE_MS - 100,
    now: 5150 + OPTIMISTIC_READ_POST_SETTLE_GRACE_MS,
  });
  assert.deepEqual([...briefLagAfterSettle], []);
  const fastNewReplyAfterSettle = reconcileServerUnreadWithOptimisticReads(['s4'], guard, {
    snapshotStartedAt: 5150 + OPTIMISTIC_READ_POST_SETTLE_GRACE_MS + 100,
    now: 5150 + OPTIMISTIC_READ_POST_SETTLE_GRACE_MS + 200,
  });
  assert.deepEqual([...fastNewReplyAfterSettle], ['s4']);
  assert.equal(guard.has('s4'), false);

  // 8. Old PATCH #1 (expectedReadAt=6000) cannot falsely settle newer Read #2 (readAt=6500).
  recordOptimisticRead(guard, ['s5'], 6000);
  clearOptimisticRead(guard, ['s5']);
  recordOptimisticRead(guard, ['s5'], 6500);
  settleOptimisticRead(guard, ['s5'], 6600, 6000);
  assert.equal(guard.get('s5')?.settledAt, undefined);
  settleOptimisticRead(guard, ['s5'], 6700, 6500);
  assert.equal(guard.get('s5')?.settledAt, 6700);
});

test('shouldClearOptimisticReadOnCatalogAdvance ignores stale pre-click replies and only clears on post-read progress', () => {
  const guard = { readAt: 5000 };
  // Pre-click fetch must never clear guard even if messageCount/updatedAt increased.
  assert.equal(shouldClearOptimisticReadOnCatalogAdvance({
    guard,
    fetchStartedAt: 4900,
    inFlightSync: false,
    previousObservedAt: 4000,
    prevMsgCount: 4,
    nextMsgCount: 5,
    prevUpdatedAt: 4100,
    nextUpdatedAt: 5100,
  }), false);

  // In-flight PATCH sync must never clear guard prematurely.
  assert.equal(shouldClearOptimisticReadOnCatalogAdvance({
    guard,
    fetchStartedAt: 5200,
    inFlightSync: true,
    previousObservedAt: 5050,
    prevMsgCount: 4,
    nextMsgCount: 5,
    prevUpdatedAt: 4100,
    nextUpdatedAt: 5200,
  }), false);

  // Delayed catalog carrying the OLD reply (updated at 4800 <= readAt=5000) when previous catalog was from 4000 -> must NOT clear!
  assert.equal(shouldClearOptimisticReadOnCatalogAdvance({
    guard,
    fetchStartedAt: 5100,
    inFlightSync: false,
    previousObservedAt: 4000,
    prevMsgCount: 4,
    nextMsgCount: 5,
    prevUpdatedAt: 4000,
    nextUpdatedAt: 4800,
  }), false);

  // Genuine new reply with timestamp > guard.readAt -> clears guard!
  assert.equal(shouldClearOptimisticReadOnCatalogAdvance({
    guard,
    fetchStartedAt: 5400,
    inFlightSync: false,
    previousObservedAt: 4000,
    prevMsgCount: 4,
    nextMsgCount: 5,
    prevUpdatedAt: 4800,
    nextUpdatedAt: 5300,
  }), true);

  // Genuine post-read count advance when previous catalog was already observed at >= readAt -> clears guard!
  assert.equal(shouldClearOptimisticReadOnCatalogAdvance({
    guard,
    fetchStartedAt: 5600,
    inFlightSync: false,
    previousObservedAt: 5100,
    prevMsgCount: 5,
    nextMsgCount: 6,
    prevUpdatedAt: Number.NaN,
    nextUpdatedAt: Number.NaN,
  }), true);
});

test('sidebar clears unread immediately on session click and selection transitions, and reconciles polls', () => {
  const nav = readFileSync(new URL('../components/session-sidebar/SessionSidebarItemHelpers.tsx', import.meta.url), 'utf8');
  const pinAndRead = readFileSync(new URL('../components/session-sidebar/useSessionSidebarPinAndRead.ts', import.meta.url), 'utf8');
  const side = readFileSync(new URL('../components/SessionSidebar.tsx', import.meta.url), 'utf8');
  const composerCss = readFileSync(new URL('../app/composer.css', import.meta.url), 'utf8');

  // Click path invokes onImmediateMarkRead BEFORE selectWhenSessionViewReady / onSelectSession
  const clickStart = nav.indexOf('const handleSelectSessionFromList = useCallback(');
  assert.ok(clickStart >= 0);
  const clickChunk = nav.slice(clickStart, clickStart + 900);
  const immediatePos = clickChunk.indexOf('onImmediateMarkRead?.(s)');
  const readyWaitPos = clickChunk.indexOf('selectWhenSessionViewReady(');
  assert.ok(immediatePos > 0 && readyWaitPos > immediatePos, 'onImmediateMarkRead must fire synchronously before selectWhenSessionViewReady');

  // Selection transition clears unread immediately when visible without clearing on initial mount
  assert.match(pinAndRead, /prevSelectedSessionIdRef\.current = selectedSessionId/);
  assert.match(pinAndRead, /recordOptimisticRead\(optimisticReadGuardRef\.current,\s*frozenIds,\s*readStamp\)/);
  assert.match(pinAndRead, /settleOptimisticRead\(optimisticReadGuardRef\.current,\s*\[id\],\s*Date\.now\(\),\s*expectedReadAt\)/);
  assert.match(pinAndRead, /pendingCodexReadResyncRef\.current\.set\(id/);
  assert.match(pinAndRead, /clearOptimisticRead\(optimisticReadGuardRef\.current,\s*newlyUnread\)/);
  assert.match(pinAndRead, /settleOptimisticRead\(optimisticReadGuardRef\.current,\s*newlyRead,\s*stamp,\s*stamp\)/);
  assert.match(pinAndRead, /PENDING_EXPLICIT_ACK_TTL_MS = 20_000/);
  assert.match(pinAndRead, /pendingExplicitAckRef\.current\.set\(id,\s*\{\s*queuedAt:\s*Date\.now\(\),\s*generation:\s*unreadGeneration\(id\)/);
  assert.match(pinAndRead, /runningSet\.has\(id\)/);
  assert.match(pinAndRead, /!isCurrentUnreadGeneration\(id,\s*entry\.generation\)/);
  assert.match(pinAndRead, /window\.addEventListener\("pi-web-project-status",\s*onProjectStatus\)/);
  assert.match(pinAndRead, /markProjectCompletionRead\(id\)/);

  // Both /api/sessions loadSessions and /api/agent/running accept reconcile stale server unread,
  // BroadcastChannel preserves pollStartedAt, and Recents click clears cross-project subagents.
  assert.ok(side.includes('onImmediateMarkRead: handleImmediateSelectRead'));
  assert.ok((side.match(/reconcileServerUnreadWithOptimisticReads\(/g) || []).length >= 2);
  assert.ok(side.includes('shouldClearOptimisticReadOnCatalogAdvance('));
  assert.match(side, /startedAt:\s*snapshotStartedAt \?\? Date\.now\(\)/);
  assert.match(side, /event\.data\.startedAt \?\? event\.data\.at/);
  assert.match(side, /candidate\.relation\.parentSessionId === session\.id/);

  // Bottom bar CSS polish: shrinkable detail, no dead :has(+ .extension-status-line), widgets+runtime divider parity.
  assert.match(composerCss, /\.composer-status-detail\s*\{[^}]*flex-shrink:\s*1;[^}]*min-width:\s*0;/);
  assert.doesNotMatch(composerCss, /:has\(\+ \.extension-status-line\)/);
  assert.match(composerCss, /\.extension-status-shelf\.has-widgets\.has-runtime-status \.extension-widget-triggers\s*\{[^}]*max-width:\s*70%;[^}]*border-right:\s*1px solid var\(--border\);/);
});
