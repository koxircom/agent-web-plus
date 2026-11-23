
import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeWorkgroupRoleTag} from './workgroup-sidebar.ts';
test('authoritative role replaces stale same-id cache and keeps normal tags without mutation',()=>{
 const old={id:'role',name:'old'},normal={id:'todo',name:'待完成'},role={id:'role',name:'主控 A'};
 const tags=[normal,old];assert.deepEqual(mergeWorkgroupRoleTag(tags,role),[role,normal]);assert.deepEqual(tags,[normal,old]);
});
test('cold or disabled cache still has a role row; unrelated sessions do not invent a role',()=>{
 const role={id:'role',name:'被控 A1'};assert.deepEqual(mergeWorkgroupRoleTag([],role),[role]);assert.deepEqual(mergeWorkgroupRoleTag([],undefined),[]);
});
