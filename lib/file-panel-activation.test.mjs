import assert from 'node:assert/strict';
import test from 'node:test';
import { createFilePanelActivation } from './file-panel-activation.ts';
import { readSessionFilePanelState, saveSessionFilePanelState, SESSION_FILE_PANEL_KEY } from './file-panel-state.ts';
function harness() {
  let selected=false;
  const button={},other={};const event={eventPhase:3,isTrusted:true};
  const core=createFilePanelActivation({hasSelection:()=>selected});
  const down=(id=1,type='touch',target=button,primary=true)=>core.pointerDown(id,type,target,10,10,primary,0);
  const up=(id=1,target=button)=>core.pointerUp(id,target);
  const click=(target=button,trusted=true,detail=1)=>core.click(target,trusted,detail,event);
  return {core,button,other,event,down,up,click,select(value){selected=value;core.selectionChanged()}};
}
test('a genuine complete single-contact activation is accepted exactly once',()=>{const h=harness();h.down();h.up();h.click();assert(h.core.consume());assert(!h.core.consume())});
test('trusted compatibility click without an owned contact cannot open a panel',()=>{const h=harness();h.click();assert(!h.core.consume());h.click();assert(!h.core.consume())});
test('programmatic click cannot turn a valid pointer sequence into an opening',()=>{const h=harness();h.down();h.up();h.click(h.button,false);assert(!h.core.consume())});
test('native cancellation invalidates all later clicks, without changing visible panel state',()=>{const h=harness();h.down();h.core.pointerCancel(1);h.up();h.click();assert(!h.core.consume())});
test('three contacts remain contaminated through staggered release and repeated compatibility clicks',()=>{const h=harness();h.down();h.down(2,'touch',h.button,false);h.down(3,'touch',h.button,false);h.up(1);h.up(3);h.up(2);h.click();assert(!h.core.consume());h.click();assert(!h.core.consume());h.down(4);h.up(4);h.click();assert(h.core.consume())});
test('new primary contact recovers after Android consumes old system-gesture releases',()=>{const h=harness();h.down();h.down(2,'touch',h.button,false);h.down(7);h.up(7);h.click();assert(h.core.consume())});
test('selectionchange-only handle movement poisons the contact even after range collapses',()=>{const h=harness();h.down();h.select(true);h.select(false);h.up();h.click();assert(!h.core.consume())});
test('a pre-existing noncollapsed selection cannot open through a file click',()=>{const h=harness();h.select(true);h.down();h.select(false);h.up();h.click();assert(!h.core.consume());h.down();h.up();h.click();assert(h.core.consume())});
test('context menu / native long press never commits a file click',()=>{const h=harness();h.down();h.core.contextMenu();h.up();h.click();assert(!h.core.consume())});
test('drag and retargeted release do not count as clicking a file control',()=>{const h=harness();h.down();h.core.pointerMove(1,45,10);h.up();h.click();assert(!h.core.consume());h.down();h.up(1,h.other);h.click();assert(!h.core.consume())});
test('explicit desktop mouse activation remains available after contaminated touch',()=>{const h=harness();h.down();h.down(2,'touch',h.button,false);h.down(9,'mouse');h.up(9);h.click();assert(h.core.consume())});
test('Enter and Space preserve native keyboard activation without trusting .click()',()=>{for(const key of ['Enter',' ']){const h=harness();h.down();h.down(2,'touch',h.button,false);h.core.keyboardDown(h.button,true,key);h.click(h.button,true,0);assert(h.core.consume());h.click(h.button,false,0);assert(!h.core.consume())}});
test('authorization spans native capture/bubble microtask checkpoints, but not completed dispatch',async()=>{const h=harness();h.down();h.up();h.event.eventPhase=1;h.click();await Promise.resolve();h.event.eventPhase=3;assert(h.core.consume());h.down();h.up();h.click();h.event.eventPhase=0;assert(!h.core.consume())});
test('blur/unmount reset leaves no pending authorization or contacts',()=>{const h=harness();h.down();h.up();h.click();h.core.reset();assert(!h.core.consume());h.click();assert(!h.core.consume())});
test('panel preferences retain the established key, preserve other sessions and skip no-op writes',()=>{let content=JSON.stringify({other:true}),writes=0;const storage={getItem:key=>{assert.equal(key,SESSION_FILE_PANEL_KEY);return content},setItem:(key,value)=>{assert.equal(key,SESSION_FILE_PANEL_KEY);content=value;writes++}};assert(readSessionFilePanelState(storage,'other'));saveSessionFilePanelState(storage,'current',true);assert.deepEqual(JSON.parse(content),{other:true,current:true});saveSessionFilePanelState(storage,'current',true);assert.equal(writes,1);storage.getItem=()=>'{invalid';assert.equal(readSessionFilePanelState(storage,'other'),false)});

test('unrelated selection outside an explicit UI button allows opening file/terminal panel while inline link stays blocked', () => {
  const chromeBtn = { kind: 'button' };
  const inlineLink = { kind: 'link' };
  const event = { eventPhase: 3, isTrusted: true };
  const core = createFilePanelActivation({
    hasSelection: (target) => target !== chromeBtn,
  });
  core.pointerDown(1, 'mouse', inlineLink, 10, 10, true, 0);
  core.pointerUp(1, inlineLink);
  core.click(inlineLink, true, 1, event);
  assert.equal(core.consume(), false);

  core.pointerDown(2, 'mouse', chromeBtn, 20, 20, true, 0);
  core.pointerUp(2, chromeBtn);
  core.click(chromeBtn, true, 1, event);
  assert.equal(core.consume(), true);
});
