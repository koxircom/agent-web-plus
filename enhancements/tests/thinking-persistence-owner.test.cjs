const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('thinking persistence has a single native owner and no simulated menu clicks',()=>{
 const scheduler=read('enhancements/modules/07-kernel-scheduler-and-observers.js');
 const registry=read('enhancements/modules/02-plugin-registry-and-settings-schema.js');
 assert.doesNotMatch(scheduler,/autoRestoreThinkingLevel|findThinkingButton|thinkingIntervalId|pi-enh-thinking-silent/);
 assert.match(registry,/pi:thinking-persistence-change/);
 const selector=read('components/ThinkingSelector.tsx');
 assert.match(selector,/onSelect\?\.\(level\)/);
});
