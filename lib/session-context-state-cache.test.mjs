import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import ts from 'typescript';
const text=fs.readFileSync(new URL('../enhancements/modules/03-session-cache-and-sync-engine.js',import.meta.url),'utf8');
const source=ts.createSourceFile('enhancement.js',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);let callback;function walk(n){if(ts.isFunctionDeclaration(n)&&n.name?.text==='hasAuthoritativeContextState')callback=n.getText(source);ts.forEachChild(n,walk)}walk(source);assert.ok(callback);
const hasState=new Function(`${callback};return hasAuthoritativeContextState`)();
test('idle cache shortcuts require authoritative context or a confirmed absent runtime',()=>{
 for(const value of [undefined,null,{running:false},{running:false,state:{}},{runtimeAlive:true,state:{}}])assert.equal(hasState(value),false);
 for(const value of [{runtimeAlive:false},{runtimeAlive:true,state:{contextUsage:null}},{runtimeAlive:true,state:{contextUsage:{tokens:20,contextWindow:100}}}])assert.equal(hasState(value),true);
});
