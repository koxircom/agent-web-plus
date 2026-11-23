import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const code=ts.transpileModule(fs.readFileSync(new URL('./WorkgroupHandoffReviews.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
function render(states,props={sessionId:'synthetic',isStreaming:false,queueCount:0}){
 let i=0;const exports={};vm.runInNewContext(code,{exports,require:(name)=>name==='react'?{useState:()=>[states[i++],()=>{}],useEffect:()=>{}}:name==='react/jsx-runtime'?ReactJsx:assert.fail(name)});
 return renderToStaticMarkup(React.createElement(exports.WorkgroupHandoffReviews,props));
}
import * as ReactJsx from 'react/jsx-runtime';
test('unsupported Windows handoff is silent without hiding real connection errors',()=>{
 assert.equal(render([[],false,true]),'');
 assert.equal(render([[],false,false]),'');
 assert.match(render([[],true,false]),/role="status"/);
});
test('active runs never show stale handoff state',()=>{assert.equal(render([[],true,false],{sessionId:'synthetic',isStreaming:true,queueCount:0}),'');});

test('supported Linux handoff retains review-only status and target inspection',()=>{
 const html=render([[{operationId:'synthetic-op',targetSessionId:'synthetic-target',state:'unconfirmed'}],false,false,null,false,false,false]);
 assert.match(html,/role="status"/);
 assert.match(html,/任务接力状态待核对/);
 assert.match(html,/查看可能的被控会话/);
 assert.match(html,/不能证明任务已执行/);
});