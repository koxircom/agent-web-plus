import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const css=readFileSync(new URL('../app/enhancements.css',import.meta.url),'utf8');
const nativePopover=readFileSync(new URL('./NativeSessionTagsPopover.tsx',import.meta.url),'utf8');
const registryHelpers=readFileSync(new URL('../lib/native-registry-helpers-engine.ts',import.meta.url),'utf8');
test('tag submenu has content-sized list with only viewport overflow',()=>{
 const list=css.match(/\.pi-enh-tags-list\s*\{([^}]+)\}/)?.[1];
 assert(list);assert.doesNotMatch(list,/max-height:\s*180px/);assert.match(list,/min-height:\s*0/);assert.match(list,/overflow-y:\s*auto/);
 assert.match(css,/\.pi-enh-session-tags-popover\s*\{[^}]*max-height:\s*calc\(100dvh - 16px\)/);
 assert.match(css,/\.pi-enh-tag-option\s*\{[^}]*flex-shrink:\s*0/);
});
test('popover measures actual height and clamps against visual viewport',()=>{
 assert.doesNotMatch(nativePopover,/const pHeight = 260/);
 assert.match(nativePopover,/popoverRef\.current\.offsetHeight/);
 assert.match(nativePopover,/popoverRef\.current\.offsetWidth/);
 assert.match(nativePopover,/window\.visualViewport/);
 assert.match(nativePopover,/computeTagsPopoverPosition\(/);
 assert.match(nativePopover,/window\.addEventListener\("resize", reposition\)/);
 assert.match(nativePopover,/window\.removeEventListener\("resize", reposition\)/);
 for(const type of ['resize','scroll']){
  assert(nativePopover.includes(`window.visualViewport?.addEventListener("${type}", reposition)`));
  assert(nativePopover.includes(`window.visualViewport?.removeEventListener("${type}", reposition)`));
 }
 assert.match(registryHelpers,/const openNative = win\?\.__PI_ENH_OPEN_NATIVE_SESSION_TAGS_POPOVER__/);
 assert.match(registryHelpers,/openNative\(\{[\s\S]*?triggerRect: triggerRect \|\| null/);
});
