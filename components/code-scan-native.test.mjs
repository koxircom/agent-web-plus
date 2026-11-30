import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const jiti=createJiti(import.meta.url,{jsx:{runtime:'automatic'},tsconfigPaths:true});
const {MarkdownBody}=await jiti.import('./MarkdownBody.tsx');
const {CodeBody}=await jiti.import('./MermaidBlock.tsx');
const {I18nProvider}=await jiti.import('@/hooks/useI18n');
const render=child=>renderToStaticMarkup(React.createElement(I18nProvider,null,child));
function protectedTag(html,tag){
 const tags=[...html.matchAll(new RegExp('<'+tag+'\\b[^>]*>','g'))].map(x=>x[0]);assert.ok(tags.length,`missing ${tag}`);
 for(const value of tags){assert.match(value,/data-pi-native-code-guard="true"/);assert.match(value,/translate="no"/);assert.match(value,/data-no-translate="true"/);assert.match(value,/spellcheck="false"/i)}
}
test('native inline Markdown owns its scan protection',async()=>{render(React.createElement(MarkdownBody,null,'warmup'));await new Promise(r=>setTimeout(r,50));const html=render(React.createElement(MarkdownBody,null,'Inline `syntheticCode` here.'));protectedTag(html,'code')});
test('native streaming code owns protection on pre and code',()=>{const html=render(React.createElement(CodeBody,{code:'let value = 1',lang:'javascript',isStreaming:true}));protectedTag(html,'pre');protectedTag(html,'code')});
test('native highlighted code owns protection on pre and code',async()=>{const {default:Prism}=await jiti.import('react-syntax-highlighter/dist/esm/prism-async-light');await Prism.preload();await Prism.loadLanguage('javascript');const html=render(React.createElement(CodeBody,{code:'let value = 1',lang:'javascript'}));protectedTag(html,'pre');protectedTag(html,'code')});
test('legacy scanner leaves native owners alone and restores legacy attributes',async()=>{
 const fs=await import('node:fs/promises'),ts=(await import('typescript')).default;const source=await fs.readFile(new URL('../enhancements/modules/06-chat-view-and-tool-cards.js',import.meta.url),'utf8');const ast=ts.createSourceFile('legacy.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);const wanted=new Set(['CODE_SCAN_GUARD_MARKER','CODE_SCAN_GUARD_ATTRIBUTES','protectCodeBlockElement','restoreCodeBlockScanAttributes']);const nodes=[];
 const visit=n=>{if(ts.isFunctionDeclaration(n)&&n.name&&wanted.has(n.name.text))nodes.push(n.getText(ast));if(ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>wanted.has(d.name.getText(ast))))nodes.push(n.getText(ast));ts.forEachChild(n,visit)};visit(ast);assert.equal(nodes.length,4);
 const make=initial=>{const attrs=new Map(Object.entries(initial));return{hasAttribute:k=>attrs.has(k),getAttribute:k=>attrs.get(k)??null,setAttribute:(k,v)=>attrs.set(k,String(v)),removeAttribute:k=>attrs.delete(k),snapshot:()=>Object.fromEntries(attrs)}};
 const native=make({'data-pi-native-code-guard':'true',translate:'no'}),legacy=make({translate:'yes',spellcheck:'true'}),doc={querySelectorAll:()=>[legacy]};const {protect,restore}=new Function('document',nodes.join('\n')+'\nreturn {protect:protectCodeBlockElement,restore:restoreCodeBlockScanAttributes};')(doc);
 protect(native);assert.deepEqual(native.snapshot(),{'data-pi-native-code-guard':'true',translate:'no'});protect(legacy);assert.equal(legacy.getAttribute('translate'),'no');assert.equal(legacy.getAttribute('spellcheck'),'false');restore();assert.deepEqual(legacy.snapshot(),{translate:'yes',spellcheck:'true'});
});
