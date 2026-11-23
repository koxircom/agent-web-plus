import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {createJiti} from 'jiti';

const {isTrustedLocalCodexLauncher,localCodexPython,localCodexEnvironment,existingLocalCodexGateway,createLocalCodexSupervisor,startLocalCodexSupervisor,stopLocalCodexSupervisor}=await createJiti(import.meta.url).import('./local-codex-supervisor.ts');
function child(){const c=new EventEmitter();c.exitCode=null;c.signalCode=null;c.kill=signal=>{c.signalCode=signal;queueMicrotask(()=>c.emit('close',null,signal));return true};return c}

test('launcher directory and file must be owned, private and not symlinks',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'awp-local-codex-'));fs.chmodSync(root,0o700);t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const p=path.join(root,'start_gateway.py');fs.writeFileSync(p,'# fixture\n',{mode:0o600});assert.equal(isTrustedLocalCodexLauncher(root,process.getuid()),true);
  fs.chmodSync(root,0o755);assert.equal(isTrustedLocalCodexLauncher(root,process.getuid()),false);fs.chmodSync(root,0o700);
  fs.chmodSync(p,0o666);assert.equal(isTrustedLocalCodexLauncher(root,process.getuid()),false);fs.unlinkSync(p);fs.symlinkSync('/dev/null',p);assert.equal(isTrustedLocalCodexLauncher(root,process.getuid()),false);
});

test('gateway autostart is disabled unless explicitly enabled',async()=>{
  const old=process.env.PI_WEB_LOCAL_CODEX_AUTOSTART;delete process.env.PI_WEB_LOCAL_CODEX_AUTOSTART;
  try{startLocalCodexSupervisor();await stopLocalCodexSupervisor()}finally{if(old===undefined)delete process.env.PI_WEB_LOCAL_CODEX_AUTOSTART;else process.env.PI_WEB_LOCAL_CODEX_AUTOSTART=old}
});

test('private portable Python is preferred; unsafe paths fall back',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'awp-python-'));fs.chmodSync(root,0o700);t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const runtime=path.join(root,'python-3.11.2'),bin=path.join(runtime,'bin'),python=path.join(bin,'python3.11');fs.mkdirSync(runtime,{mode:0o700});fs.mkdirSync(bin,{mode:0o700});fs.mkdirSync(path.join(runtime,'lib'),{mode:0o700});fs.writeFileSync(python,'fixture',{mode:0o755});
  assert.equal(localCodexPython(root,process.getuid()),python);fs.chmodSync(bin,0o755);assert.equal(localCodexPython(root,process.getuid()),'/usr/bin/python3');
});

test('portable launcher receives its private libraries and trusted CA without app secrets',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'awp-python-env-'));fs.chmodSync(root,0o700);t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const runtime=path.join(root,'python-3.11.2'),bin=path.join(runtime,'bin'),lib=path.join(runtime,'lib'),certs=path.join(root,'certs'),python=path.join(bin,'python3.11');fs.mkdirSync(runtime,{mode:0o700});fs.mkdirSync(bin,{mode:0o700});fs.mkdirSync(lib,{mode:0o700});fs.mkdirSync(certs,{mode:0o700});fs.writeFileSync(python,'fixture',{mode:0o755});fs.writeFileSync(path.join(certs,'ca-certificates.crt'),'fixture',{mode:0o600});
  const env=localCodexEnvironment(root,python,process.getuid(),{HOME:'/root',PI_WEB_PASSWORD:'synthetic-sensitive'});
  assert.equal(env.PYTHONHOME,runtime);assert.equal(env.LD_LIBRARY_PATH,lib);assert.equal(env.SSL_CERT_FILE,path.join(certs,'ca-certificates.crt'));assert.equal(env.PI_WEB_PASSWORD,undefined);
  assert.equal(localCodexEnvironment(root,python,process.getuid(),{SSL_CERT_FILE:'/explicit/ca'}).SSL_CERT_FILE,'/explicit/ca');fs.chmodSync(certs,0o755);assert.equal(localCodexEnvironment(root,python,process.getuid(),{}).SSL_CERT_FILE,undefined);
});

