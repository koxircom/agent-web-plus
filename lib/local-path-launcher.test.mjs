import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { extractLocalLauncherPath, localPathPreviewTarget } from './local-path-launcher.ts';

const source=fs.readFileSync(new URL('../tests/fixtures/lock-runtime/scripts/enhancements/modules/06-chat-view-and-tool-cards.js',import.meta.url),'utf8');
const ast=ts.createSourceFile('old.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
let declaration;
function visit(n){if(ts.isFunctionDeclaration(n)&&n.name?.text==='extractLocalPath')declaration=n.getText(ast);ts.forEachChild(n,visit)}
visit(ast);assert.ok(declaration);
const old=vm.runInNewContext(`${declaration};extractLocalPath`);

test('native path recognition preserves the legacy accepted and rejected inputs',()=>{
 for(const path of ['/home/koxir/Work/a b.md','/workspace/work/a.ts','file:///home/me/a%20b.txt','C:\\Users\\me\\a.txt','C:/workspace/a.txt','file:///C:/a%20b.txt','\\\\server\\share\\a.txt','//server/share/a.txt','relative/file.txt','https://host/a','/proc/secret','/home/a\nline', '/home/'+ 'a'.repeat(260), '', null, '“/home/me/x”']) {
  assert.equal(extractLocalLauncherPath(path),old(path),`parity for ${String(path).slice(0,60)}`);
 }
});
test('preview preserves the prior Windows mapping and Linux absolute path',()=>{
 assert.deepEqual(localPathPreviewTarget('C:\\Pi\\work\\a.md'),{filePath:'/workspace/work/a.md',fileName:'a.md',cwd:'/workspace/work'});
 assert.deepEqual(localPathPreviewTarget('D:\\workspace\\odoo\\a.py'),{filePath:'/workspace/odoo/a.py',fileName:'a.py',cwd:'/workspace/work'});
 assert.deepEqual(localPathPreviewTarget('C:\\other\\a.txt'),{filePath:'/workspace/work/a.txt',fileName:'a.txt',cwd:'/workspace/work'});
 assert.deepEqual(localPathPreviewTarget('/home/koxir/Work/a.md'),{filePath:'/home/koxir/Work/a.md',fileName:'a.md',cwd:undefined});
});

test('many message owners share a single preference listener and detach it on unmount',async()=>{
 const listeners=new Map(),added=[],removed=[];
 globalThis.window={addEventListener:(name,fn)=>{added.push(name);listeners.set(name,fn)},removeEventListener:(name)=>{removed.push(name);listeners.delete(name)}};
 try{
  const {subscribeLocalPathLauncher}=await import('./local-path-launcher.ts');let a=0,b=0;
  const dropA=subscribeLocalPathLauncher(()=>a++),dropB=subscribeLocalPathLauncher(()=>b++);
  assert.equal(added.length,2);listeners.get('pi:local-path-preferences-change')();assert.deepEqual([a,b],[1,1]);
  dropA();assert.equal(removed.length,0);listeners.get('storage')({key:'pi-enh-settings-v1'});assert.deepEqual([a,b],[1,2]);
  dropB();assert.equal(removed.length,2);assert.equal(listeners.size,0);
 }finally{delete globalThis.window}
});
