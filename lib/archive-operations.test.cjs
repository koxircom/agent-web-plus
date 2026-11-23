'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {applyArchiveOperations}=require('./archive-operations.cjs');
const a={id:'synthetic-a',name:'甲',archivedAt:10},b={id:'synthetic-b',name:'乙',archivedAt:20},c={id:'synthetic-c',name:'丙',archivedAt:30};
test('operations on different sessions preserve each other despite an old base',()=>{
 const first=applyArchiveOperations([a,b],[{id:'synthetic-a',expected:a,desired:null}]);
 assert(first.ok);const next=applyArchiveOperations(first.entries,[{id:'synthetic-c',expected:null,desired:c}]);
 assert(next.ok);assert.deepEqual(next.entries,[c,b]);
});
test('same-session conflict rejects the complete batch without modifying input',()=>{
 const input=[a,b], changed={...a,name:'新名称'};const old=structuredClone(input);
 const result=applyArchiveOperations([changed,b],[{id:'synthetic-a',expected:a,desired:null},{id:'synthetic-b',expected:b,desired:null}]);
 assert.equal(result.ok,false);assert.deepEqual(result.conflicts,['synthetic-a']);assert.deepEqual(input,old);assert.equal('entries' in result,false);
});
test('retry after lost reply is idempotent when the desired state is already present',()=>{
 const op={id:'synthetic-a',expected:a,desired:null};const once=applyArchiveOperations([a,b],[op]);const again=applyArchiveOperations(once.entries,[op]);
 assert(again.ok);assert.deepEqual(again.entries,[b]);
});
test('invalid or repeated identity and duplicate current entries are rejected',()=>{
 assert.throws(()=>applyArchiveOperations([a,a],[]));
 assert.throws(()=>applyArchiveOperations([a],[{id:'',expected:null,desired:null}]));
 assert.throws(()=>applyArchiveOperations([a],[{id:'synthetic-a',expected:a,desired:null},{id:'synthetic-a',expected:a,desired:null}]));
 assert.throws(()=>applyArchiveOperations([a],[{id:'synthetic-a',expected:a,desired:b}]));
});
test('legacy string records are preserved and removable without rewriting other records',()=>{
 const r=applyArchiveOperations(['synthetic-legacy',b],[{id:c.id,expected:null,desired:c}]);assert(r.ok);assert.deepEqual(r.entries,[c,'synthetic-legacy',b]);
 const s=applyArchiveOperations(r.entries,[{id:'synthetic-legacy',expected:'synthetic-legacy',desired:null}]);assert(s.ok);assert.deepEqual(s.entries,[c,b]);
});
test('new invalid metadata is rejected while an unchanged legacy record remains usable',()=>{
 assert.throws(()=>applyArchiveOperations([],[{id:'synthetic-a',expected:null,desired:{id:'synthetic-a'}}]));
 const existing={id:'synthetic-a'};const result=applyArchiveOperations([existing],[{id:'synthetic-a',expected:existing,desired:existing}]);assert(result.ok);
});
