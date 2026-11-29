/**
 * Three-viewport layout and sibling button alignment regression check.
 *
 * Usage:
 *   AWP_URL=http://127.0.0.1:30140 node e2e/responsive-alignment.mjs
 *   AWP_URL=http://127.0.0.1:30140 AWP_PASSWORD=... node e2e/responsive-alignment.mjs
 */

import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE_URL = (process.env.AWP_URL || "http://127.0.0.1:30140").replace(/\/$/, "");
const PASSWORD = process.env.AWP_PASSWORD || "";

const VIEWPORTS = [
  { name: "mobile", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    const authCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    if (PASSWORD) {
      const authRes = await authCtx.request.post(`${BASE_URL}/api/web-auth`, {
        data: { password: PASSWORD },
      });
      assert.equal(authRes.ok(), true, `Login failed with status ${authRes.status()}`);
    }
    const authPage = await authCtx.newPage();
    await authPage.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await authPage.waitForSelector("body", { timeout: 15000 });
    const storageState = await authCtx.storageState();
    await authCtx.close();

    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        storageState,
      });
      const page = await ctx.newPage();
      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded", timeout: 30000 });
      await page.waitForFunction(() => document.body.innerText.trim().length > 0, null, { timeout: 20000 });

      const metrics = await page.evaluate(() => {
        const vw = window.innerWidth;
        const sw = document.documentElement.scrollWidth;
        const visible = (el) => {
          const style = getComputedStyle(el);
          if (style.display === "none" || style.visibility === "hidden") return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.right > 0 && r.left < vw;
        };
        const topButtons = Array.from(document.querySelectorAll("button"))
          .filter((b) => visible(b) && b.getBoundingClientRect().top >= 0 && b.getBoundingClientRect().bottom <= 48 && !b.closest(".sidebar-container"))
          .map((b) => {
            const r = b.getBoundingClientRect();
            return { h: r.height, cy: (r.top + r.bottom) / 2, x: r.left, right: r.right };
          });
        let maxHeightDiff = 0;
        let maxCenterDiff = 0;
        if (topButtons.length >= 2) {
          const hs = topButtons.map((b) => b.h);
          const cys = topButtons.map((b) => b.cy);
          maxHeightDiff = Math.max(...hs) - Math.min(...hs);
          maxCenterDiff = Math.max(...cys) - Math.min(...cys);
        }
        return { vw, sw, overflowX: sw > vw + 1, maxHeightDiff, maxCenterDiff };
      });

      assert.equal(metrics.overflowX, false, `${vp.name}: horizontal overflow ${metrics.sw} > ${metrics.vw}`);
      assert.ok(metrics.maxHeightDiff <= 2, `${vp.name}: topbar height diff ${metrics.maxHeightDiff}px > 2px`);
      assert.ok(metrics.maxCenterDiff <= 2, `${vp.name}: topbar centerY diff ${metrics.maxCenterDiff}px > 2px`);
      assert.equal(pageErrors.length, 0, `${vp.name}: page errors: ${pageErrors.join("; ")}`);
      console.log(JSON.stringify({ viewport: vp.name, ...metrics, pageErrors: pageErrors.length }));
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
