import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
const { classifyNativeSearchResults } = await createJiti(import.meta.url,{tsconfigPaths:true}).import('./native-search-classification.ts');
const row = (id, fields={}) => ({session:{id,cwd:'/here',modified:'2026-11-27T00:00:00.000Z',...fields},blockIndex:0,before:'',match:'x',after:''});
test('preserves global order, archive precedence, and exact project identity',()=>{
 const input=[row('a',{projectKey:'/here'}),row('b',{projectKey:'/other'}),row('c',{projectKey:'/here'})];
 const got=classifyNativeSearchResults(input,{engine:'pi',currentProjectKey:'/here',foldingEnabled:true,archivedIds:new Set(['c'])});
 assert.deepEqual(got.map(x=>x.session.id),['a','b','c']);
 assert.deepEqual(got.map(x=>x.searchGroup),['current','other','archived']);
 assert.equal(got[1].searchProjectKey,'/other');assert.equal(got[2].isArchived,true);
});
test('Codex registered worktree identity is used instead of cwd and unknown is not guessed',()=>{
 const input=[row('a',{cwd:'/home/.codex/worktrees/one',codexWorkspaceKey:'registered-work'}),row('b',{cwd:'/home/odoo',codexWorkspaceKey:'registered-odoo'}),row('c',{cwd:'/home/work/nested'})];
 const got=classifyNativeSearchResults(input,{engine:'codex',currentProjectKey:'registered-work',foldingEnabled:true,archivedIds:new Set()});
 assert.deepEqual(got.map(x=>x.searchGroup),['current','other','unknown']);assert.equal(got[1].searchProjectKey,'registered-odoo');
});
test('disabled grouping and unavailable selection never invent other-project ownership',()=>{
 const input=[row('a',{projectKey:'/other'})];
 assert.equal(classifyNativeSearchResults(input,{engine:'pi',currentProjectKey:'/here',foldingEnabled:false,archivedIds:new Set()})[0].searchGroup,'current');
 assert.equal(classifyNativeSearchResults(input,{engine:'pi',currentProjectKey:null,foldingEnabled:true,archivedIds:new Set()})[0].searchGroup,'current');
});

test('unready archive state is unknown while a confirmed archived row remains archived',()=>{
 const input=[row('a'),row('b')];
 const got=classifyNativeSearchResults(input,{engine:'pi',currentProjectKey:'/here',foldingEnabled:true,archivedIds:new Set(['b']),archiveKnown:false});
 assert.deepEqual(got.map(x=>x.searchGroup),['unknown','archived']);
});
