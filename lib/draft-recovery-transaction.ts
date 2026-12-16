import { isBase64ImageWithinLimits } from "./image-attachments";
import { mergeRestoredSubmissionDraft, type ChatDraft } from "./draft-store";
// Isolated candidate backend. No legacy localStorage success authorizes release.
export interface RecoveryIdentity { server: string; session: string; request: string; operation: string }
interface Operation { key: string; payload: string }
interface RecordRow { key: string; revision: number; draft: ChatDraft; operations: Operation[] }
export type Result = { ok: true; row: RecordRow } | { ok: false; reason: string };
const DB = "pi-web-draft-recovery-v1", STORE = "drafts";
const nonempty = (x: unknown): x is string => typeof x === "string" && x.trim().length > 0 && x.length <= 4096;
function draftValid(x: unknown): x is ChatDraft {
 if (!x || typeof x !== "object") return false;
 const d = x as ChatDraft;
 return typeof d.value === "string" && Array.isArray(d.images) && d.images.length <= 10 && d.images.every(isBase64ImageWithinLimits) && (d.files === undefined || (Array.isArray(d.files) && d.files.every(f => f && nonempty(f.id) && typeof f.name === "string" && Number.isFinite(f.size) && f.kind !== "inline-text" && f.textContent === undefined && f.inlineLanguage === undefined && f.previewUrl === undefined))) && (d.references === undefined || (Array.isArray(d.references) && d.references.every(ref => ref && typeof ref === "object" && !Array.isArray(ref) && nonempty(ref.id) && typeof ref.title === "string")));
}
function valid(x: unknown, key: string): x is RecordRow {
 if (!x || typeof x !== "object") return false;
 const r = x as RecordRow;
 return r.key === key && Number.isSafeInteger(r.revision) && r.revision > 0 && draftValid(r.draft) && Array.isArray(r.operations) && r.operations.length <= 10000 && r.operations.every(o => o && nonempty(o.key) && typeof o.payload === "string") && new Set(r.operations.map(o=>o.key)).size === r.operations.length;
}
function open(): Promise<IDBDatabase> {return new Promise((resolve,reject)=>{const r=indexedDB.open(DB,1);r.onupgradeneeded=()=>r.result.createObjectStore(STORE,{keyPath:"key"});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error("blocked"));});}
export async function readDraftRecord(key: string): Promise<RecordRow | null> {
 const db=await open();try{return await new Promise((resolve,reject)=>{const t=db.transaction(STORE,"readonly"),r=t.objectStore(STORE).get(key);let value:RecordRow|null=null;r.onsuccess=()=>{if(r.result!==undefined&&!valid(r.result,key)){t.abort();return;}value=r.result??null;};t.oncomplete=()=>resolve(value);t.onabort=()=>reject(Error("invalid_or_aborted"));t.onerror=()=>{};});}finally{db.close();}
}
export async function changeDraft(key: string, expectedRevision: number, action: {type:"set";draft:ChatDraft}|{type:"clear"}|{type:"recover";identity:RecoveryIdentity;draft:ChatDraft}, abortForTest=false): Promise<Result> {
 // Clone before any await: caller mutation cannot change identity/payload mid-flight.
 let input: typeof action;try{input=structuredClone(action);}catch{return {ok:false,reason:"invalid_input"};}
 if(!input || typeof input !== "object" || !["set","clear","recover"].includes(input.type))return {ok:false,reason:"invalid_input"};
 if(!nonempty(key)||!Number.isSafeInteger(expectedRevision)||expectedRevision<0)return {ok:false,reason:"invalid_identity"};
 if(input.type!=="clear"&&!draftValid(input.draft))return {ok:false,reason:"invalid_draft"};
 let op:Operation|undefined;
 if(input.type==="recover"){
  const i=input.identity;if(!i||![i.server,i.session,i.request,i.operation].every(nonempty))return {ok:false,reason:"invalid_identity"};
  op={key:JSON.stringify([i.server,i.session,i.request,i.operation]),payload:JSON.stringify(input.draft)};
 }
 try{const db=await open();let result:Result={ok:false,reason:"not_committed"};
 try{await new Promise<void>((resolve)=>{const t=db.transaction(STORE,"readwrite"),s=t.objectStore(STORE),r=s.get(key);r.onsuccess=()=>{
  const old=r.result as RecordRow|undefined;
  if(old!==undefined&&!valid(old,key)){result={ok:false,reason:"corrupt_record"};return;}
  if((old?.revision??0)!==expectedRevision){result={ok:false,reason:"revision_conflict"};return;}
  const row:RecordRow=old?structuredClone(old):{key,revision:0,draft:{value:"",images:[]},operations:[]};
  if(op){const prior=row.operations.find(x=>x.key===op!.key);if(prior){result=prior.payload===op.payload?{ok:true,row}:{ok:false,reason:"operation_conflict"};return;}if(row.operations.length>=10000){result={ok:false,reason:"ledger_full"};return;}row.operations.push(op);const d=(input as {draft:ChatDraft}).draft;row.draft=mergeRestoredSubmissionDraft(d.value,d.images,row.draft.value,row.draft.images,d.files,row.draft.files,d.references,row.draft.references);}
  else row.draft=input.type==="set"?input.draft:{value:"",images:[]};
  row.revision++;if(!Number.isSafeInteger(row.revision)){result={ok:false,reason:"revision_overflow"};return;}if(!valid(row,key)){result={ok:false,reason:"invalid_result"};return;}try{s.put(row);result={ok:true,row};if(abortForTest)t.abort();}catch{result={ok:false,reason:"transaction_aborted"};try{t.abort();}catch{}resolve();}
 };t.oncomplete=()=>resolve();t.onabort=()=>{result={ok:false,reason:"transaction_aborted"};resolve();};t.onerror=()=>{};});}finally{db.close();}
 const outcome = result as Result; if(!outcome.ok)return outcome;
 const committed=await readDraftRecord(key);if(!committed||JSON.stringify(committed)!==JSON.stringify(outcome.row))return {ok:false,reason:"readback_changed"};return {ok:true,row:committed};
 }catch{return {ok:false,reason:"storage_unavailable"};}
}
export async function moveDraft(previousKey:string,nextKey:string,previousRevision:number,nextRevision:number,abortForTest=false):Promise<Result>{
 if(!nonempty(previousKey)||!nonempty(nextKey)||previousKey===nextKey||![previousRevision,nextRevision].every(x=>Number.isSafeInteger(x)&&x>=0))return {ok:false,reason:"invalid_identity"};
 try{const db=await open();let result:Result={ok:false,reason:"not_committed"};try{await new Promise<void>(resolve=>{const t=db.transaction(STORE,"readwrite"),s=t.objectStore(STORE),a=s.get(previousKey),b=s.get(nextKey);let n=0;const done=()=>{if(++n!==2)return;const p=a.result as RecordRow|undefined,q=b.result as RecordRow|undefined;
 if((p!==undefined&&!valid(p,previousKey))||(q!==undefined&&!valid(q,nextKey))){result={ok:false,reason:"corrupt_record"};return;}
 if(!p||p.revision!==previousRevision||(q?.revision??0)!==nextRevision){result={ok:false,reason:"revision_conflict"};return;}
 if(q&&p.operations.some(o=>q.operations.some(x=>x.key===o.key))){result={ok:false,reason:"overlapping_operations"};return;}
 const operations=[...p.operations,...(q?.operations??[])];if(operations.length>10000){result={ok:false,reason:"ledger_full"};return;}
 const row:RecordRow={key:nextKey,revision:nextRevision+1,draft:q?mergeRestoredSubmissionDraft(p.draft.value,p.draft.images,q.draft.value,q.draft.images,p.draft.files,q.draft.files,p.draft.references,q.draft.references):p.draft,operations};
 if(!Number.isSafeInteger(row.revision)||!Number.isSafeInteger(p.revision+1)){result={ok:false,reason:"revision_overflow"};return;}if(!valid(row,nextKey)){result={ok:false,reason:"invalid_result"};return;}try{s.put(row);s.put({...p,revision:p.revision+1,draft:{value:"",images:[]}});result={ok:true,row};if(abortForTest)t.abort();}catch{result={ok:false,reason:"transaction_aborted"};try{t.abort();}catch{}resolve();}
 };a.onsuccess=done;b.onsuccess=done;t.oncomplete=()=>resolve();t.onabort=()=>{result={ok:false,reason:"transaction_aborted"};resolve();};t.onerror=()=>{};});}finally{db.close();}
 const outcome = result as Result; if(!outcome.ok)return outcome;const row=await readDraftRecord(nextKey);return row&&JSON.stringify(row)===JSON.stringify(outcome.row)?{ok:true,row}:{ok:false,reason:"readback_changed"};
 }catch{return {ok:false,reason:"storage_unavailable"};}
}
