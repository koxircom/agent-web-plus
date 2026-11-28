import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const source=fs.readFileSync(new URL('../enhancements/modules/06-chat-view-and-tool-cards.js',import.meta.url),'utf8');
const ast=ts.createSourceFile('enhancement.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
function declaration(name){let found;function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text===name)found=node.getText(ast);ts.forEachChild(node,visit)}visit(ast);assert.ok(found,name);return found}
test('legacy usage writer clears and yields to native hosts while retaining legacy pages',()=>{
 let removed=0,created=0,hidden=0;const stale={remove(){removed++}};let native=true;
 const host={hasAttribute:name=>native&&name==='data-pi-native-usage-owner',querySelector:()=>native?stale:null,getAttribute:()=>null,appendChild:()=>created++};
 const badge={style:{},setAttribute(){},removeAttribute(){},getAttribute(){return null}};
 const c={findMessageMetricsHost:()=>host,isPluginEnabled:()=>true,knownTurnMetrics:new Map([['id',{turnUsage:{stepCount:1,model:'fixture'}}]]),getMessageEntryId:()=> 'id',formatTurnUsageText:()=> 'fixture',formatModelDisplayName:()=> 'fixture',renderTurnUsageHTML:()=> '',usageTooltip:{__currentBadge:stale},hideUsageTooltip:()=>hidden++,document:{querySelectorAll:()=>[{}],createElement:()=>badge}};
 vm.createContext(c);vm.runInContext(declaration('clearTurnUsageBadge')+'\n'+declaration('syncAllUsageBadges')+'\nglobalThis.sync=syncAllUsageBadges;',c);
 c.sync();assert.equal(removed,1);assert.equal(hidden,1);assert.equal(created,0);native=false;c.sync();assert.equal(created,1);
});
