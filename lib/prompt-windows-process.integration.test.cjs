if(process.platform !== 'win32' || !process.env.AWP_TEST_STORE_BUNDLE) {
 require('node:test')('isolated Windows bundle required',{skip:true},()=>{}); return;
}
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const Module=require('node:module'),load=Module._load;Module._load=function(id,...args){if(id==='@earendil-works/pi-coding-agent')return {getAgentDir(){throw Error('SDK real home must not be read')}};return load.call(this,id,...args)};
const {createPromptDeliveryStore}=require(process.env.AWP_TEST_STORE_BUNDLE || (()=>{throw Error('Set AWP_TEST_STORE_BUNDLE to an isolated bundled prompt-delivery.ts fixture')})());
const [mode,root,id]=process.argv.slice(2),command={type:'prompt',message:'process fixture'};
if(mode==='worker'){
const s=createPromptDeliveryStore(root);Promise.resolve().then(()=>s.run('parallel',id,command,async()=>{fs.appendFileSync(path.join(root,'effects'),'one\n');await new Promise(r=>setTimeout(r,250));})).then(()=>process.exit(0),e=>{console.error(e.message);process.exit(2)});
}else if(mode==='crash'){
const s=createPromptDeliveryStore(root);s.run('crash',id,command,async()=>{const fd=fs.openSync(path.join(root,'effects'),'a');fs.writeSync(fd,'one\n');fs.fsyncSync(fd);fs.closeSync(fd);process.exit(77)});
}else{
(async()=>{const root=path.join(process.env.AWP_TEST_OUTPUT || __dirname,'process-'+Date.now());fs.mkdirSync(root);const id=crypto.randomUUID();
const launch=(mode,id)=>new Promise((resolve,reject)=>{const p=cp.spawn(process.execPath,[__filename,mode,root,id],{windowsHide:true,stdio:['ignore','pipe','pipe']});let out='';p.stderr.on('data',x=>out+=x);p.on('error',reject);p.on('exit',code=>resolve({code,out}))});
const results=await Promise.all([launch('worker',id),launch('worker',id)]);assert.equal(fs.readFileSync(path.join(root,'effects'),'utf8'),'one\n');assert(results.some(x=>x.code===0));const s=createPromptDeliveryStore(root);await s.run('parallel',id,command,async()=>assert.fail('duplicate'));assert.equal(fs.readFileSync(path.join(root,'effects'),'utf8'),'one\n');
const crashId=crypto.randomUUID(),crash=await launch('crash',crashId);assert.equal(crash.code,77);assert.equal(s.receipt('crash',crashId).status,'pending');await s.run('crash',crashId,command,async()=>assert.fail('replayed crash'));assert.equal(fs.readFileSync(path.join(root,'effects'),'utf8'),'one\none\n');
const result={platform:process.platform,node:process.version,root,competingProcesses:results.map(x=>x.code),externalEffects:2,duplicateRetries:0,crashReceipt:'pending'};fs.writeFileSync(path.join(process.env.AWP_TEST_OUTPUT || __dirname,'PROCESS-RESULT.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));})().catch(e=>{console.error(e);process.exitCode=1});
}
