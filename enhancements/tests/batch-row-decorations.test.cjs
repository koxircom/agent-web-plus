'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(process.env.BATCH_DECORATION_SOURCE||path.join(__dirname,'../modules/02-plugin-registry-and-settings-schema.js'),'utf8');
const native=fs.readFileSync(path.join(__dirname,'../../components/SessionSidebar.tsx'),'utf8');
const styles=fs.readFileSync(path.join(__dirname,'../../app/enhancements.css'),'utf8');
function extract(name,next){const start=source.indexOf('  function '+name+'('),end=source.indexOf('\n  '+next,start);assert(start>=0&&end>start);return source.slice(start,end)}
function fixture({type='checkbox',editing=false}={}){
 const removed=[],parent={};
 const badge={parentElement:parent,textContent:'',getAttribute(){return null},setAttribute(){},remove(){removed.push('model')}};
 const count={parentElement:parent,nextSibling:badge},input={type};
 const row={querySelector(selector){if(selector==='input')return input;if(selector==='input:not([type="checkbox"])')return type==='checkbox'?null:input;if(selector==='.pi-enh-session-model-badge')return badge;return null},getAttribute(k){return k==='data-pi-enh-editing'?(editing?'true':null):null}};
 const context={document:{createElement(){throw Error('existing model identity must be retained')}},isPluginEnabled:()=>true,findSessionMessageCountElement:()=>count};
 vm.createContext(context);vm.runInContext(extract('renderSessionModelLabel','async function fetchSessionModelMetadata'),context);
 return {removed,badge,run(){context.renderSessionModelLabel(row,{provider:'test',modelId:'GPT-6.1',thinkingLevel:'high'})}};
}
test('a batch checkbox retains model/thinking metadata',()=>{const f=fixture();f.run();assert.deepEqual(f.removed,[]);assert.equal(f.badge.textContent,'GPT-6.1 · high')});
test('a real rename input still hides model metadata',()=>{const f=fixture({type:'text'});f.run();assert.deepEqual(f.removed,['model'])});
test('the explicit rename flag still hides model metadata even with a checkbox',()=>{const f=fixture({editing:true});f.run();assert.deepEqual(f.removed,['model'])});
test('React owns native tags and addons in batch mode; no legacy input-based node deletion survives',()=>{
 assert.equal(/function (?:syncSessionTagsRow|removeSessionTagsRowAll|syncSessionOdooAddonsRow|removeSessionOdooAddonsAll)\b/.test(source),false);
 assert.match(native,/className="pi-enh-session-tags-row"/);
 assert.match(native,/className="pi-enh-session-odoo-addons"/);
 assert.match(native,/type="checkbox"/);
 assert.equal(/\.pi-enh-session-row-host > input\s*\{/.test(styles),false,'rename width/flex rules must never stretch batch checkboxes');
 assert.match(styles,/\.pi-enh-session-row-host > input:not\(\[type="checkbox"\]\)/);
});
