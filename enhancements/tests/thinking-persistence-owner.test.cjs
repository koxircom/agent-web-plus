const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('thinking persistence has a single native owner and no simulated menu clicks',()=>{
 const scheduler=read('lib/enhancements-runtime/core-lifecycle.ts')+'\n'+read('lib/enhancements-runtime/session-and-cache.ts');
 const prefsStore=read('lib/enhancement-preferences-store.ts');
 assert.doesNotMatch(scheduler,/autoRestoreThinkingLevel|findThinkingButton|thinkingIntervalId|pi-enh-thinking-silent/);
 assert.match(prefsStore,/pi:thinking-persistence-change/);
 const selector=read('components/ThinkingSelector.tsx');
 assert.match(selector,/onSelect\?\.\(level\)/);
});
