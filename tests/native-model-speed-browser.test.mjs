import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {build} from 'esbuild';
import path from 'node:path';

const source = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {MessageView, LiveTurnSpeedBadge} from './components/MessageView';
import {I18nProvider} from './hooks/useI18n';
import {splitAssistantDisplayRuns} from './lib/enhancement-chat-bridge';
const root=createRoot(document.getElementById('root'));
const initial={role:'assistant',provider:'pi',model:'fixture',timestamp:1700000000000,completedAt:1700000010000,usage:{output:120},content:[{type:'text',text:'first'},{type:'thinking',thinking:'thinking'},{type:'text',text:'last'}]};
const display=splitAssistantDisplayRuns(initial)[0].message;
if(display.usage!==undefined)throw Error('fixture must be a split segment');
window.mountFixture=(sid,output,isStreaming=false,turnSpeed=null)=>{const source={...initial,usage:{output}};root.render(<I18nProvider><MessageView message={display} speedSourceMessage={source} turnSpeed={turnSpeed} sessionId={sid} entryId="same-entry" executionEngine="pi" isStreaming={isStreaming}/></I18nProvider>)};
window.mountWithoutIdentity=()=>root.render(<I18nProvider><MessageView message={display} speedSourceMessage={initial} executionEngine="pi"/></I18nProvider>);
window.mountLiveBar=(speed)=>root.render(<I18nProvider><LiveTurnSpeedBadge speed={speed}/></I18nProvider>);
`;

test('native speed renders split entries, turn weighted averages, live streaming updates, and preference toggles',async()=>{
 const compiled=await build({stdin:{contents:source,resolveDir:process.cwd(),sourcefile:'speed-fixture.tsx',loader:'tsx'},write:false,bundle:true,platform:'browser',format:'iife',jsx:'automatic',alias:{'@':process.cwd()},nodePaths:[path.join(process.cwd(),'node_modules')],loader:{'.css':'empty','.module.css':'empty'},logLevel:'silent'});
 const browser=await chromium.launch({headless:true,args:['--no-sandbox']});try{
  for(const width of [320,390,1280]){const page=await browser.newPage({viewport:{width,height:800}}),errors=[];page.on('pageerror',e=>errors.push(e.name));
   await page.setContent('<div id="root"></div>');await page.addScriptTag({content:compiled.outputFiles[0].text});
   await page.evaluate(()=>{window.__enabled=true;window.__PI_ENH_IS_PLUGIN_ENABLED__=()=>window.__enabled;window.__PI_ENH_GET_SESSION_STEP_SPEED__=()=>{throw Error('legacy producer must not be read')};window.mountFixture('pi:a',120)});
   const badge=page.locator('[data-pi-native-model-speed]');await badge.waitFor();assert.equal(await badge.innerText(),'12.0 t/s');
   await page.evaluate(()=>window.mountFixture('pi:a',250));await page.waitForFunction(()=>document.querySelector('[data-pi-native-model-speed]')?.textContent==='25.0 t/s');assert.equal(await badge.count(),1);
   await page.evaluate(()=>{window.__enabled=false;window.dispatchEvent(new Event('pi:native-model-speed-change'))});await badge.waitFor({state:'detached'});
   await page.evaluate(()=>{window.__enabled=true;window.dispatchEvent(new Event('pi:native-model-speed-change'))});await badge.waitFor();assert.equal(await badge.innerText(),'25.0 t/s');
   await page.evaluate(()=>window.mountFixture('pi:b',300));await page.waitForFunction(()=>document.querySelector('[data-pi-native-model-speed]')?.textContent==='30.0 t/s');
   await page.evaluate(()=>window.mountWithoutIdentity());await badge.waitFor({state:'detached'});assert.equal(await page.locator('[data-pi-native-model-speed-host]').count(),1);
   await page.evaluate(()=>window.mountFixture('pi:b',300,true));await page.waitForFunction(()=>!document.querySelector('[data-pi-native-model-speed-host]'));
   await page.evaluate(()=>window.mountFixture('pi:b',300,true,{tps:42.5,output:425,durationMs:10000,stepCount:5,live:true,estimated:true}));
   await badge.waitFor();
   assert.equal(await badge.innerText(),'42.5 t/s');
   assert.equal(await badge.getAttribute('data-live'),'true');
   assert.equal(await badge.getAttribute('data-step-count'),'5');
   await page.evaluate(()=>window.mountFixture('pi:b',300,false,{tps:38.9,output:1750,durationMs:45000,stepCount:17,live:false}));
   await page.waitForFunction(()=>document.querySelector('[data-pi-native-model-speed]')?.textContent==='38.9 t/s');
   assert.equal(await badge.getAttribute('data-live'),'false');
   assert.equal(await badge.getAttribute('data-step-count'),'17');
   assert.match((await badge.getAttribute('title'))||'',/整轮加权平均速度/);
   await page.evaluate(()=>window.mountLiveBar({tps:41.2,output:824,durationMs:20000,stepCount:8,live:true}));
   const liveBarBadge=page.locator('[data-pi-native-live-turn-speed="true"]');
   await liveBarBadge.waitFor();
   assert.equal(await liveBarBadge.innerText(),'41.2 t/s');
   assert.equal(await liveBarBadge.getAttribute('data-step-count'),'8');
   assert.deepEqual(errors,[]);await page.close();
  }
 }finally{await browser.close()}
});
