import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");

function fileContentBlock() {
  const start = source.indexOf("{mountedFileTabs.map");
  const end = source.indexOf("</div>\n      </div>\n    </div>", start);
  assert.notEqual(start, -1, "mountedFileTabs viewer block not found");
  assert.notEqual(end, -1, "end of file content block not found");
  return source.slice(start, end);
}

test("mounts cached recent file tabs cleanly and marks only active tab visible & active", () => {
  const block = fileContentBlock();
  assert.match(block, /const isActive = tab\.id === activeFileTabId;/);
  assert.match(block, /hidden=\{!isActive\}/);
  assert.match(block, /active=\{activeAndOpen\}/);
  assert.equal(block.match(/<FileViewer/g)?.length, 1);
});

test("each mounted viewer restores tab state and saves it with a revision", () => {
  const block = fileContentBlock();
  assert.match(block, /key=\{`\$\{tab\.id\}:\$\{tabRevision\}`\}/);
  assert.match(block, /initialState=\{tab\.viewerState\}/);
  assert.match(block, /handleFileViewerStateChange\(\s*tab\.id,\s*tabRevision,/);
});

function viewerWatchEnabled({ rightPanelOpen }) {
  const expression = fileContentBlock().match(/watchEnabled=\{([^}]+)\}/)?.[1];
  assert.ok(expression, "native FileViewer watch binding is required");
  return runInNewContext(expression, { rightPanelOpen });
}

test("closing the file panel pauses its watcher", () => {
  assert.equal(viewerWatchEnabled({ rightPanelOpen: false }), false);
  assert.equal(viewerWatchEnabled({ rightPanelOpen: true }), true);
});

test("markdown preview links forward a PDF page fragment to the viewer", () => {
  const block = fileContentBlock();
  assert.match(block, /onOpenFile=\{\(filePath, page\) => handleOpenFile\(/);
  assert.match(block, /page,/);
});
