const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('thinking persistence has a single native owner and no simulated menu clicks',()=>{
 const scheduler=read('lib/enhancements-runtime/composer-and-chat.ts');
 const registry=read('lib/enhancements-runtime/registry-and-sidebar.ts');
 assert.doesNotMatch(scheduler,/autoRestoreThinkingLevel|findThinkingButton|thinkingIntervalId|pi-enh-thinking-silent/);
 assert.match(registry,/pi:thinking-persistence-change/);
 const selector=read('components/ThinkingSelector.tsx');
 assert.match(selector,/onSelect\?\.\(level\)/);
});
