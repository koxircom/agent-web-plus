// Adapted from Hermes composer-outbox-landed.ts at aa6d201dfdd530b4bcc4df377181b6e7170e17eb.
// Copyright (c) 2025 Nous Research. MIT; full notice in THIRD_PARTY_NOTICES.md.
// Changes: injected passive adapter, exact owner/hash/revision gate, three-state
// result, no draft mutation/retry/expiry. ID+role matching and bounded traversal retained.
import {noteListedSubmissions,listedSubmissions} from './vendor/admitted-submissions';
const PAGE=200,MAX_PAGES=20;
const ownerFields=['server','epoch','session'] as const;
type Identity={server:string;epoch:string;session:string;id:string;hash:string};
type Proof=Identity&{rev:number};
type Snapshot={server:string;epoch:string;session:string;revision:number;entries:Proof[]};
const validId=(x:unknown):x is string=>typeof x==='string'&&x.trim().length>0;
const valid=(x:any):x is Identity=>x&&ownerFields.every(k=>validId(x[k]))&&validId(x.id)&&typeof x.hash==='string'&&/^[a-f0-9]{64}$/.test(x.hash);
const scope=(x:Identity)=>JSON.stringify(ownerFields.map(k=>x[k]));
const matches=(x:Identity,p:any)=>valid(p)&&ownerFields.every(k=>x[k]===p[k])&&p.id===x.id&&p.hash===x.hash&&"rev" in p&&typeof p.rev==="number"&&Number.isSafeInteger(p.rev)&&p.rev>=0;
export function createLandedChecker(adapter:{snapshot:(x:Identity)=>Promise<Snapshot|null>;history:(x:Identity,offset:number,limit:number)=>Promise<{messages:any[];more:boolean}>}) {
 // Registry is presentation-only. Never used as durable ownership authority.
 const revisions=new Map<string,number>();
 const signatures=new Map<string,string>();
 const historyRevisions=new Map<string,number>();
 return async function sendLanded(x:Identity):Promise<{state:'pending'|'landed'|'unknown';reason:string}> {
  if(!valid(x))return {state:'unknown',reason:'invalid_identity'};
  try {
   const s=await adapter.snapshot(x),key=scope(x);
   if(s){
    if(!ownerFields.every(k=>s[k]===x[k])||!Number.isSafeInteger(s.revision)||s.revision<0||s.revision<(revisions.get(key)??-1)||!Array.isArray(s.entries))return {state:'unknown',reason:'invalid_or_stale_snapshot'};
    // Reject entire malformed snapshot; empty authoritative list is not nondelivery.
    if(s.entries.some(p=>!valid(p)||!ownerFields.every(k=>p[k]===x[k])||!Number.isSafeInteger(p.rev)||p.rev<0))return {state:'unknown',reason:'invalid_snapshot_entry'};
    const byId=new Map<string,string>();
    for(const p of s.entries){const value=JSON.stringify([p.hash,p.rev]);if(byId.has(p.id)&&byId.get(p.id)!==value)return {state:'unknown',reason:'conflicting_snapshot_identity'};byId.set(p.id,value);}
    const signature=JSON.stringify(s.entries);
    if(revisions.get(key)===s.revision&&signatures.get(key)!==signature)return {state:'unknown',reason:'conflicting_snapshot_revision'};
    revisions.set(key,s.revision);signatures.set(key,signature);
    noteListedSubmissions(key,s.entries.map(p=>p.id));
    const ids=await listedSubmissions(key,0);
    if(ids?.has(x.id)&&s.entries.some(p=>matches(x,p)))return {state:'pending',reason:'owner_lists_exact_submission'};
    if(ids?.has(x.id))return {state:'unknown',reason:'content_mismatch'};
   }
   let found:Proof|null=null;
   const targetKey=JSON.stringify([scope(x),x.id]);
   for(let page=0;page<MAX_PAGES;page++){
    const result=await adapter.history(x,page*PAGE,PAGE);
    if(!result||!Array.isArray(result.messages)||typeof result.more!=='boolean')return {state:'unknown',reason:'invalid_history'};
    for(const m of result.messages){
     if(m?.role!=='user'||m?.submission?.id!==x.id)continue;
     const p=m.submission;
     if(!matches(x,p))return {state:'unknown',reason:'conflicting_history_identity'};
     if(found&&(found.hash!==p.hash||found.rev!==p.rev))return {state:'unknown',reason:'conflicting_history_identity'};
     if(p.rev<(historyRevisions.get(targetKey)??-1))return {state:'unknown',reason:'stale_history_revision'};
     found=p;
    }
    if(!result.more){if(found){if(found.rev<(historyRevisions.get(targetKey)??-1))return {state:'unknown',reason:'stale_history_revision'};historyRevisions.set(targetKey,found.rev);return {state:'landed',reason:'exact_user_history_exhaustive'}}return {state:'unknown',reason:'history_absence_not_nondelivery'};}
   }
   return {state:'unknown',reason:'history_limit'};
  }catch{return {state:'unknown',reason:'source_unavailable'};}
 };
}
