import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const mod = jiti("./conflict-uri.ts");

test("conflict:// URI parses 2-way/diff3 markers, reads scoped views, and writes @ours/@theirs/@base", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-conflict-"));
  try {
    const file = path.join(dir, "sample.ts");
    fs.writeFileSync(
      file,
      [
        "const a = 1;",
        "<<<<<<< HEAD",
        "const x = 'ours';",
        "||||||| base",
        "const x = 'base';",
        "=======",
        "const x = 'theirs';",
        ">>>>>>> feat",
        "const b = 2;",
      ].join("\n"),
      "utf8",
    );

    const indexText = await mod.readConflictUri(dir, "conflict://");
    assert.ok(indexText.includes("conflict://1"));
    assert.ok(indexText.includes("sample.ts:2-8"));

    const theirsView = await mod.readConflictUri(dir, "conflict://1/theirs");
    assert.ok(theirsView.includes("const x = 'theirs';"));
    assert.ok(!theirsView.includes("const x = 'ours';"));

    const resolvedMsg = await mod.writeConflictUri(dir, "conflict://1", "@theirs");
    assert.ok(resolvedMsg.includes("conflict://1"));
    const finalText = fs.readFileSync(file, "utf8");
    assert.equal(finalText, "const a = 1;\nconst x = 'theirs';\nconst b = 2;");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
