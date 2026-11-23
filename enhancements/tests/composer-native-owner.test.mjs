import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from 'jiti';
const jiti=createJiti(import.meta.url,{tsconfigPaths:true});
const files=await jiti.import('../../lib/message-file-attachments.ts');
const drafts=await jiti.import('../../lib/draft-store.ts');

test('ordinary trailing fenced code stays visible in historical messages',()=>{
  const body='普通代码示例\n\n### `demo.txt`\n```text\nhello\n```\n';
  const parsed=files.parseUserMessageAttachments(body);
  assert.equal(parsed.cleanText,body);
  assert.deepEqual(parsed.attachments,[]);
});



test('memory-only text stays in draft without being claimed as durable or written to localStorage',()=>{
  const prev=Object.getOwnPropertyDescriptor(globalThis,'localStorage'),entries=new Map();
  const store={get length(){return entries.size},key(i){return [...entries.keys()][i]??null},getItem(k){return entries.get(String(k))??null},setItem(k,v){entries.set(String(k),String(v))},removeItem(k){entries.delete(String(k))}};
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:store});
  const key='native-inline-owner-test',secret='fixture-memory-only-text';
  try{
    drafts.clearDraft(key);
    drafts.setDraft(key,{value:'保留正文',images:[],files:[{id:'a',name:'note.txt',size:24,type:'text/plain',kind:'inline-text',status:'ready',textContent:secret}]});
    assert.equal(drafts.getDraft(key).files[0].textContent,secret);
    assert.equal(drafts.persistDraftNow(key),false);
    assert.ok(![...entries.values()].some(v=>v.includes(secret)));
  }finally{
    drafts.clearDraft(key);drafts.flushDraftPersistence();
    if(prev)Object.defineProperty(globalThis,'localStorage',prev);else delete globalThis.localStorage;
  }
});



test('new Codex composer uploads use the selected connection without a fake session id',async()=>{
  const {uploadSingleComposerFile}=await jiti.import('../../lib/file-upload-client.ts');
  const previous=globalThis.fetch,requests=[];
  const connectionId='cc_11111111-1111-4111-8111-111111111111';
  globalThis.fetch=async (url,options)=>{
    const u=new URL(String(url),'http://fixture.local');requests.push(u);
    if(u.searchParams.get('type')==='upload-check')return Response.json({conflicts:[],nonReplaceable:[]});
    if(u.searchParams.get('type')==='upload')return Response.json({uploaded:[options.body.get('files').name],errors:[]});
    throw new Error('unexpected upload route');
  };
  try{
    await uploadSingleComposerFile({file:new File(['test'],'fixture.bin',{type:'application/octet-stream'}),cwd:'/workspace/work',executionEngine:'codex',connectionId});
    assert.deepEqual(requests.map(u=>u.searchParams.get('type')),['upload-check','upload']);
    assert.ok(requests.every(u=>u.searchParams.get('engine')==='codex'&&u.searchParams.get('connectionId')===connectionId&&!u.searchParams.has('sessionId')));
  }finally{globalThis.fetch=previous}
});

test('inline text and uploaded file keep the legacy model payload format',()=>{
  const body=files.appendFileAttachmentsToText('正文',[
    {kind:'inline-text',name:'note.txt',textContent:'alpha'},
    {name:'b.pdf',serverRelativePath:'.pi-uploads/b.pdf'},
  ]);
  assert.match(body,/### `note\.txt`\n```text\nalpha\n```/);
  assert.match(body,/\[附件: b\.pdf \(@\.pi-uploads\/b\.pdf\)\]/);
  const displayed=files.parseUserMessageAttachments(body);
  assert.match(displayed.cleanText,/### `note\.txt`\n```text\nalpha\n```/);
  assert.deepEqual(displayed.attachments.map(x=>x.name),['b.pdf']);
});
