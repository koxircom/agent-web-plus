"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const source=fs.readFileSync(path.join(__dirname,"../modules/04-sidebar-and-session-management.js"),"utf8");
function model(stored={}){const c={projectStatusState:{sessions:stored}};vm.createContext(c);vm.runInContext(source.slice(source.indexOf("  function createProjectStatusModel()"),source.indexOf("  // END STATUS MODEL"))+";this.model=createProjectStatusModel();",c);return c.model;}
function payload({revision=1,running=[],executions=null,pending=[]}={}){return{runningSessionIds:running,statusSnapshot:{version:1,epoch:"test",revision,executions:executions ?? running.map(sessionId=>({sessionId,state:"running",runId:"r"}))},interactionState:{version:1,sessions:pending}};}
const session=id=>({id,cwd:"/work",name:id});
test("stored runtime facts never resurrect before an authoritative response",()=>{const m=model({ghost:{id:"ghost",projectKey:"/work",status:"running"},ask:{id:"ask",projectKey:"/work",status:"attention",pendingRequests:[{id:"old"}]}});m.setCatalog([session("ask")]);assert.equal(m.entry("ask").status,"unknown");assert(!m.list().some(e=>e.id==="ghost"));});
test("contradictory running IDs and ledger snapshots fail closed rather than invent idle",()=>{const m=model();m.setCatalog([session("old"),session("live")]);assert.equal(m.apply(payload({running:["live"],executions:[{sessionId:"old",state:"running",runId:"a"}]}),100).accepted,false);assert.equal(m.entry("old").status,"unknown");assert.equal(m.entry("live").status,"unknown");});
test("only current pending requests count as waiting; closure removes old cache attention",()=>{const m=model();m.setCatalog([session("one")]);m.apply(payload({running:["one"],pending:[{sessionId:"one",pendingRequests:[{id:"q",method:"select"}]}]}),100);assert.equal(m.summary("/work").attention,1);m.apply(payload({revision:2,executions:[{sessionId:"one",state:"ended",runId:"r"}]}),101);assert.equal(m.summary("/work").attention,0);assert.equal(m.entry("one").status,"completed");});
test("catalog deletion removes interrupted and running ghosts from every project count",()=>{const m=model();m.setCatalog([session("gone")]);m.apply(payload({executions:[{sessionId:"gone",state:"failed",runId:"r"}]}),100);assert.equal(m.summary("/work").interrupted,1);m.setCatalog([]);assert.equal(m.list().length,0);assert.equal(m.summary("/work").interrupted,0);});
test("out of order snapshots cannot resurrect a closed request",()=>{const m=model();m.setCatalog([session("one")]);m.apply(payload({revision:2}),100);assert(!m.apply(payload({revision:1,pending:[{sessionId:"one",pendingRequests:[{id:"q",method:"input"}]}]}),101).accepted);assert.equal(m.entry("one").status,"idle");});
test("unavailable status does not revive cached running or assert idle",()=>{const m=model();m.setCatalog([session("one")]);assert(m.apply(payload({running:["one"]}),100).accepted);assert.equal(m.entry("one").status,"running");m.unavailable("unavailable");assert.equal(m.entry("one").status,"unknown");assert(m.apply(payload({revision:2}),200).accepted);assert.equal(m.entry("one").status,"idle");});

test("switching Codex to Pi and back accepts the unchanged Codex stream without losing running state", () => {
  const m=model();m.setCatalog([session("codex:one"),session("pi-one")]);
  const codex=payload({revision:7,running:["codex:one"]});codex.statusSnapshot.epoch="codex-runtime";
  const pi=payload({revision:2,running:["pi-one"]});pi.statusSnapshot.epoch="pi-runtime";
  assert(m.apply(codex,100,"codex").accepted);
  assert(m.apply(pi,200,"pi").accepted);
  assert(m.apply(codex,300,"codex").accepted,"returning to a live engine is not a retired server epoch");
  assert.equal(m.entry("codex:one").status,"running");
  assert.equal(m.entry("pi-one").status,"unknown");
  assert.equal(m.health().at,300);
  assert(m.apply(pi,400,"pi").accepted);
  assert.equal(m.entry("pi-one").status,"running");
});

test("engine switching preserves each stream's revision and retired epoch protections", () => {
  const m=model();
  const snapshot=(epoch,revision)=>{const p=payload({revision});p.statusSnapshot.epoch=epoch;return p;};
  assert(m.apply(snapshot("codex-old",7),100,"codex").accepted);
  assert(m.apply(snapshot("codex-new",1),200,"codex").accepted);
  assert(m.apply(snapshot("pi",100),300,"pi").accepted);
  assert.equal(m.apply(snapshot("codex-old",1000),400,"codex").accepted,false);
  assert(m.apply(snapshot("codex-new",2),500,"codex").accepted);
  assert(m.apply(snapshot("pi",100),600,"pi").accepted);
  assert.equal(m.apply(snapshot("codex-new",1),700,"codex").accepted,false);
  assert(m.apply(snapshot("codex-new",2),800,"codex").accepted);
  assert.equal(m.health().at,800);
});

