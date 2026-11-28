const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const handoff = '/home/koxir/Work/awp-handoff-20261123';
const localBrowser = path.join(handoff, 'browsers/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell');
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || (fs.existsSync(localBrowser) ? localBrowser : undefined);
const browserLibs = [
  path.join(handoff, 'browser-libs/usr/lib/x86_64-linux-gnu'),
  path.join(handoff, 'browser-libs/lib/x86_64-linux-gnu'),
].join(':');

const bundle = esbuild.buildSync({
  entryPoints: [path.join(__dirname, 'tab-status-native.fixture.tsx')],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  jsx: 'automatic',
  alias: { '@': root },
  nodePaths: [path.join(root, 'node_modules')],
});

function sessionId(engine, name) {
  return engine === 'codex' ? `codex:${name}` : name;
}

function makeEnvelope(engine, { running = [], pending = [], unread = [], uncertain = [] } = {}) {
  const ids = ['a-running', 'a-waiting', 'b-running', 'b-uncertain'];
  const rows = ids.map((name) => {
    const project = name.startsWith('a-') ? 'A' : 'B';
    return {
      id: sessionId(engine, name),
      cwd: `/workspace/${project}`,
      projectRoot: `/workspace/${project}`,
      projectKey: `project-${project}`,
    };
  });
  const runningIds = running.map(name => sessionId(engine, name));
  const pendingIds = new Set(pending);
  const uncertainIds = new Set(uncertain);
  const unreadIds = unread.map(name => sessionId(engine, name));
  const executions = ids.map(name => ({
    sessionId: sessionId(engine, name),
    state: uncertainIds.has(name) ? 'unknown' : running.includes(name) ? 'running' : 'ended',
  }));
  const interactions = ids.map(name => ({
    sessionId: sessionId(engine, name),
    pendingRequests: pendingIds.has(name) ? [{ id: `request-${name}`, method: 'input' }] : [],
  }));
  return {
    engine,
    unreadKnown: true,
    unreadSessionIds: unreadIds,
    catalog: rows,
    payload: {
      runningSessionIds: runningIds,
      statusSnapshot: { version: 1, epoch: 'synthetic-epoch', revision: 1, executions },
      interactionState: { version: 1, sessions: interactions },
    },
  };
}

async function iconState(page) {
  return page.locator('link[rel~="icon"]').evaluate(link => {
    const href = link.href;
    const svgText = decodeURIComponent(href.slice(href.indexOf(',') + 1));
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const svg = doc.documentElement;
    const ring = svg.querySelector('[data-status-ring="true"]');
    const dot = svg.querySelector('[data-completed-dot="true"]');
    const unknownRing = svg.querySelector('circle[stroke-dasharray]');
    return {
      type: link.type,
      sizes: link.sizes.value,
      engine: svg.getAttribute('data-brand-engine'),
      status: svg.getAttribute('data-brand-status'),
      completion: svg.getAttribute('data-completion-status'),
      ringColor: ring?.getAttribute('stroke') ?? null,
      hasDot: !!dot,
      dotFill: dot?.getAttribute('fill') ?? null,
      dotRadius: dot?.getAttribute('r') ?? null,
      unknownColor: unknownRing?.getAttribute('stroke') ?? null,
      unknownDash: unknownRing?.getAttribute('stroke-dasharray') ?? null,
    };
  });
}

async function renderAndPublish(page, engine, cwd, selected, envelope) {
  await page.evaluate(({ engine, cwd, selected, envelope }) => {
    window.renderTabStatusFixture(engine, cwd, selected);
    window.publishTabStatusFixture(envelope);
  }, { engine, cwd, selected, envelope });
}

