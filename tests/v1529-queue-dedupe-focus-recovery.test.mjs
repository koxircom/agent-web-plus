import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createJiti } from "jiti";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const jiti = createJiti(import.meta.url);

test("v1.52.9 dedupeRecalledTextAgainstDraft removes duplicate recalled blocks while preserving distinct drafts", async () => {
  const { dedupeRecalledTextAgainstDraft } = await jiti.import("../lib/queue-recall-client.ts");
  assert.equal(
    dedupeRecalledTextAgainstDraft("还有更安全的软件吗？", "还有更安全的软件吗？"),
    "",
  );
  assert.equal(
    dedupeRecalledTextAgainstDraft("还有更安全的软件吗？", "还有更安全的软件吗？\n\n另一段草稿"),
    "",
  );
  assert.equal(
    dedupeRecalledTextAgainstDraft("新段落A\n\n还有更安全的软件吗？", "还有更安全的软件吗？"),
    "新段落A",
  );
  assert.equal(
    dedupeRecalledTextAgainstDraft("新段落", ""),
    "新段落",
  );
});

test("v1.52.9 eliminates double white+blue focus ring inside composer control capsule", () => {
  const css = read("app/composer.css");
  assert.match(css, /\.chat-composer-card \.chat-composer-control-capsule :is\([\s\S]*?\.model-selector > button[\s\S]*?\):focus-visible\s*\{\s*outline:\s*none !important;\s*box-shadow:\s*none !important;/);
});

test("v1.52.9 unlocks recall backfill and two-click discard for recoverable backup queue rows", () => {
  const cq = read("components/ComposerQueue.tsx");
  assert.match(cq, /const isRecoverableBackupRow = \(backup\?: PendingPromptSubmission\)/);
  assert.match(cq, /const canDeleteOrRecall = recoverableBackup\s*\?\s*!isPendingAction/);
  assert.match(cq, /recallBackupEntry\(recoverableBackup\)/);
  assert.match(cq, /discardPromptSubmission\(recoverableBackup\.requestId, sessionId\)/);
  assert.match(cq, /releasePromptSubmission\(backup\.requestId, backup\.sessionId, backup\.clientAttemptId\)/);
});
