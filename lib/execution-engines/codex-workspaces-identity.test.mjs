import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const file=ts.createSourceFile('codex-workspaces.ts',fs.readFileSync(new URL('./codex-workspaces.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true);
const fn=file.statements.find(x=>ts.isFunctionDeclaration(x)&&x.name?.text==='fetchCodexWorktrees').getText(file).replace('export ','');
const js=ts.transpileModule(fn,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
class BridgeError extends Error {constructor(message,status,code){super(message);this.status=status;this.code=code}}
function make({resolveError=null,identities=['same','same']}={}){
 const calls=[];let reads=0;
 const fn=new Function('codexBridgeJson','codexBridgeConnectionIdentity','codexConnectionIdentity','codexProjectKey','CodexBridgeError',`${js};return fetchCodexWorktrees`)(
  async (path,body,opts)=>{calls.push({path,body,opts});if(path==='/api/projects/resolve'){if(resolveError)throw resolveError;return {projectKey:'work'}}return {projectRoot:'/work/repo',projectKey:'codex:/work/repo',isGit:true,worktrees:[]}},
  async()=>identities[Math.min(reads++,identities.length-1)],async()=>identities[Math.min(reads++,identities.length-1)],root=>'codex:'+root,BridgeError);
 return {fn,calls};
}
test('worktree metadata and workspace key come from the same connection identity',async()=>{
 const h=make();const result=await h.fn('/work/tree','connection-a');
 assert.equal(result.projectKey,'codex:/work/repo');assert.equal(result.codexWorkspaceKey,'work');
 assert.equal(h.calls.length,2);assert(h.calls.every(x=>x.opts.connectionId==='connection-a'&&x.opts.connectionIdentity==='same'));
});
test('old bridge without resolve keeps the original worktree response without guessing',async()=>{
 const h=make({resolveError:new BridgeError('missing',404)});const result=await h.fn('/work/tree');
 assert.equal(result.projectKey,'codex:/work/repo');assert.equal(result.codexWorkspaceKey,undefined);
});
test('connection replacement and operational failures do not combine worktree identities',async()=>{
 await assert.rejects(()=>make({identities:['old','new']}).fn('/work/tree','connection-a'),e=>e.code==='codex_session_refresh');
 await assert.rejects(()=>make({resolveError:new BridgeError('unavailable',503)}).fn('/work/tree'),e=>e.status===503);
});
