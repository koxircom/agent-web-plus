import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Script} from 'node:vm';
import ts from 'typescript';
const text=fs.readFileSync(new URL('./DirectoryPicker.tsx',import.meta.url),'utf8');
const source=ts.createSourceFile('DirectoryPicker.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function declaration(name){let found;function visit(n){if(ts.isVariableDeclaration(n)&&n.name.getText(source)===name)found=n;ts.forEachChild(n,visit);}visit(source);assert(found);return found;}
function fixture(){const pending=[],state={path:'old',input:'old',loading:false,error:null},revision={current:0},inputRevision={current:0};
 const ctx={navigationRevision:revision,pathInputRevision:inputRevision,executionEngine:'pi',connectionId:null,loadDirectories:()=>new Promise((resolve,reject)=>pending.push({resolve,reject})),setLoading:v=>state.loading=v,setLoadError:v=>state.error=v,setCurrentPath:v=>state.path=v,setPathInput:v=>state.input=v,setParentDirectory(){},setDirectories(){},setDrives(){}};
 const code=ts.transpileModule(declaration('navigateTo').initializer.arguments[0].getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText;
 return {run:new Script(code).runInNewContext(ctx),pending,state,revision,inputRevision};}
test('late old navigation cannot replace newer requested folder',async()=>{const f=fixture();const old=f.run('/old'),fresh=f.run('/new');f.pending[1].resolve({path:'/new'});await fresh;f.pending[0].resolve({path:'/old'});await old;assert.equal(f.state.path,'/new');assert.equal(f.state.input,'/new');});
test('old completion cannot unlock selection while latest request is pending',async()=>{const f=fixture();const old=f.run('/old'),fresh=f.run('/new');f.pending[0].resolve({path:'/old'});await old;assert.equal(f.state.loading,true);assert.equal(f.state.path,'old');f.pending[1].resolve({path:'/new'});await fresh;assert.equal(f.state.loading,false);});
test('stale error cannot replace latest success',async()=>{const f=fixture();const old=f.run('/old'),fresh=f.run('/new');f.pending[1].resolve({path:'/new'});await fresh;f.pending[0].reject(new Error('old error'));await old;assert.equal(f.state.error,null);});
test('unmounted or replaced engine invalidates pending navigation',async()=>{const f=fixture();const p=f.run('/new');f.revision.current++;f.pending[0].resolve({path:'/new'});await p;assert.equal(f.state.path,'old');});
test('selection blocks loading, failed navigation and uncommitted input',()=>{const code=declaration('canSelect').initializer.getText(source);for(const patch of [{loading:true},{loadError:'denied'},{hasUncommittedPath:true},{busy:true},{currentPath:''}])assert.equal(new Script(code).runInNewContext({currentPath:'/ok',hasUncommittedPath:false,busy:false,loading:false,loadError:null,...patch}),false);assert.equal(new Script(code).runInNewContext({currentPath:'/ok',hasUncommittedPath:false,busy:false,loading:false,loadError:null}),true);});

test('initial load preserves a path typed before Go becomes available',async()=>{const f=fixture();const load=f.run();f.state.input='/workspace/work';f.inputRevision.current++;f.pending[0].resolve({path:'/root'});await load;assert.equal(f.state.path,'/root');assert.equal(f.state.input,'/workspace/work');assert.equal(f.state.loading,false);});

test('latest failure stays visible even when an older navigation later succeeds',async()=>{const f=fixture();const old=f.run('/old'),fresh=f.run('/denied');f.pending[1].reject(new Error('denied'));await fresh;f.pending[0].resolve({path:'/old'});await old;assert.match(f.state.error,/denied/);assert.equal(f.state.path,'old');assert.equal(f.state.loading,false);});

function createFixture(){
 const f=fixture(), lifecycle={current:0}, requests=[], writes=[];
 const ctx={lifecycleRevision:lifecycle,navigationRevision:f.revision,pathInputRevision:f.inputRevision,
 directoryName:'child',currentPath:'/parent',creating:false,executionEngine:'pi',connectionId:'old',
 createDirectory:(...args)=>new Promise((resolve,reject)=>requests.push({args,resolve,reject})),
 navigateTo:f.run,setCreating:v=>writes.push(['creating',v]),setCreateError:v=>writes.push(['error',v]),setCreateOpen:v=>writes.push(['open',v]),setDirectoryName:v=>writes.push(['name',v])};
 const code=ts.transpileModule(declaration('handleCreateDirectory').initializer.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText;
 return {...f,lifecycle,requests,writes,create:new Script(code).runInNewContext(ctx)};
}
for(const outcome of ['success','failure'])test(`old create ${outcome} cannot mutate replaced engine or unmounted state`,async()=>{
 const f=createFixture(),p=f.create();f.lifecycle.current++;f.revision.current++;f.writes.length=0;
 if(outcome==='success')f.requests[0].resolve('/parent/child');else f.requests[0].reject(new Error('old create error'));
 await p;assert.deepEqual(f.writes,[]);assert.equal(f.pending.length,0);
});
test('create completion cannot overwrite a newer navigation',async()=>{
 const f=createFixture(),p=f.create(),navigation=f.run('/new');f.pending[0].resolve({path:'/new'});await navigation;
 f.requests[0].resolve('/parent/child');await p;assert.equal(f.pending.length,1);assert.equal(f.state.path,'/new');
});
test('create navigation preserves edits typed during creation',async()=>{
 const f=createFixture(),p=f.create();f.state.input='/typed';f.inputRevision.current++;
 f.requests[0].resolve('/parent/child');await new Promise(resolve=>setImmediate(resolve));assert.equal(f.pending.length,1);
 f.pending[0].resolve({path:'/parent/child'});await p;assert.equal(f.state.input,'/typed');assert.equal(f.state.path,'/parent/child');
});
test('current create failure is visible and releases creating state',async()=>{
 const f=createFixture(),p=f.create();f.requests[0].reject(new Error('create denied'));await p;
 assert.match(f.writes.find(x=>x[0]==='error'&&x[1])?.[1],/create denied/);assert.deepEqual(f.writes.at(-1),['creating',false]);
});
test('lifecycle cleanup invalidates both create and navigation ownership',()=>{
 assert.match(text,/return \(\) => \{\s*lifecycleRevision.current \+= 1;\s*navigationRevision.current \+= 1;/);
 assert.match(text,/onClick=\{\(\) => \{ if \(canSelect\) onSelect\(currentPath\); \}\}/);
});