test("failure notification acknowledges one run without deleting its failure",()=>{
 const m=model();m.setCatalog([session("a"),session("b")]);
 const p=payload({executions:[{sessionId:"a",state:"failed",runId:"a1"},{sessionId:"b",state:"failed",runId:"b1"}]});
 m.apply(p,100);assert.equal(m.entry("a").unseenError,true);assert.equal(m.summary("/work").interrupted,2);
 const token=m.acknowledge("a");assert(token);assert.equal(m.entry("a").status,"interrupted");assert.equal(m.entry("a").execution,"failed");assert.equal(m.entry("a").unseenError,false);assert.equal(m.entry("b").unseenError,true);assert.equal(m.summary("/work").interrupted,1);
 m.apply(p,101);assert.equal(m.entry("a").unseenError,false);assert.equal(m.acknowledge("a"),null);
 const restored=model();restored.setCatalog([session("a"),session("b")]);restored.setAcknowledged([token]);restored.apply(p,102);assert.equal(restored.entry("a").unseenError,false);assert.equal(restored.entry("b").unseenError,true);
 restored.apply(payload({revision:2,executions:[{sessionId:"a",state:"failed",runId:"a2"},{sessionId:"b",state:"failed",runId:"b1"}]}),103);
 assert.equal(restored.entry("a").unseenError,true);assert.equal(restored.summary("/work").interrupted,2);
});
test("unavailable, unknown identity and other-engine states cannot be acknowledged",()=>{
 const m=model();m.setCatalog([session("a"),session("codex:a")]);
 assert.equal(m.acknowledge("a"),null);
 m.apply(payload({executions:[{sessionId:"a",state:"failed",runId:""}]}),1);
 assert.equal(m.acknowledge("a"),null);assert.equal(m.entry("a").unseenError,true);
 m.apply(payload({revision:2,executions:[{sessionId:"a",state:"failed",runId:"r"}]}),2);m.unavailable("unavailable");
 assert.equal(m.acknowledge("a"),null);
});
test("completion unread and running state are independent of failed-run acknowledgement",()=>{
 const m=model();m.setCatalog([session("a"),session("b")]);
 m.apply(payload({running:["b"],executions:[{sessionId:"a",state:"ended",runId:"c"},{sessionId:"b",state:"running",runId:"r"}]}),1);
 assert.equal(m.acknowledge("a"),null);assert.equal(m.entry("a").unread,true);assert.equal(m.entry("b").status,"running");
 assert.equal(m.entry("a").unseenError,false);assert.equal(m.entry("b").unseenError,false);
});

test("acknowledgement storage failure keeps current-page seen token across snapshot reload",()=>{
 const m=model();m.setCatalog([session("a")]);m.apply(payload({executions:[{sessionId:"a",state:"failed",runId:"r"}]}),1);
 const context={projectStatusModel:m,projectStatusDisposed:false,isPluginEnabled:()=>true,window:{},localStorage:{getItem:()=>null,setItem:()=>{throw Error("quota")}},syncProjectStatusIndicators:()=>{}};vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf("  // Acknowledgement only"),source.indexOf('  const COMPLETED_READ_KEY')),context);
 context.window.__PI_ENH_ACKNOWLEDGE_SESSION_ERROR__("a");m.setAcknowledged(vm.runInContext("readErrorTokens()",context));
 assert.equal(m.entry("a").unseenError,false);assert.equal(m.entry("a").execution,"failed");
});
test("only the displayed failed run acknowledges; restore and batch selection do not consume it",()=>{
 const sidebar=fs.readFileSync(path.join(__dirname,"../../components/SessionSidebar.tsx"),"utf8");
 const selected=sidebar.slice(sidebar.indexOf("const handleSelectSessionFromList"),sidebar.indexOf("const handleUnavailableSearchSession"));
 assert.match(selected,/onSelectSession\(s, false, entryId, blockIndex\)/);
 assert.doesNotMatch(selected,/acknowledgeEnhancementSessionError/);
 const guard=sidebar.slice(sidebar.indexOf("function displayedErrorRunId"),sidebar.indexOf("function SessionItem"));
 assert.match(guard,/status\?\.status !== "interrupted"/);
 assert.match(guard,/status\.unseenError !== true/);
 assert.match(guard,/typeof status\.runId !== "string"/);
 assert.match(guard,/!status\.runId\.trim\(\)/);
 const row=sidebar.slice(sidebar.indexOf("const selectRow ="),sidebar.indexOf("const rowStatus ="));
 assert.match(row,/onClick\(\)/);
 assert.match(row,/getEnhancementSessionStatus\(displayedSessionId\)/);
 assert.match(row,/displayedErrorRunId\(displayedSessionId, current\) === displayedRunId/);
 assert.match(row,/acknowledgeEnhancementSessionError\(displayedSessionId\)/);
 assert.equal((sidebar.match(/acknowledgeEnhancementSessionError\(displayedSessionId\)/g)||[]).length,1);
 assert.match(sidebar,/else selectRow\(\)/);
});

test("Codex snapshot accepts per-session unknown states for unloaded threads without rejecting live status",()=>{
 const m=model();
 m.setCatalog([session("codex:run"),session("codex:idle"),session("codex:hist")]);
 const res=m.apply(payload({
  running:["codex:run"],
  executions:[
   {sessionId:"codex:run",state:"running",runId:""},
   {sessionId:"codex:idle",state:"idle",runId:""},
   {sessionId:"codex:hist",state:"unknown",runId:""},
  ],
 }),100,"codex");
 assert.equal(res.accepted,true);
 assert.equal(m.health().state,"live");
 assert.equal(m.entry("codex:run").status,"running");
 assert.equal(m.entry("codex:idle").status,"idle");
 assert.equal(m.entry("codex:hist").status,"unknown");
 assert.equal(m.entry("codex:hist").execution,"unknown");
 assert.equal(m.entry("codex:hist").syncState,"live");
 m.unavailable("unavailable");
 assert.equal(m.entry("codex:hist").syncState,"unavailable");
});
