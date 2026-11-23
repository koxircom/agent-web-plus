'use strict';
// Pure isolated prototype; never writes or accesses a runtime config.
function isRecord(v){return v!==null&&typeof v==='object'&&!Array.isArray(v)}
function validId(id){return typeof id==='string'&&id.length>0&&id.length<=512&&id.trim()===id}
function stable(value){
 if(Array.isArray(value))return '['+value.map(stable).join(',')+']';
 if(isRecord(value))return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+stable(value[k])).join(',')+'}';
 if(value===null||typeof value==='string'||typeof value==='boolean'||(typeof value==='number'&&Number.isFinite(value)))return JSON.stringify(value);
 throw new TypeError('value is not valid JSON');
}
function recordId(entry){return typeof entry==='string'?entry:isRecord(entry)?entry.id:null}
function validateEntry(entry,id){if(!validId(recordId(entry))||recordId(entry)!==id)throw new TypeError('invalid archive entry');stable(entry)}
function applyArchiveOperations(entries,operations){
 if(!Array.isArray(entries)||!Array.isArray(operations)||operations.length>500)throw new TypeError('invalid archive operations');
 const current=new Map();for(const e of entries){const id=recordId(e);if(!validId(id)||current.has(id))throw new TypeError('invalid or duplicate current identity');validateEntry(e,id);current.set(id,e)}
 const seen=new Set(),conflicts=[];
 for(const op of operations){
  if(!isRecord(op)||!validId(op.id)||seen.has(op.id)||!Object.hasOwn(op,'expected')||!Object.hasOwn(op,'desired'))throw new TypeError('invalid or duplicate operation');
  seen.add(op.id);if(op.expected!==null)validateEntry(op.expected,op.id);if(op.desired!==null)validateEntry(op.desired,op.id);
  if(op.desired!==null && stable(op.desired)!==stable(op.expected) && (!isRecord(op.desired) || typeof op.desired.name!=='string' || !op.desired.name.trim() || typeof op.desired.archivedAt!=='number' || !Number.isFinite(op.desired.archivedAt) || op.desired.archivedAt<=0 || ('cwd' in op.desired && typeof op.desired.cwd!=='string'))) throw new TypeError('invalid new archive metadata');
  const actual=current.get(op.id)??null;
  if(stable(actual)!==stable(op.expected)&&stable(actual)!==stable(op.desired))conflicts.push(op.id);
 }
 if(conflicts.length)return {ok:false,conflicts};
 let next=structuredClone(entries);
 for(const op of operations){
  const index=next.findIndex(e=>recordId(e)===op.id);
  if(op.desired===null){if(index!==-1)next.splice(index,1)}
  else if(index===-1)next.unshift(structuredClone(op.desired));
  else next[index]=structuredClone(op.desired);
 }
 return {ok:true,entries:next};
}
module.exports={applyArchiveOperations};