test('existing gateway identity requires the same live process and start tick',t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'awp-gateway-id-'));fs.chmodSync(base,0o700);t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const identity=path.join(base,'identity'),proc=path.join(base,'proc'),pid=path.join(proc,'42');fs.mkdirSync(identity,{mode:0o700});fs.mkdirSync(proc);fs.mkdirSync(pid);
  fs.writeFileSync(path.join(identity,'gateway.identity.json'),JSON.stringify({pid:42,startTick:'123'}),{mode:0o600});const fields=Array(20).fill('0');fields[0]='S';fields[19]='123';fs.writeFileSync(path.join(pid,'stat'),'42 (python) '+fields.join(' '));fs.writeFileSync(path.join(pid,'cmdline'),'/usr/bin/python3\0/private/codex/start_gateway.py\0');
  assert.equal(existingLocalCodexGateway('/private/codex',process.getuid(),identity,proc),true);fields[19]='124';fs.writeFileSync(path.join(pid,'stat'),'42 (python) '+fields.join(' '));assert.equal(existingLocalCodexGateway('/private/codex',process.getuid(),identity,proc),false);
});

test('an existing gateway is left alone and supervised startup resumes after it ends',async()=>{
  let existing=true;const children=[],calls=[];const supervisor=createLocalCodexSupervisor('/private/codex',{existingCheckMs:100,existingGateway:()=>existing,log:()=>{},spawnProcess:(command,args,options)=>{const c=child();children.push(c);calls.push({command,args,options});return c}});
  try{supervisor.start();await delay(120);assert.equal(calls.length,0);existing=false;await delay(130);assert.equal(calls.length,1);await supervisor.stop();assert.equal(children[0].signalCode,'SIGTERM')}finally{await supervisor.stop()}
});

test('gateway starts once, restarts with bounded delay and stops without leaking app credentials',async()=>{
  const previous=process.env.PI_WEB_PASSWORD;process.env.PI_WEB_PASSWORD='synthetic-sensitive';const children=[],calls=[];
  const supervisor=createLocalCodexSupervisor('/private/codex',{retryBaseMs:100,retryMaxMs:100,log:()=>{},spawnProcess:(command,args,options)=>{const c=child();children.push(c);calls.push({command,args,options});return c}});
  try{supervisor.start();supervisor.start();assert.equal(calls.length,1);assert.equal(calls[0].command,'/usr/bin/python3');assert.deepEqual(calls[0].args,['/private/codex/start_gateway.py']);assert.equal(calls[0].options.shell,false);assert.equal(calls[0].options.env.PI_WEB_PASSWORD,undefined);
    children[0].exitCode=1;children[0].emit('error',new Error('fixture'));children[0].emit('close',1,null);await delay(140);assert.equal(calls.length,2);
    await supervisor.stop();await delay(130);assert.equal(calls.length,2);assert.equal(children[1].signalCode,'SIGTERM');
  }finally{await supervisor.stop();if(previous===undefined)delete process.env.PI_WEB_PASSWORD;else process.env.PI_WEB_PASSWORD=previous}
});

test('unexpected exits record only process outcome and never error contents',async()=>{
  const children=[],logs=[];
  const supervisor=createLocalCodexSupervisor('/private/codex',{retryBaseMs:100,retryMaxMs:100,existingGateway:()=>false,log:s=>logs.push(s),spawnProcess:()=>{const c=child();children.push(c);return c}});
  try{
    supervisor.start();children[0].emit('close',null,'SIGTERM');await delay(130);
    assert.match(logs[0],/exit_code=none, signal=SIGTERM, age_ms=\d+/);
    children[1].emit('error',new Error('synthetic-sensitive'));children[1].emit('close',1,null);await delay(130);
    assert.equal(logs.length,2);assert.match(logs[1],/spawn_error/);assert(!logs.join('\n').includes('synthetic-sensitive'));
  }finally{await supervisor.stop()}
});
