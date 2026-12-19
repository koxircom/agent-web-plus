import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const source=readFileSync(new URL('./codex-engine.ts',import.meta.url),'utf8');
const body=source.match(/function catalogVersion\(rows: CatalogRow\[\]\) \{([\s\S]*?)\n\}/)[1];
const version=new Function('rows','createHash',body);
test('catalog revision invalidates on native update without recency change',()=>{
 const row={id:'a',title:'test',cwd:'/isolated',recency:1794622137133,updatedAt:1794622137};
 assert.notEqual(version([row],createHash),version([{...row,updatedAt:1794627764}],createHash));
 assert.equal(version([row],createHash),version([{...row}],createHash));
});

test('catalog revision changes when the authoritative workspace assignment changes',()=>{
 const row={id:'a',title:'test',cwd:'/managed/example',projectKey:'workspace-a'};
 assert.notEqual(version([row],createHash),version([{...row,projectKey:'workspace-b'}],createHash));
 assert.notEqual(version([row],createHash),version([{...row,projectRoot:'/new-root'}],createHash));
});
