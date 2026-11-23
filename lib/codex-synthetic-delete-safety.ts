import { syntheticMaintenanceEnabled } from "./synthetic-maintenance";
import { rustFixtureForId } from "./codex-rust-fixture";
import { createHash } from "node:crypto";
// Entry filter only, NOT authorization: adapter must prove synthetic HOME ownership.
const CONNECTION = "cc_e9d2aa03-d7b7-4630-9d59-70df243f2901";
const IDENTITY = createHash("sha256").update(JSON.stringify({enabled:true,url:"http://127.0.0.1:19114",username:"",password:""})).digest("hex");
const THREADS = new Set(["01a1d51d-8cea-75a2-b911-cb6acd9c7bd5","01a1d51d-a864-7db2-b495-02ae810cfed6"]);
export function permitsSyntheticCodexDelete(input: {port:string|undefined;connectionId?:string;identity:string;threadId:string}):boolean {
 if (!syntheticMaintenanceEnabled() || input.port !== "30140") return false;
 if (input.connectionId === CONNECTION && input.identity === IDENTITY && THREADS.has(input.threadId)) return true;
 const fixture = rustFixtureForId("codex:" + input.connectionId + ":" + input.threadId);
 if (!fixture) return false;
 const rustIdentity = createHash("sha256").update(JSON.stringify({enabled:true,url:fixture.url,username:"",password:""})).digest("hex");
 return input.identity === rustIdentity;
}
