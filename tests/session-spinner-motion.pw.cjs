const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const globalsCss = fs.readFileSync(path.join(__dirname, '../app/globals.css'), 'utf8');
const start = globalsCss.indexOf('/* Unified trailing status slot');
const end = globalsCss.indexOf('/* Unread completed session indicator:');
assert.ok(start >= 0 && end > start, 'Could not slice trailing indicator CSS');
const indicatorCss = globalsCss.slice(start, end);

const markup = `<span class="pi-running-session-indicator pi-session-trailing-slot" data-pi-session-status="running" title="运行中 · 1m" aria-label="运行中"><svg class="pi-running-session-dots" width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="5" r="1.85" class="pi-running-dot pi-running-dot-1" /><circle cx="11" cy="5" r="1.85" class="pi-running-dot pi-running-dot-2" /><circle cx="11" cy="11" r="1.85" class="pi-running-dot pi-running-dot-3" /><circle cx="5" cy="11" r="1.85" class="pi-running-dot pi-running-dot-4" /></svg></span>`;

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
    await page.setContent(`<style>:root {--accent:#f4f4f5;--text-dim:#8b8f99} body{background:#222;padding:24px} ${indicatorCss}</style>${markup}`);
    const frame = page.locator('.pi-running-session-indicator');
    const dot1 = page.locator('.pi-running-dot-1');
    const dot2 = page.locator('.pi-running-dot-2');
    assert.equal(await page.locator('.pi-running-dot').count(), 4);
    for (const [mode, expectedDuration] of [['no-preference', '2.4s'], ['reduce', '4.8s']]) {
      await page.emulateMedia({ reducedMotion: mode });
      await page.waitForTimeout(150);
      const first = await dot1.evaluate(e => ({ opacity: getComputedStyle(e).opacity, transform: getComputedStyle(e).transform, name: getComputedStyle(e).animationName, duration: getComputedStyle(e).animationDuration }));
      const secondDot = await dot2.evaluate(e => getComputedStyle(e).opacity);
      const imageA = await frame.screenshot();
      await page.waitForTimeout(650);
      const later = await dot1.evaluate(e => ({ opacity: getComputedStyle(e).opacity, transform: getComputedStyle(e).transform }));
      const imageB = await frame.screenshot();
      assert.equal(first.name, 'pi-running-dot-marquee');
      assert.equal(first.duration, expectedDuration);
      assert.notEqual(first.opacity, secondDot, `${mode}: dots must be staggered in phase`);
      assert.notEqual(first.opacity, later.opacity, `${mode}: dot opacity must animate over time`);
      assert.notEqual(crypto.createHash('sha256').update(imageA).digest('hex'), crypto.createHash('sha256').update(imageB).digest('hex'), `${mode}: rendered pixels must change`);
      console.log(`${mode}: marquee phase & pixels animate; duration ${expectedDuration}`);
    }
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exit(1); });
