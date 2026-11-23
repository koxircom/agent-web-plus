import test from 'node:test';
import assert from 'node:assert/strict';
import {groupWorkgroupSidebarFamilies as group} from './workgroup-sidebar.ts';
const family=(id,extra={})=>({root:{id,name:'相同标题',modified:'2026-11-01',pinned:false,...extra},subagents:[],latestModified:'2026-11-01'});
const relation=(code,master,...workers)=>({groupId:code,groupCode:code,masterSessionId:master,masterTagId:'m'+code,rootTagId:'m'+code,nextWorkerIndex:workers.length+1,workers:workers.map(([sessionId,workerIndex])=>({sessionId,workerIndex,tagId:'t'+sessionId}))});
const ids=rows=>rows.map(row=>row.root.id);
test('parents own ordered independent worker rows; unrelated order and hidden SDK descendants survive',()=>{
 const m=family('master',{pinned:true}),x=family('unrelated'),a=family('one'),b=family('two');a.subagents=[{id:'sdk-subagent'}];
 const input=[x,b,m,a],before=JSON.stringify(input),groups={A:relation('A','master',['one',1],['two',2])};
 const out=group(input,groups);assert.deepEqual(ids(out),['unrelated','master']);assert.deepEqual(ids(out[1].allWorkgroupChildren),['one','two']);assert.deepEqual(ids(out[1].visibleWorkgroupChildren),['one','two']);assert.equal(out[1].hasWorkgroupChildren,true);assert.equal(out[1].root.pinned,true);assert.deepEqual(out[1].allWorkgroupChildren[0].subagents,[{id:'sdk-subagent'}]);assert.equal(JSON.stringify(input),before);
});
test('collapse hides workers only from the visible projection and preserves association',()=>{
 const out=group([family('m'),family('c')],{A:relation('A','m',['c',1])},new Set(['m']));assert.deepEqual(ids(out),['m']);assert.deepEqual(ids(out[0].allWorkgroupChildren),['c']);assert.deepEqual(out[0].visibleWorkgroupChildren,[]);assert.equal(out[0].hasWorkgroupChildren,true);
});
test('missing or filtered parent leaves workers visible; missing workers never create an empty arrow',()=>{
 const groups={A:relation('A','m',['one',1],['two',2])};assert.deepEqual(ids(group([family('one'),family('two')],groups)),['one','two']);
 const parent=group([family('m')],groups);assert.deepEqual(ids(parent),['m']);assert.equal(parent[0].hasWorkgroupChildren,false);
 const partial=group([family('m'),family('two')],groups);assert.deepEqual(ids(partial[0].visibleWorkgroupChildren),['two']);
});
test('conflicting claims, cycles and malformed records cannot hide any session',()=>{
 const families=[family('a'),family('b'),family('c')];
 for(const groups of [
  {A:relation('A','a',['b',1]),B:relation('B','c',['b',1])},
  {A:relation('A','a',['b',1]),B:relation('B','b',['a',1])},
  {A:relation('A','a',['b',1],['b',2])},
  {A:relation('A','a',['b',1]),B:{groupId:'B',groupCode:'B',masterSessionId:'c',workers:'broken'}},
 ]) assert.deepEqual(ids(group(families,groups)),ids(families));
});
test('duplicate session identifiers are not grouped and title text is never used as identity',()=>{
 const duplicate=[family('same'),family('same'),family('master')];const out=group(duplicate,{A:relation('A','master',['same',1])});assert.deepEqual(ids(out),ids(duplicate));
 const unrelated=[family('master'),family('other')];assert.deepEqual(ids(group(unrelated,{})),ids(unrelated));
});
