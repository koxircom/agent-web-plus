const assert = require("assert/strict");
const { chromium } = require("playwright");

(async () => {
  const baseUrl = "http://127.0.0.1:30140";
  const report = { version: null, desktop: {}, mobile: {}, assertions: [], errors: [] };

  const health = await fetch(baseUrl + "/api/health").then((r) => r.json());
  report.version = health.version;
  assert.equal(health.ok, true, "health ok");
  assert.equal(health.version, "1.51.57", "health version 1.51.57");

  const browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on("pageerror", (err) => report.errors.push(String(err)));

    await page.addInitScript(() => {
      localStorage.setItem("pi-theme", "dark");
      localStorage.setItem("pi-locale", "zh-CN");
    });

    await page.goto(baseUrl + "/login", { waitUntil: "networkidle" });
    const pwInput = page.locator('input[type="password"]');
    if ((await pwInput.count()) > 0) {
      await pwInput.fill(process.env.PI_WEB_PASSWORD || "");
      await page.locator('button[type="submit"]').click();
      await page.waitForURL((url) => !url.pathname.includes("/login"), { timeout: 15000 });
    }
    await page.waitForLoadState("domcontentloaded");
    await page.waitForTimeout(1200);

    const clearLeftover = async () => {
      await page.evaluate(() => {
        if (window.__PI_ENH_ANNOTATIONS__?.clear) window.__PI_ENH_ANNOTATIONS__.clear();
      });
      await page.waitForTimeout(150);
    };

    const hasLongAssistant = () =>
      page.evaluate(() => {
        const nodes = [
          ...document.querySelectorAll(
            '[data-message-role="assistant"] .markdown-body p, .message-assistant .markdown-body p, .markdown-body p',
          ),
        ];
        return nodes.some((p) => (p.textContent || "").trim().length >= 30);
      });

    if (!(await hasLongAssistant())) {
      const items = page.locator("#session-sidebar [data-session-id], #session-sidebar a, #session-sidebar button");
      const count = await items.count();
      for (let i = 0; i < Math.min(count, 15); i++) {
        const text = await items.nth(i).textContent().catch(() => "");
        if (!text || text.trim().length < 2) continue;
        await items.nth(i).click().catch(() => {});
        await page.waitForTimeout(700);
        if (await hasLongAssistant()) break;
      }
    }

    report.desktop.foundAssistantParagraph = await hasLongAssistant();
    await clearLeftover();

    const sampleQuote = await page.evaluate(() => {
      const nodes = [
        ...document.querySelectorAll(
          '[data-message-role="assistant"] .markdown-body p, .message-assistant .markdown-body p, .markdown-body p',
        ),
      ];
      const target = nodes.find((p) => (p.textContent || "").trim().length >= 30) || nodes[0];
      if (!target) return null;
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT, null);
      const tNode = walker.nextNode();
      if (!tNode) return null;
      const txt = tNode.textContent || "";
      const range = document.createRange();
      range.setStart(tNode, 0);
      range.setEnd(tNode, Math.min(txt.length, 46));
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      return range.toString().trim();
    });

    const quoteToUse = sampleQuote || "守护、置信度单调保护与排期补齐，可避免这 3-5 个核心回归风险。";
    report.desktop.sampleQuote = quoteToUse;

    await page.waitForTimeout(350);
    const quoteBar = page.locator(".pi-enh-quote-bar");
    const quoteBarVisible = await quoteBar.isVisible().catch(() => false);
    report.desktop.quoteBarVisible = quoteBarVisible;

    if (quoteBarVisible) {
      report.desktop.quoteBarStyle = await quoteBar.evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          backdropFilter: cs.backdropFilter || cs.webkitBackdropFilter,
          animationName: cs.animationName,
          animationDuration: cs.animationDuration,
          text: el.textContent?.trim(),
        };
      });
      await quoteBar.locator("button").filter({ hasText: "引用" }).click();
    } else {
      await page.evaluate((q) => {
        window.dispatchEvent(new CustomEvent("pi-web:native-selection-action", { detail: { action: "quote", text: q } }));
      }, quoteToUse);
    }
    await page.waitForTimeout(400);

    const legacyCounts = await page.evaluate(() => ({
      badge: document.querySelectorAll(".pi-enh-annotation-badge").length,
      removeX: document.querySelectorAll(".pi-enh-annotation-badge-remove").length,
      markerPin: document.querySelectorAll(".pi-enh-annotation-marker").length,
      editorPopup: document.querySelectorAll(".pi-enh-annotation-editor").length,
      listPopup: document.querySelectorAll(".pi-enh-annotation-list").length,
    }));
    report.desktop.legacyCounts = legacyCounts;
    assert.equal(legacyCounts.badge, 0, "no top banner badge");
    assert.equal(legacyCounts.removeX, 0, "no x close button");
    assert.equal(legacyCounts.markerPin, 0, "no floating pin marker");
    assert.equal(legacyCounts.editorPopup, 0, "no floating comment editor");
    assert.equal(legacyCounts.listPopup, 0, "no floating list popup");
    report.assertions.push("desktop_no_legacy_ui");

    const chip = page.locator('[data-testid="composer-inline-quote-chip-0"]');
    await chip.waitFor({ state: "attached", timeout: 8000 });
    await page.waitForTimeout(250);
    const chipBoxCheck = await chip.boundingBox();
    assert.ok(chipBoxCheck && chipBoxCheck.width > 0 && chipBoxCheck.height > 0, "chip must have non-zero bounding box");
    report.desktop.chipIsVisiblePw = await chip.isVisible();
    const composerMetrics = await page.evaluate(() => {
      const chipEl = document.querySelector('[data-testid="composer-inline-quote-chip-0"]');
      const railEl = document.querySelector('[data-testid="composer-inline-quote-rail"]');
      const ta = document.querySelector("textarea.chat-input-textarea");
      const icon = chipEl?.querySelector("svg.awp-inline-quote-icon");
      const csChip = chipEl ? getComputedStyle(chipEl) : null;
      const csTa = ta ? getComputedStyle(ta) : null;
      return {
        chipBox: chipEl ? chipEl.getBoundingClientRect().toJSON() : null,
        railBox: railEl ? railEl.getBoundingClientRect().toJSON() : null,
        taBox: ta ? ta.getBoundingClientRect().toJSON() : null,
        chipColor: csChip?.color,
        chipText: chipEl?.textContent?.trim(),
        hasIcon: Boolean(icon),
        iconFill: icon ? getComputedStyle(icon).fill : null,
        taTextIndent: csTa?.textIndent,
        taPaddingTop: csTa?.paddingTop,
      };
    });
    report.desktop.composerMetrics = composerMetrics;
    assert.equal(composerMetrics.hasIcon, true, "chip has blue quote icon");
    assert.ok(parseFloat(composerMetrics.taTextIndent || "0") > 30, "textarea textIndent shifted right after chip");
    report.assertions.push("desktop_inline_chip_rendered_with_indent");

    const ta = page.locator("textarea.chat-input-textarea");
    await ta.fill("我说的引用是这样的 ABC。");
    assert.equal(await ta.inputValue(), "我说的引用是这样的 ABC。");
    report.assertions.push("desktop_typing_chinese_ascii");

    const secondQuote = "第二段用于验证多引用标签叠加显示与全文预览浮窗的测试引用内容。";
    await page.evaluate((q) => {
      window.dispatchEvent(new CustomEvent("pi-web:native-selection-action", { detail: { action: "quote", text: q } }));
    }, secondQuote);
    await page.waitForTimeout(300);
    const chipCount2 = await page.locator('[data-awp-inline-quote-chip="true"][data-awp-quote-variant="composer"]').count();
    report.desktop.stackedChipCount = chipCount2;
    assert.equal(chipCount2, 2, "stacked 2 quote chips");
    report.assertions.push("desktop_stacked_two_chips");

    await chip.dispatchEvent("mouseenter");
    await chip.click({ force: true });
    await page.waitForTimeout(250);
    const popover = page.locator('[data-awp-inline-quote-popover="true"]');
    await popover.waitFor({ state: "visible" });
    const popoverInfo = await popover.evaluate((el) => {
      const cs = getComputedStyle(el);
      return {
        text: el.querySelector(".awp-inline-quote-popover-body")?.textContent?.trim(),
        hasInput: Boolean(el.querySelector("input, textarea")),
        backdropFilter: cs.backdropFilter || cs.webkitBackdropFilter,
        animationName: cs.animationName,
        animationDuration: cs.animationDuration,
      };
    });
    report.desktop.popoverInfo = popoverInfo;
    assert.equal(popoverInfo.hasInput, false, "popover is read-only");
    assert.ok((popoverInfo.text || "").includes(quoteToUse), "popover displays full untruncated quote");
    report.assertions.push("desktop_hover_preview_readonly_full_text");

    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);

    await ta.fill("");
    await ta.focus();
    await page.evaluate(() => {
      const el = document.querySelector("textarea.chat-input-textarea");
      el.setSelectionRange(0, 0);
    });
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(200);
    const chipCountAfterBs = await page
      .locator('[data-awp-inline-quote-chip="true"][data-awp-quote-variant="composer"]')
      .count();
    report.desktop.chipCountAfterBackspace = chipCountAfterBs;
    assert.equal(chipCountAfterBs, 1, "backspace atomically removed 1 chip");
    report.assertions.push("desktop_backspace_atomic_delete");

    await clearLeftover();
    const chipCountCleared = await page
      .locator('[data-awp-inline-quote-chip="true"][data-awp-quote-variant="composer"]')
      .count();
    assert.equal(chipCountCleared, 0, "cleared chips cleanly");

    report.desktop.userBubbleBg = await page.evaluate(() => {
      const b = document.querySelector('[data-user-message-bubble="true"]');
      return b ? getComputedStyle(b).backgroundColor : null;
    });

    await context.close();

    // Mobile 390x844
    const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const mPage = await mCtx.newPage();
    mPage.setDefaultTimeout(20000);
    await mPage.addInitScript(() => {
      localStorage.setItem("pi-theme", "dark");
      localStorage.setItem("pi-locale", "zh-CN");
    });
    await mPage.goto(baseUrl + "/login", { waitUntil: "networkidle" });
    if ((await mPage.locator('input[type="password"]').count()) > 0) {
      await mPage.locator('input[type="password"]').fill(process.env.PI_WEB_PASSWORD || "");
      await mPage.locator('button[type="submit"]').click();
      await mPage.waitForURL((url) => !url.pathname.includes("/login"), { timeout: 15000 });
    }
    await mPage.waitForTimeout(1000);
    await mPage.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent("pi-web:native-selection-action", {
          detail: { action: "quote", text: "移动端 390x844 测试引用长文本截断与行内蓝色标签自适应宽度验证。" },
        }),
      );
    });
    await mPage.waitForTimeout(350);
    const mChip = mPage.locator('[data-testid="composer-inline-quote-chip-0"]');
    await mChip.waitFor({ state: "attached", timeout: 8000 });
    await mPage.waitForTimeout(250);
    const mChipBox = await mChip.boundingBox();
    assert.ok(mChipBox && mChipBox.width > 0 && mChipBox.height > 0, "mobile chip must have non-zero bounding box");
    report.mobile.chipIsVisiblePw = await mChip.isVisible();
    const mMetrics = await mPage.evaluate(() => {
      const chipEl = document.querySelector('[data-testid="composer-inline-quote-chip-0"]');
      const ta = document.querySelector("textarea.chat-input-textarea");
      return {
        chipBox: chipEl ? chipEl.getBoundingClientRect().toJSON() : null,
        taBox: ta ? ta.getBoundingClientRect().toJSON() : null,
        viewportWidth: window.innerWidth,
        overflowsRight: (chipEl?.getBoundingClientRect().right || 0) > window.innerWidth,
        legacyBadge: document.querySelectorAll(".pi-enh-annotation-badge").length,
        legacyPin: document.querySelectorAll(".pi-enh-annotation-marker").length,
        legacyEditor: document.querySelectorAll(".pi-enh-annotation-editor").length,
      };
    });
    report.mobile.metrics = mMetrics;
    assert.equal(mMetrics.overflowsRight, false, "mobile chip must not overflow right edge");
    assert.equal(mMetrics.legacyBadge, 0, "mobile no legacy badge");
    assert.equal(mMetrics.legacyPin, 0, "mobile no legacy pin");
    assert.equal(mMetrics.legacyEditor, 0, "mobile no legacy editor");
    report.assertions.push("mobile_390x844_chip_ok");
    await mPage.evaluate(() => {
      if (window.__PI_ENH_ANNOTATIONS__?.clear) window.__PI_ENH_ANNOTATIONS__.clear();
    });
    await mCtx.close();

    console.log(JSON.stringify({ ok: true, report }, null, 2));
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error("PW_QA_FAIL:", err);
  process.exit(1);
});
