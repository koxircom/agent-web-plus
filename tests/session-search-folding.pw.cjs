const esbuild = require('esbuild');
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const assert = require('assert/strict');
const path = require('path');
const root = path.resolve(__dirname, '..');
const tempRoot = process.env.TMPDIR || path.join(root, 'tmp');
fs.mkdirSync(tempRoot, { recursive: true });
const dir = fs.mkdtempSync(path.join(tempRoot, 'awp-search-fold-'));
esbuild.buildSync({ entryPoints: [path.join(__dirname, 'session-search-folding.fixture.tsx')], outfile: path.join(dir, 'fixture.js'), bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', alias: { '@': root }, nodePaths: [path.join(root, 'node_modules')], loader: { '.css': 'empty' } });
const server = http.createServer((req, res) => {
  if (req.url === '/fixture.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(fs.readFileSync(path.join(dir, 'fixture.js'))); return; }
  if (req.url === '/enhancements.css') { res.writeHead(200, { 'content-type': 'text/css' }); res.end(fs.readFileSync(path.join(root, 'app/enhancements.css'))); return; }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/enhancements.css"><div id="root"></div><script src="/fixture.js"></script>');
});

(async () => {
  let browser;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}), args: ['--no-sandbox'] });
    for (const engine of ['pi', 'codex']) for (const width of [390, 1024]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      await page.evaluate(engine => window.renderSearch(true, engine), engine);
      await page.waitForSelector('[data-search-session-id="p2"]', { state: 'attached' });

      const requestCount = () => page.evaluate(() => window.searchRequests.length);
      const waitForRequestCount = count => page.waitForFunction(count => window.searchRequests.length >= count, count);
      const resultIds = () => page.locator('button[data-pi-native-search-result]').evaluateAll(items => items.map(item => item.dataset.searchSessionId));
      const waitForResultIds = expected => page.waitForFunction(expected => JSON.stringify(Array.from(document.querySelectorAll('button[data-pi-native-search-result]'), item => item.dataset.searchSessionId)) === JSON.stringify(expected), expected);
      const filter = name => page.getByRole('button', { name, exact: true });
      const resultCount = () => page.locator('.pi-enh-search-results-container [role="status"]').first().innerText();

      const title = page.locator('[data-search-session-id="c1"] [data-pi-native-search-title]');
      assert.equal(await title.innerText(), 'Needle <tag> & needle');
      assert.deepEqual(await title.locator('mark').allTextContents(), ['Needle', 'needle']);
      assert.equal(await title.locator('tag').count(), 0);
      const row = page.locator('[data-pi-native-search-row]').filter({has: page.locator('[data-search-session-id="c1"]')});
      const result = row.locator('button[data-search-session-id="c1"]');
      const snippet = result.locator('.wrap-anywhere');
      assert.equal(await snippet.innerText(), 'before needle <tag> needle');
      assert.deepEqual(await snippet.locator('mark').allTextContents(), ['needle', 'needle']);
      assert.equal(await snippet.locator('tag').count(), 0);
      assert.equal(await result.locator('button').count(), 0);
      assert.equal(await row.locator('.pi-enh-snip-counter').innerText(), '1/4');
      await row.getByRole('button', {name:'下一处匹配'}).click();
      assert.equal(await row.locator('.pi-enh-snip-counter').innerText(), '2/4');
      assert.equal(await row.locator('mark.is-focused-mark').innerText(), 'needle');
      await result.focus();
      await page.keyboard.press('ArrowDown');
      assert.equal(await row.locator('.pi-enh-snip-counter').innerText(), '3/4');
      assert.equal(await page.evaluate(() => window.lookupCount), 0);
      await result.hover();
      await page.evaluate(() => { document.body.tabIndex = -1; document.body.focus(); });
      await page.keyboard.press('ArrowDown');
      assert.equal(await row.locator('.pi-enh-snip-counter').innerText(), '4/4');
      await page.evaluate(() => { const input = document.createElement('input'); input.id = 'typing-check'; document.body.appendChild(input); input.focus(); });
      await page.keyboard.press('ArrowUp');
      assert.equal(await row.locator('.pi-enh-snip-counter').innerText(), '4/4');
      await page.evaluate(engine => window.renderSearch(true, engine, '<tag>'), engine);
      await page.waitForFunction(() => document.querySelector('[data-search-session-id="c1"] [data-pi-native-search-title] mark')?.textContent === '<tag>');
      assert.deepEqual(await title.locator('mark').allTextContents(), ['<tag>']);

      const legacy = fs.readFileSync(path.join(root, 'enhancements/modules/03-session-cache-and-sync-engine.js'), 'utf8');
      const highlightStart = legacy.indexOf('  function highlightSearchResultsKeywords() {');
      const highlightEnd = legacy.indexOf('\n  function navigateCardSnippets(', highlightStart);
      assert.ok(highlightStart >= 0 && highlightEnd > highlightStart);
      await page.addScriptTag({ content: `function getSessionSearchInput(){return {value:'<tag>'}};${legacy.slice(highlightStart, highlightEnd)};window.runLegacyHighlight=highlightSearchResultsKeywords;` });
      await title.evaluate(el => { const badge = document.createElement('span'); badge.className = 'pi-enh-search-archived-badge'; badge.textContent = '已归档'; el.appendChild(badge); });
      await page.evaluate(() => window.runLegacyHighlight());
      assert.equal(await title.locator('.pi-enh-search-archived-badge').count(), 1);
      assert.deepEqual(await title.locator('mark').allTextContents(), ['<tag>']);
      assert.deepEqual(await snippet.locator('mark.pi-enh-search-highlight').allTextContents(), ['<tag>']);
      await page.evaluate(engine => window.renderSearch(true, engine), engine);
      await page.waitForFunction(() => document.querySelectorAll('[data-search-session-id="c1"] [data-pi-native-search-title] mark').length === 2);

      // The legacy filter must not style or hide React-owned rows; React owns
      // both tag membership and the result count from the shared snapshot.
      assert.equal(await page.locator('[data-pi-native-tag-filter-host="true"]').count(), 1);
      const filterStart = legacy.indexOf('  function filterSearchResultsByTag() {');
      const filterEnd = legacy.indexOf('\n  let activeSearchFocusedCard', filterStart);
      assert.ok(filterStart >= 0 && filterEnd > filterStart);
      await page.addScriptTag({content: `let activeSessionFilterTagId='kept';function readSessionTagMappings(){return {c2:['kept']}};${legacy.slice(filterStart, filterEnd)};window.testLegacyTagFilter=(value)=>{activeSessionFilterTagId=value;filterSearchResultsByTag()};`});
      await page.evaluate(() => window.testLegacyTagFilter('kept'));
      assert.equal(await row.isVisible(), true);
      assert.equal(await page.locator('[data-search-session-id="c2"]').isVisible(), true);
      assert.equal(await row.evaluate(el => el.style.display), '');
      await page.evaluate(() => window.testLegacyTagFilter('all'));
      assert.equal(await row.isVisible(), true);

      // The evented snapshot updates without repeated requests on no-op events
      // or ordinary React rerenders.
      let requests = await requestCount();
      await page.evaluate(engine => window.renderSearch(true, engine), engine);
      await page.evaluate(() => window.dispatchEvent(new Event('pi:session-tag-filter-change')));
      await page.waitForTimeout(160);
      assert.equal(await requestCount(), requests);
      assert.deepEqual(await resultIds(), ['c1','a1','p1','c2','p2','a2']);
      assert.equal(await page.locator('.pi-enh-session-tag-filter-bar').count(), 1);
      assert.equal(await filter('全部').getAttribute('aria-pressed'), 'true');

      // all -> tag A -> tag B -> all, with counts recalculated from filtered rows.
      await filter('保留').focus();
      assert.notEqual(await filter('保留').evaluate(el => getComputedStyle(el).outlineStyle), 'none');
      await page.keyboard.press('Enter');
      await waitForRequestCount(++requests);
      await waitForResultIds(['c2']);
      assert.match(await resultCount(), /1 (?:matching conversations|个匹配的对话)/);
      assert.equal(await filter('保留').getAttribute('aria-pressed'), 'true');
      await filter('另一类').click();
      await waitForRequestCount(++requests);
      await waitForResultIds(['p1']);
      assert.match(await resultCount(), /1 (?:matching conversations|个匹配的对话)/);
      await filter('另一类').click();
      await waitForRequestCount(++requests);
      await waitForResultIds(['c1','a1','p1','c2','p2','a2']);
      assert.match(await resultCount(), /6 (?:matching conversations|个匹配的对话)/);

      // An empty membership produces the empty result state and removes stale groups.
      await filter('无匹配').click();
      await waitForRequestCount(++requests);
      await waitForResultIds([]);
      assert.match(await resultCount(), /No matching conversations|没有匹配的对话/);
      assert.equal(await page.locator('[data-toggle-group="project"], [data-toggle-group="archived"]').count(), 0);
      await filter('全部').click();
      await waitForRequestCount(++requests);
      await waitForResultIds(['c1','a1','p1','c2','p2','a2']);

      // Search open always exposes the bar; closed search exposes it only for a non-all filter.
      await filter('保留').click();
      await waitForRequestCount(++requests);
      await waitForResultIds(['c2']);
      await page.evaluate(engine => window.renderSearch(false, engine), engine);
      await page.getByText('closed').waitFor();
      assert.equal(await page.locator('.pi-enh-session-tag-filter-bar').count(), 1);
      await page.evaluate(engine => window.renderSearch(true, engine), engine);
      await waitForResultIds(['c2']);
      await filter('保留').click();
      await waitForRequestCount(++requests);
      await waitForResultIds(['c1','a1','p1','c2','p2','a2']);
      await page.evaluate(engine => window.renderSearch(false, engine), engine);
      await page.getByText('closed').waitFor();
      assert.equal(await page.locator('.pi-enh-session-tag-filter-bar').count(), 0);

      // Mapping changes under an active tag refetch; definition changes update
      // the label but do not refetch when the selected membership is unchanged.
      await page.evaluate(engine => window.renderSearch(true, engine), engine);
      await filter('保留').click();
      await waitForRequestCount(++requests);
      await waitForResultIds(['c2']);
      await page.evaluate(() => {
        const state=window.searchTagState;
        state.mappings.c1=['special<&"','kept'];
        delete state.mappings.c2;
        window.dispatchEvent(new Event('pi:session-tag-filter-change'));
      });
      await waitForRequestCount(++requests);
      await waitForResultIds(['c1']);
      await page.evaluate(() => {
        window.searchTagState.tags[0].name='保留 <更新> & 确认';
        window.dispatchEvent(new Event('pi:session-tag-filter-change'));
      });
      await page.getByRole('button', {name:'保留 <更新> & 确认', exact:true}).waitFor();
      await page.waitForTimeout(160);
      assert.equal(await requestCount(), requests);

      // A plugin switch refreshes the bar and the result membership from the
      // same snapshot. It also changes query identity exactly once per change.
      await page.evaluate(() => { window.searchTagState.enabled=false; window.dispatchEvent(new Event('pi:session-tag-filter-change')); });
      await waitForRequestCount(++requests);
      await waitForResultIds(['c1','a1','p1','c2','p2','a2']);
      assert.equal(await page.locator('.pi-enh-session-tag-filter-bar').count(), 0);
      await page.evaluate(() => { window.searchTagState.enabled=true; window.dispatchEvent(new Event('pi:session-tag-filter-change')); });
      await waitForRequestCount(++requests);
      await waitForResultIds(['c1']);
      assert.equal(await page.locator('.pi-enh-session-tag-filter-bar').count(), 1);

      // A result from an earlier tag request can resolve late but cannot replace
      // the current tag's result snapshot.
      await page.evaluate(() => { window.deferNextSearch=true; window.searchTagState.mappings.c2=['kept']; window.dispatchEvent(new Event('pi:session-tag-filter-change')); });
      await waitForRequestCount(++requests);
      await page.waitForFunction(() => window.pendingSearches.length === 1);
      await filter('另一类').click();
      await waitForRequestCount(++requests);
      await waitForResultIds(['p1']);
      assert.equal(await page.evaluate(() => window.searchRequests.at(-2).signal.aborted), true);
      await page.evaluate(() => window.pendingSearches[0].resolve(new Response(JSON.stringify({results:[window.fixtureRows[5]],truncated:false}),{headers:{'content-type':'application/json'}})));
      await page.waitForTimeout(50);
      assert.deepEqual(await resultIds(), ['p1']);

      // Special tag ids and names are rendered as text and remain selectable.
      await filter('另一类').click();
      await waitForRequestCount(++requests);
      await waitForResultIds(['c1','a1','p1','c2','p2','a2']);
      await page.getByRole('button', {name:'特殊 <标签> & "引用"', exact:true}).click();
      await waitForRequestCount(++requests);
      await waitForResultIds(['c1','p2']);
      assert.equal(await page.locator('[data-pi-native-tag-filter-host="true"]').count(), 1);

      // Filtering happens before project/archive grouping, so headers and their
      // counts reflect only the selected tag's rows and folding stays usable.
      await filter('全部').click();
      await waitForRequestCount(++requests);
      await waitForResultIds(['c1','a1','p1','c2','p2','a2']);
      await filter('项目与归档').click();
      await waitForRequestCount(++requests);
      await waitForResultIds(['a1','p1']);
      const project = page.locator('[data-toggle-group="project"]');
      const archive = page.locator('[data-toggle-group="archived"]');
      assert.equal(await project.count(), 1);
      assert.equal(await archive.count(), 1);
      assert.match(await project.innerText(), /1 个匹配/);
      assert.match(await archive.innerText(), /1 个匹配/);
      await project.click();
      assert.equal(await page.locator('[data-search-session-id="p1"]').isVisible(), false);
      await archive.focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('[data-search-session-id="a1"]').isVisible(), false);
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('[data-search-session-id="a1"]').isVisible(), true);
      await project.click();
      assert.equal(await page.locator('[data-search-session-id="p1"]').isVisible(), true);

      requests = await requestCount();
      await page.evaluate(() => { window.foldEnabled=false; window.dispatchEvent(new Event('pi:session-search-preferences-change')); });
      await project.waitFor({ state: 'detached' });
      assert.equal(await page.locator('[data-search-session-id="p1"]').isVisible(), true);
      await page.evaluate(() => { window.foldEnabled=true; window.dispatchEvent(new Event('pi:session-search-preferences-change')); });
      await project.waitFor({ state: 'attached' });
      assert.equal(await requestCount(), requests);

      await filter('全部').click();
      await waitForRequestCount(++requests);
      await waitForResultIds(['c1','a1','p1','c2','p2','a2']);
      await page.waitForFunction(() => document.querySelector('[data-toggle-group="archived"]')?.getAttribute('aria-expanded') === 'true');
      assert.match(await page.locator('[data-toggle-group="project"]').innerText(), /2 个匹配/);
      assert.match(await page.locator('[data-toggle-group="archived"]').innerText(), /2 个匹配/);

      const archivedRow = page.locator('[data-pi-native-search-row]').filter({has:page.locator('[data-search-session-id="a1"]')});
      const restore = archivedRow.locator('button.pi-native-search-restore');
      const archiveLegacy = fs.readFileSync(path.join(root, 'enhancements/modules/04-sidebar-and-session-management.js'), 'utf8');
      const archiveStart = archiveLegacy.indexOf('  function syncSearchResultsArchivedDecoration() {');
      const archiveEnd = archiveLegacy.indexOf('\n  function isMobileSessionRenameDisabled(', archiveStart);
      assert.ok(archiveStart >= 0 && archiveEnd > archiveStart);
      await page.addScriptTag({content:`function isPluginEnabled(){return true};const ARCHIVED_SESSION_STORAGE_KEY='fixture';function readStoredSessionIds(){return new Set(['a1','a2'])};${archiveLegacy.slice(archiveStart,archiveEnd)};window.syncLegacyArchive=syncSearchResultsArchivedDecoration;`});
      await page.evaluate(() => window.syncLegacyArchive());
      assert.equal(await archivedRow.locator('.pi-enh-search-archived-badge').count(), 1);
      assert.equal(await archivedRow.locator('.pi-enh-search-restore-btn').count(), 0);
      assert.equal(await archivedRow.locator('button[data-search-session-id] button').count(), 0);
      assert.equal(await restore.innerText(), '还原');
      await archivedRow.hover();
      await restore.evaluate(el => { el.click(); el.click(); });
      assert.equal(await restore.isDisabled(), true);
      assert.deepEqual(await page.evaluate(() => window.restoreCalls), ['a1']);
      await page.evaluate(() => window.resolveRestore({ok:false,error:'还原待确认'}));
      await archivedRow.getByRole('status').getByText('还原待确认').waitFor();
      assert.equal(await archivedRow.locator('.pi-enh-search-archived-badge').count(), 1);
      assert.deepEqual(await page.evaluate(() => window.restoreCalls), ['a1']);
      await page.evaluate(() => { window.restoreMode='success'; });
      await restore.click();
      await restore.waitFor({state:'detached'});
      assert.deepEqual(await page.evaluate(() => window.restoreCalls), ['a1','a1']);
      await page.evaluate(() => { window.archivedIds.add('a1'); window.dispatchEvent(new Event('pi-enh:archive-state-changed')); });
      await restore.waitFor({state:'attached'});
      await page.waitForFunction(() => !document.querySelector('[data-search-session-id="a1"]')?.closest('[data-pi-native-search-row]')?.querySelector('.pi-native-search-restore')?.disabled);
      assert.equal(await restore.isEnabled(), true);
      await page.evaluate(() => { window.archiveEnabled=false; window.dispatchEvent(new Event('pi:session-search-preferences-change')); });
      await restore.waitFor({state:'detached'});
      assert.equal(await archivedRow.locator('.pi-enh-search-archived-badge').count(), 0);
      await page.evaluate(() => { window.archiveEnabled=true; window.dispatchEvent(new Event('pi:session-search-preferences-change')); });
      await restore.waitFor({state:'attached'});
      assert.deepEqual(errors, []);
      await page.close();
      console.log(JSON.stringify({ engine, width, tags: true, staleRequest: true, emptyCount: true, projectFold: true, archiveKeyboard: true, pluginToggle: true, closeReopen: true }));
    }
  } finally {
    if (browser) await browser.close();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(e => { console.error(e.stack); process.exitCode = 1; });
