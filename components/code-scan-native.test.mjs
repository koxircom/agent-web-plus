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
test('legacy code-scan runtime and chat-view engine are retired', async () => {
  const fs = await import('node:fs');
  assert.equal(fs.existsSync(new URL('../lib/enhancements-runtime', import.meta.url)), false);
  assert.equal(fs.existsSync(new URL('../lib/native-chat-view-engine.ts', import.meta.url)), false);
  assert.equal(fs.existsSync(new URL('../lib/native-chat-view', import.meta.url)), false);
});
