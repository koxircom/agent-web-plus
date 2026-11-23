import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createJiti } from 'jiti';
const store = await createJiti(import.meta.url).import('./learning-store.ts');
const hash = data => createHash('sha256').update(data).digest('hex');
const lessonHash = l => hash(JSON.stringify([l.id,l.kind,l.title,l.content]));
function setup() {
  const base=mkdtempSync(join(process.cwd(),'tmp','reviewed-wiki-')),project=join(base,'project'),agent=join(base,'agent');
  mkdirSync(project);mkdirSync(agent);const wiki=join(project,'.llm-wiki'),sources=join(wiki,'wiki','sources');mkdirSync(sources,{recursive:true});
  writeFileSync(join(wiki,'config.json'),'{}');
  const page=join(sources,'review-fixture.md');
  writeFileSync(page,'---\ntype: source\nstatus: observation\ntitle: 目录核验\n---\n\n<!-- awp-reviewed-legacy:v1 -->\n标题：目录核验\n正文：\n已核验：临时根不显示，测试应使用受控工作区。\n<!-- /awp-reviewed-legacy -->\n');
  store.saveLearningLessons(project,[{title:'目录核验',content:'旧事实：临时根会显示。',kind:'experience'},{title:'保留经验',content:'检查生成文件。',kind:'experience'}],agent);
  const lesson=store.readLearningProject(project,agent).lessons[0],id=hash(project),source=join(agent,'learning','projects',id+'.json');
  const decision={lessonId:lesson.id,lessonHash:lessonHash(lesson),wikiLayout:'new',wikiPath:'sources/review-fixture.md',wikiPageHash:hash(readFileSync(page)),evidence:'项目过滤源码和定向测试',reviewedAt:'2026-11-12T00:00:00.000Z'};
  return {base,project,agent,page,source,id,decision};
}

test('Wiki is sole owner of reviewed text; originals and other projects stay unchanged',t=>{
  const f=setup();t.after(()=>rmSync(f.base,{recursive:true,force:true}));const original=readFileSync(f.source);
  assert.match(store.relevantLearning(f.project,'目录核验',f.agent)[0].content,/临时根会显示/);
  store.saveReviewedLearning(f.project,f.decision,hash(original),null,f.agent);
  const receipt=readFileSync(join(f.agent,'learning','reviewed',f.id+'.json'),'utf8');
  assert(!receipt.includes('受控工作区')&&!receipt.includes('临时根不显示'),'receipt must not duplicate Wiki text');
  assert.deepEqual(readFileSync(f.source),original);
  assert.match(store.relevantLearning(f.project,'目录核验',f.agent)[0].content,/临时根不显示/);
  assert.equal(store.relevantLearning(f.project,'检查生成文件',f.agent).length,1);
  assert.throws(()=>store.saveReviewedLearning(f.project,f.decision,hash(original),null,f.agent),/已变更|冲突/);
  assert.throws(()=>store.saveReviewedLearning(f.project,f.decision,'0'.repeat(64),null,f.agent),/已变更|冲突/);
  const changed=JSON.parse(original.toString());changed.lessons[0].content='测试旧事实发生变化';writeFileSync(f.source,JSON.stringify(changed));
  assert.equal(store.relevantLearning(f.project,'目录核验',f.agent).length,0);
});

test('changed or missing Wiki page never restores stale legacy text and warns visibly',t=>{
  const f=setup();t.after(()=>rmSync(f.base,{recursive:true,force:true}));store.saveReviewedLearning(f.project,f.decision,hash(readFileSync(f.source)),null,f.agent);
  writeFileSync(f.page,'内容被修改');let out=store.relevantLearning(f.project,'目录核验',f.agent)[0];assert.match(out.content,/Wiki.*不可用|Wiki.*变更/);assert.doesNotMatch(out.content,/临时根会显示/);
  rmSync(f.page);out=store.relevantLearning(f.project,'目录核验',f.agent)[0];assert.match(out.content,/Wiki.*不可用|Wiki.*变更/);assert.doesNotMatch(out.content,/临时根会显示/);
});

test('corrupt receipts, unsafe paths and concurrent writers are refused',async t=>{
  const lockfile=(await import('proper-lockfile')).default,f=setup();t.after(()=>rmSync(f.base,{recursive:true,force:true}));const sourceHash=hash(readFileSync(f.source));
  assert.throws(()=>store.saveReviewedLearning(f.project,{...f.decision,wikiPath:'../../secret.md'},sourceHash,null,f.agent),/无效/);
  const activePage=readFileSync(f.page);writeFileSync(f.page,activePage.toString().replace('status: observation','status: observation\ntarget_status: candidate'));assert.throws(()=>store.saveReviewedLearning(f.project,{...f.decision,wikiPageHash:hash(readFileSync(f.page))},sourceHash,null,f.agent),/Wiki 页面无效/);writeFileSync(f.page,activePage);
  const release=lockfile.lockSync(join(f.agent,'learning','projects'),{realpath:false});try{assert.throws(()=>store.saveReviewedLearning(f.project,f.decision,sourceHash,null,f.agent))}finally{release()}
  store.saveReviewedLearning(f.project,f.decision,sourceHash,null,f.agent);const file=join(f.agent,'learning','reviewed',f.id+'.json');const saved=readFileSync(file),state=JSON.parse(saved);state.decisions.push(state.decisions[0]);writeFileSync(file,JSON.stringify(state));
  assert.throws(()=>store.relevantLearning(f.project,'目录核验',f.agent),/核验记录格式无效/);writeFileSync(file,saved);
});

test('native before-agent recall uses Wiki text and disabled learning injects nothing',async t=>{
  const runtime=await createJiti(import.meta.url).import('./learning-runtime.ts'),f=setup(),previous=process.env.PI_CODING_AGENT_DIR;process.env.PI_CODING_AGENT_DIR=f.agent;
  t.after(()=>{if(previous===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=previous;rmSync(f.base,{recursive:true,force:true})});
  store.setLearningEnabled(true,f.agent);store.saveReviewedLearning(f.project,f.decision,hash(readFileSync(f.source)),null,f.agent);
  let callback;runtime.createLearningRecallExtension(f.project).factory({on:(event,fn)=>{assert.equal(event,'before_agent_start');callback=fn}});
  const out=callback({prompt:'目录核验'});assert.match(out.message.content,/\.llm-wiki\/wiki\/sources\/review-fixture\.md/);assert.doesNotMatch(out.message.content,/临时根会显示/);assert.doesNotMatch(out.message.content,/临时根不显示/);
  store.setLearningEnabled(false,f.agent);assert.equal(callback({prompt:'目录核验'}),undefined);
});
