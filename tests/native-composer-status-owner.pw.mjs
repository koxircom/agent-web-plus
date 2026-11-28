import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(`${root}/package.json`);
const { build } = require('esbuild');
const { chromium } = require('playwright');
const ts = require('typescript');
const legacySource = readFileSync(new URL('../enhancements/modules/05-composer-and-input-workflow.js', import.meta.url), 'utf8');
const legacyAst = ts.createSourceFile('legacy.js', legacySource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const wanted = new Set(['extractTopLevelJsonBlocks', 'sanitizeGoalInlineText', 'cleanupStatusText', 'formatComposerModesStatusText', 'syncComposerModesBottomStatus']);
const legacyFunctions = [];
function visit(node) { if (ts.isFunctionDeclaration(node) && wanted.has(node.name?.text)) legacyFunctions.push(node.getText(legacyAst)); ts.forEachChild(node, visit); }
visit(legacyAst);
assert.equal(legacyFunctions.length, wanted.size);
const legacyHarness = `(() => {
const ALLOWED_COMPOSER_MODE_KEYS = new Set(['version','mode','goal','toolsBeforePlan','pausePending','paused','goalElapsedMs','goalActiveSinceMs']);
const composerModesTextNodeMap=new Map(), composerModesAttrMap=new Map(), composerModesStateMap=new Map();
let isCleaningComposerModesStatus=false, lastComposerGoalMismatchKey=null;
const nativeComposerModeStore=null, isPluginEnabled=()=>true, ensureComposerModesStatusObserver=()=>{},
  getEffectiveComposerSessionId=()=>null, getCurrentSessionId=()=>null, syncComposerGoalBar=()=>{};
${legacyFunctions.join('\n')}
syncComposerModesBottomStatus();
})()`;
const bundle = await build({
  stdin: { resolveDir: root, loader: 'tsx', contents: `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {ExtensionStatusBar} from './components/ExtensionStatusBar';
import {I18nProvider} from './hooks/useI18n';
const mode = '{"version":1,"mode":"plan"}';
function App() {
  const [text, setText] = React.useState('LSP ready | ' + mode + ' | Mail ready');
  window.fixture = {setText};
  return <I18nProvider><ExtensionStatusBar statuses={[{key:'other',text}]} /></I18nProvider>;
}
createRoot(document.getElementById('root')).render(<App/>);` },
  bundle: true, write: false, format: 'iife', outdir: '/fixture',
  loader: { '.css': 'empty', '.svg': 'text', '.png': 'empty', '.woff2': 'empty' },
  alias: { '@': root }, define: { 'process.env.NODE_ENV': '"production"' },
});
const server = createServer((req, res) => {
  if (req.url === '/bundle.js') { res.setHeader('content-type', 'text/javascript'); return res.end(bundle.outputFiles[0].text); }
  res.setHeader('content-type', 'text/html'); res.end('<!doctype html><div id="root"></div><script src="/bundle.js"></script>');
});
let browser;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: true, ...(process.env.AWP_TEST_CHROMIUM_PATH ? { executablePath: process.env.AWP_TEST_CHROMIUM_PATH } : {}), args: ['--no-sandbox'] });
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    await page.addInitScript(() => localStorage.setItem('pi-enh-settings-v1', JSON.stringify({features:{'composer-modes':{enabled:true}}})));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const line = page.locator('.extension-status-line');
    await line.waitFor();
    assert.equal(await line.innerText(), 'LSP ready | Mail ready');
    assert.equal(await line.getAttribute('aria-label'), 'LSP ready | 计划模式 | Mail ready');
    assert.equal(await line.getAttribute('data-pi-native-composer-status-owner'), 'true');
    await page.evaluate(() => { localStorage.setItem('pi-enh-settings-v1', JSON.stringify({features:{'composer-modes':{enabled:false}}})); window.dispatchEvent(new Event('pi-native-composer-preferences-change')); });
    await page.waitForFunction(() => document.querySelector('.extension-status-line')?.textContent?.includes('"version"'));
    assert.match(await line.innerText(), /"version":1/);
    await page.evaluate(() => { localStorage.setItem('pi-enh-settings-v1', JSON.stringify({features:{'composer-modes':{enabled:true}}})); window.dispatchEvent(new Event('pi-native-composer-preferences-change')); });
    await page.waitForFunction(() => !document.querySelector('.extension-status-line')?.textContent?.includes('"version"'));
    const unrelated = 'LSP {"version":1,"mode":"plan","other":true} ready';
    await page.evaluate(value => window.fixture.setText(value), unrelated);
    await page.waitForFunction(value => document.querySelector('.extension-status-line')?.textContent === value, unrelated);
    assert.equal(await line.innerText(), unrelated);
    if (width === 390) {
      const result = await page.evaluate(harness => {
        const raw = 'LSP | {"version":1,"mode":"plan"} | Mail';
        const native = document.querySelector('.extension-status-line');
        native.querySelector('.extension-status-text').textContent = raw;
        native.setAttribute('title', raw);
        const legacy = document.createElement('div');
        legacy.className = 'extension-status-line'; legacy.setAttribute('role', 'status'); legacy.setAttribute('title', raw);
        legacy.innerHTML = '<span class="extension-status-text"></span>';
        legacy.firstChild.textContent = raw;
        document.body.append(legacy);
        (0, eval)(harness);
        return { nativeText: native.textContent, nativeTitle: native.title, legacyText: legacy.textContent, legacyTitle: legacy.title };
      }, legacyHarness);
      assert.deepEqual(result, {
        nativeText: 'LSP | {"version":1,"mode":"plan"} | Mail', nativeTitle: 'LSP | {"version":1,"mode":"plan"} | Mail',
        legacyText: 'LSP | Mail', legacyTitle: 'LSP | 计划模式 | Mail',
      });
    }
    await page.close();
  }
  console.log('native composer status: mixed content, preferences, unrelated JSON passed');
} finally {
  await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
