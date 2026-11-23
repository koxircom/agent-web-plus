const priorSyntheticFlag=process.env.PI_WEB_SYNTHETIC_MAINTENANCE; process.env.PI_WEB_SYNTHETIC_MAINTENANCE="1";
import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {createJiti} from "jiti";
const {permitsSyntheticCodexDelete}=await createJiti(import.meta.url).import("./codex-synthetic-delete-safety.ts");
const config={enabled:true,url:"http://127.0.0.1:19114",username:"",password:""};
const hash=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const base={port:"30140",connectionId:"cc_e9d2aa03-d7b7-4630-9d59-70df243f2901",identity:hash(config),threadId:"01a1d51d-8cea-75a2-b911-cb6acd9c7bd5"};
test("exact two fixture IDs accepted only",()=>{
 assert.equal(permitsSyntheticCodexDelete(base),true);
 assert.equal(permitsSyntheticCodexDelete({...base,threadId:"01a1d51d-a864-7db2-b495-02ae810cfed6"}),true);
 for(const threadId of ["","01a1d51d-8cea-75a2-b911-cb6acd9c7bd6",base.threadId.toUpperCase(),"../"+base.threadId])assert.equal(permitsSyntheticCodexDelete({...base,threadId}),false);
});
test("production, other ports and undefined rejected",()=>{
 for(const port of [undefined,"30141","30142","030140","30140 ","0"])assert.equal(permitsSyntheticCodexDelete({...base,port}),false);
});
test("shared, legacy and unspecified connections rejected",()=>{
 for(const connectionId of [undefined,"legacy","cc_c8337449-e8fd-4b47-a233-4dd8da98dddb",base.connectionId+"x"])assert.equal(permitsSyntheticCodexDelete({...base,connectionId}),false);
});
test("changed endpoint, enabled state or credentials rejected",()=>{
 for(const patch of [{url:"http://127.0.0.1:19099"},{url:"http://localhost:19114"},{enabled:false},{username:"x"},{password:"x"}])assert.equal(permitsSyntheticCodexDelete({...base,identity:hash({...config,...patch})}),false);
 assert.equal(permitsSyntheticCodexDelete({...base,identity:""}),false);
});
test("resolved source and expected identity precede native dispatch without usage blocker",()=>{
 const code=readFileSync(new URL("./execution-engines/codex-engine.ts",import.meta.url),"utf8");
 const chunk=code.slice(code.indexOf("export async function deleteCodexSession("),code.indexOf("export type CodexSessionSourceCondition"));
 assert.ok(chunk.indexOf("await codexSessionContext(id)")<chunk.indexOf("await codexBridgeJson("));
 assert.ok(chunk.indexOf("source.identity !== expectedConnectionIdentity")<chunk.indexOf("await codexBridgeJson("));
 assert.doesNotMatch(chunk,/assertCodexDeleteUsageSafety|codex_delete_usage_unavailable/);
 assert.match(chunk,/result\?\.ok !== true/);
});

test.after(()=>{if(priorSyntheticFlag===undefined)delete process.env.PI_WEB_SYNTHETIC_MAINTENANCE;else process.env.PI_WEB_SYNTHETIC_MAINTENANCE=priorSyntheticFlag;});
