import assert from 'node:assert/strict';
import {startNativeInputServer,runBrowserTest} from './fixtures/native-input-browser.mjs';
let writes=0;
const server=await startNativeInputServer(async req=>{if(req.method!=="GET"&&req.method!=="HEAD") writes++;return false;});
try{await runBrowserTest({baseUrl:server.baseUrl,viewport:{width:390,height:844},testFn:async page=>{
 await page.evaluate(()=>{window.__NATIVE_INPUT_API__.setMode('composer');window.__NATIVE_INPUT_API__.setDraftKey('synthetic-image-paste');});
 await page.locator('textarea.chat-input-textarea').waitFor();
 const paste=()=>page.evaluate(()=>{const raw=atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=');const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));const data=new DataTransfer();data.items.add(new File([bytes],'fixture.png',{type:'image/png'}));document.querySelector('textarea.chat-input-textarea').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));});
 await paste();await page.waitForFunction(()=>document.querySelectorAll('[data-pi-native-image-owner="true"]').length===1);assert.equal(await page.locator('[data-pi-native-image-owner="true"]').count(),1);
 await paste();await page.waitForFunction(()=>document.querySelectorAll('[data-pi-native-image-owner="true"]').length===2);assert.equal(await page.locator('[data-pi-native-image-owner="true"]').count(),2);
 assert.equal(writes,0);
 console.log(JSON.stringify({status:'passed',scope:'synthetic-clipboard-event',firstPaste:1,separatePastes:2,networkWrites:0}));
}});}finally{server.server.closeAllConnections();await server.close();}