(async () => {
  let browser;
  const observedRequests = [];
  try {
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      env: {
        ...process.env,
        LD_LIBRARY_PATH: [browserLibs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':'),
        ...(fs.existsSync(path.join(handoff, 'fontconfig-test.conf')) ? { FONTCONFIG_FILE: path.join(handoff, 'fontconfig-test.conf') } : {}),
      },
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    page.on('request', request => observedRequests.push(request.url()));
    await page.setContent('<!doctype html><html><head><title>isolated</title><link rel="icon" href="data:,baseline" type="image/x-icon" sizes="16x16"></head><body><div id="root"></div></body></html>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });

    const combinations = [
      { name: 'white ring', options: { running: ['a-running'] }, status: 'running', color: '#fff', dot: false },
      { name: 'white dot', options: { unread: ['a-running'] }, status: 'completed', color: null, dot: true },
      { name: 'white ring and dot', options: { running: ['a-running'], unread: ['a-running'] }, status: 'running', color: '#fff', dot: true },
      { name: 'orange ring', options: { pending: ['a-waiting'] }, status: 'attention', color: '#ff9a49', dot: false },
      { name: 'orange ring and white dot', options: { pending: ['a-waiting'], unread: ['a-waiting'] }, status: 'attention', color: '#ff9a49', dot: true },
    ];

    for (const engine of ['pi', 'codex']) {
      await page.evaluate(engine => window.renderTabStatusFixture(engine, '/workspace/A', engine === 'codex' ? 'codex:a-running' : 'a-running'), engine);
      await page.waitForFunction(engine => {
        const href = document.querySelector('link[rel~="icon"]')?.href ?? '';
        return href.startsWith('data:image/svg+xml,') && decodeURIComponent(href.slice(href.indexOf(',') + 1)).includes(`data-brand-engine="${engine}"`);
      }, engine);
      for (const combination of combinations) {
        const envelope = makeEnvelope(engine, combination.options);
        await renderAndPublish(page, engine, '/workspace/A', sessionId(engine, 'a-running'), envelope);
        await page.waitForFunction(expected => {
          const icon = document.querySelector('link[rel~="icon"]');
          if (!icon || !icon.href.startsWith('data:image/svg+xml,')) return false;
          const svg = decodeURIComponent(icon.href.slice(icon.href.indexOf(',') + 1));
          return svg.includes(`data-brand-status="${expected}"`);
        }, combination.status);
        const state = await iconState(page);
        assert.equal(state.engine, engine, `${engine} ${combination.name}: engine marker`);
        assert.equal(state.status, combination.status, `${engine} ${combination.name}: status marker`);
        assert.equal(state.ringColor, combination.color, `${engine} ${combination.name}: ring color`);
        assert.equal(state.hasDot, combination.dot, `${engine} ${combination.name}: unread dot`);
        assert.equal(state.dotFill, combination.dot ? '#fff' : null, `${engine} ${combination.name}: dot color`);
        assert.equal(state.dotRadius, combination.dot ? '11' : null, `${engine} ${combination.name}: dot size`);
        assert.equal(state.completion, combination.dot ? 'review-required' : 'clear', `${engine} ${combination.name}: review status`);
        assert.equal(state.type, 'image/svg+xml');
        assert.equal(state.sizes, 'any');
      }

      // A selected session from A paired with a transient B cwd stays unknown,
      // then the same authoritative packet converges once navigation settles.
      const selectedA = sessionId(engine, 'a-running');
      const runningA = makeEnvelope(engine, { running: ['a-running'] });
      await renderAndPublish(page, engine, '/workspace/B', selectedA, runningA);
      await page.waitForFunction(() => {
        const svg = decodeURIComponent(document.querySelector('link[rel~="icon"]').href.split(',').slice(1).join(','));
        return svg.includes('data-brand-status="unknown"');
      });
      let state = await iconState(page);
      assert.equal(state.unknownColor, '#71717a', `${engine}: mismatch uses neutral unknown marker`);
      assert.equal(state.unknownDash, '5 5');
      await renderAndPublish(page, engine, '/workspace/A', selectedA, runningA);
      await page.waitForFunction(() => {
        const svg = decodeURIComponent(document.querySelector('link[rel~="icon"]').href.split(',').slice(1).join(','));
        return svg.includes('data-brand-status="running"');
      });
      state = await iconState(page);
      assert.equal(state.engine, engine);
      assert.equal(state.ringColor, '#fff');

      // Uncertainty in B cannot erase A's known running marker; uncertainty in
      // A itself fails closed for A. These use only synthetic session IDs.
      await renderAndPublish(page, engine, '/workspace/A', selectedA,
        makeEnvelope(engine, { running: ['a-running'], uncertain: ['b-uncertain'] }));
      await page.waitForFunction(() => {
        const svg = decodeURIComponent(document.querySelector('link[rel~="icon"]').href.split(',').slice(1).join(','));
        return svg.includes('data-brand-status="running"');
      });
      state = await iconState(page);
      assert.equal(state.ringColor, '#fff', `${engine}: other-project unknown is isolated`);

      await renderAndPublish(page, engine, '/workspace/A', selectedA,
        makeEnvelope(engine, { running: ['a-running'], uncertain: ['a-waiting'] }));
      await page.waitForFunction(() => {
        const svg = decodeURIComponent(document.querySelector('link[rel~="icon"]').href.split(',').slice(1).join(','));
        return svg.includes('data-brand-status="unknown"');
      });
      state = await iconState(page);
      assert.equal(state.unknownColor, '#71717a', `${engine}: same-project unknown is not hidden`);
      console.log(JSON.stringify({ engine, combinations: combinations.length, mismatchConverged: true, sameProjectUnknown: true, otherProjectUnknownIsolated: true }));
    }
    assert.deepEqual(observedRequests, [], 'fixture made no HTTP(S) requests');
    await context.close();
    console.log(JSON.stringify({ chromium: browser.version(), externalRequests: observedRequests.length, actualSessions: false }));
  } finally {
    await browser?.close();
  }
})().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
