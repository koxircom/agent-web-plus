"use strict";
const fs = require("node:fs");
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");
const { createJiti } = require("jiti");

const jiti = createJiti(__filename, { tsconfigPaths: true });
const { onLocalPathClick, openFileInRightViewer } = jiti(
  path.join(__dirname, "../../lib/native-chat-view-engine.ts")
);

const sourcePath = path.join(__dirname, "../modules/06-chat-view-and-tool-cards.js");
const source = fs.existsSync(sourcePath) ? fs.readFileSync(sourcePath, "utf8") : "";
const markdownBody = fs.readFileSync(path.join(__dirname, "../../components/MarkdownBody.tsx"), "utf8");
const markdownRenderer = fs.readFileSync(path.join(__dirname, "../../components/MarkdownRenderer.tsx"), "utf8");

function fixture({ isPathBtn = false, nativeOwned = false, act = "view", rawPath = "/workspace/验收.xlsx" } = {}) {
  const opened = [];
  const copied = [];
  const btn = {
    classList: { contains: () => false },
    getAttribute: (n) => (n === "data-act" ? act : null),
    closest: (sel) => {
      if (sel.includes("data-pi-native-local-path-owner")) return nativeOwned ? {} : null;
      if (sel === ".pi-enh-path-actions") return { getAttribute: (n) => (n === "data-path" ? rawPath : null) };
      return null;
    },
  };
  const win = {
    __PI_WEB_NATIVE_PANELS__: {
      authorizeFileAction: () => true,
      openFile: (filePath, fileName, opts) => {
        opened.push({ filePath, fileName, opts });
        return true;
      },
    },
  };
  const event = {
    target: { closest: (sel) => (isPathBtn && sel === ".pi-enh-path-btn" ? btn : null) },
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
  };
  return {
    opened,
    copied,
    event,
    run: () => onLocalPathClick(event, {
      window: win,
      copyText: (p) => copied.push(p),
      flashBtn() {},
      showToast() {},
      triggerProtocol() {},
      fetchFn: async () => ({ ok: true }),
    }),
    openViewer: (p) => openFileInRightViewer(p, win),
  };
}

test("legacy global anchor hijacker is retired and MarkdownBody owns ordinary native file links", () => {
  assert.doesNotMatch(source, /function\s+onLegacyFileLinkClick\s*\(/);
  assert.match(markdownBody + "\n" + markdownRenderer, /resolveLocalFileLink\(href, cwd\)/);
  const f = fixture({ isPathBtn: false });
  f.run();
  assert.equal(f.opened.length, 0);
  assert.ok(!f.event.prevented);
});

test("local path click yields native-owned controls and opens explicit compatibility buttons once", () => {
  const nativeBtn = fixture({ isPathBtn: true, nativeOwned: true });
  nativeBtn.run();
  assert.equal(nativeBtn.opened.length, 0);
  assert.ok(!nativeBtn.event.prevented);

  const compat = fixture({ isPathBtn: true, rawPath: "file:///workspace/%E9%AA%8C%E6%94%B6.xlsx" });
  compat.run();
  assert.equal(compat.event.prevented, true);
  assert.equal(compat.opened.length, 1);
  assert.equal(compat.opened[0].filePath, "/workspace/验收.xlsx");

  const raw = fixture();
  raw.openViewer("/workspace/report%20.xlsx");
  assert.equal(raw.opened[0].filePath, "/workspace/report%20.xlsx");
});
