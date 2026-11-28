import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const source=fs.readFileSync(new URL('../enhancements/modules/06-chat-view-and-tool-cards.js',import.meta.url),'utf8');
const ast=ts.createSourceFile('enhancement.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
function declaration(name){let found;function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text===name)found=node.getText(ast);ts.forEachChild(node,visit)}visit(ast);assert.ok(found,name);return found}

test('legacy duration writer and scheduler leave a native-owned metrics host alone',()=>{
 const host={hasAttribute:name=>name==='data-pi-native-duration-owner',querySelector(){throw Error('native host queried')},querySelectorAll(){throw Error('native host queried')}};
 const c={findMessageMetricsHost:()=>host,isPluginEnabled:()=>true,isLiveRunning:()=>false,findUserMessages:()=>[],document:{querySelector:()=>null,querySelectorAll:()=>[{}]}};
 vm.createContext(c);vm.runInContext(declaration('insertDurationBadge')+'\n'+declaration('syncAllDurationBadges')+'\nglobalThis.insert=insertDurationBadge;globalThis.sync=syncAllDurationBadges;',c);
 assert.doesNotThrow(()=>c.insert({},10));assert.doesNotThrow(()=>c.sync());
});
