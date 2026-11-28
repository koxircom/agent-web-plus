import assert from "node:assert/strict";
import test from "node:test";
import { startNativeInputServer, runBrowserTest } from "./fixtures/native-input-browser.mjs";

test("document picker selection uploads a synthetic file and sends its attachment marker", async () => {
  const expectedPayload = Buffer.from("synthetic-document-payload-for-composer-acceptance");
  const uploadChecks = [];
  const uploads = [];
  const writes = [];

  const { baseUrl, close } = await startNativeInputServer(async (req, res, url) => {
    if (!url.pathname.startsWith("/api/files/")) return false;

    writes.push({ method: req.method, path: url.pathname, type: url.searchParams.get("type") });
    if (url.searchParams.get("type") === "upload-check") {
      let body = "";
      for await (const chunk of req) body += chunk.toString("utf8");
      uploadChecks.push({
        body: JSON.parse(body),
        engine: url.searchParams.get("engine"),
        executionEngine: url.searchParams.get("executionEngine"),
      });
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ conflicts: [], nonReplaceable: [] }));
      return true;
    }

    if (url.searchParams.get("type") === "upload") {
      const chunks = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const multipartBody = Buffer.concat(chunks);
      const filename = multipartBody.toString("latin1").match(/filename="([^"]+)"/)?.[1];
      const hasExpectedPayload = multipartBody.includes(expectedPayload);
      uploads.push({ filename, hasExpectedPayload, engine: url.searchParams.get("engine") });
      res.setHeader("Content-Type", "application/json");
      if (!filename || !hasExpectedPayload) {
        res.statusCode = 400;
        res.end(JSON.stringify({ uploaded: [], errors: [{ error: "模拟上传未收到预期文件" }] }));
      } else {
        res.end(JSON.stringify({ uploaded: [filename], errors: [] }));
      }
      return true;
    }

    res.statusCode = 400;
    res.end(JSON.stringify({ error: "unexpected file route" }));
    return true;
  });

  try {
    await runBrowserTest({
      baseUrl,
      viewport: { width: 1124, height: 768 },
      testFn: async (page) => {
        await page.evaluate(() => {
          // Use the browser's input[type=file] picker path in this isolated test.
          Object.defineProperty(window, "showOpenFilePicker", { configurable: true, value: undefined });
          // The production add-menu lives in the enhancement bundle. Keep the
          // same host-scoped handoff here without loading unrelated plugins.
          window.__PI_ENH_OPEN_COMPOSER_ADD_MENU__ = (anchor) => {
            const host = anchor.closest("[data-pi-native-composer-host]");
            if (!host) return false;
            const menu = document.createElement("div");
            menu.setAttribute("role", "menu");
            menu.setAttribute("aria-label", "输入框模式与附件菜单");
            const item = document.createElement("button");
            item.type = "button";
            item.textContent = "添加文件";
            item.addEventListener("click", () => {
              menu.remove();
              host.querySelector('input[data-pi-document-picker]')?.click();
            });
            menu.append(item);
            document.body.append(menu);
            return true;
          };
        });

        await page.getByRole("button", { name: "打开附件与模式菜单" }).click();
        const addFileItem = page.locator('[role="menu"][aria-label="输入框模式与附件菜单"] button');
        await addFileItem.waitFor();
        const chooserPromise = page.waitForEvent("filechooser");
        await addFileItem.click();
        const chooser = await chooserPromise;
        await chooser.setFiles({
          name: "project-spec.pdf",
          mimeType: "application/pdf",
          buffer: expectedPayload,
        });

        const card = page.locator('[data-testid="composer-file-card"]');
        await card.waitFor();
        await page.waitForFunction(() => {
          const item = document.querySelector('[data-testid="composer-file-card"]');
          return Boolean(item?.textContent?.includes("project-spec.pdf") && !item.textContent.includes("上传中..."));
        });
        assert.match((await card.textContent()) ?? "", /project-spec\.pdf/);
        assert.equal(await card.locator('button[title="重试上传"]').count(), 0, "successful upload has no retry action");

        assert.equal(uploadChecks.length, 2, "directory readiness and unique filename are checked");
        assert.deepEqual(uploadChecks.map((check) => check.body.fileNames), [[".probe"], [uploads[0]?.filename]]);
        assert.equal(uploads.length, 1, "the selected file is uploaded exactly once");
        assert.equal(uploads[0].hasExpectedPayload, true);
        assert.equal(uploads[0].engine, "pi");
        assert.deepEqual(writes.map((write) => write.type), ["upload-check", "upload-check", "upload"]);

        await page.locator("textarea.chat-input-textarea").fill("请检查这份资料");
        await page.locator('button[aria-label="发送"]').click();
        await page.waitForFunction(() => window.__NATIVE_INPUT_API__?.getSentEvents().some((event) => event.type === "send"));

        const sent = await page.evaluate(() => window.__NATIVE_INPUT_API__.getSentEvents().find((event) => event.type === "send"));
        assert.match(sent.message, /^请检查这份资料\n\n\[附件: project-spec\.pdf \(@\.pi-uploads\/.+project-spec\.pdf\)\]$/);
        assert.equal(await card.count(), 0, "the submitted attachment is cleared from the composer");
        assert.equal(await page.locator("textarea.chat-input-textarea").inputValue(), "");
      },
    });

    assert.equal(writes.length, 3, "all writes stay on the local simulated upload route");
    console.log(JSON.stringify({
      status: "passed",
      scope: "synthetic-filechooser-local-mock",
      chooser: "browser input[type=file]",
      uploadRequests: uploads.length,
      sentAttachmentMarker: true,
      mockWrites: writes.length,
    }));
  } finally {
    await close();
  }
});
