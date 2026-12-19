import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("detached new-session prompt migrates draft via storage without touching new ChatInput ref", () => {
  const sendSrc = readFileSync(new URL("./runSessionSend.ts", import.meta.url), "utf8");
  const hookSrc = readFileSync(new URL("../useAgentSession.ts", import.meta.url), "utf8");

  assert.match(sendSrc, /if \(ctx\.sessionHookMountedRef\.current\) ctx\.maintainEventsConnected\(sid\);/);
  assert.match(sendSrc, /else if \(!ctx\.sessionHookMountedRef\.current\) \{[\s\S]*migrateIdentifiedDraft\(sourceDraftKey, sid\)/);
  assert.match(hookSrc, /if \(sessionHookMountedRef\.current && input\) input\.rekeyDraft\(provisionalDraftKey, sid\);/);
  assert.match(hookSrc, /if \(!sessionHookMountedRef\.current && !newSessionPromotedRef\.current && !rpcPromptPendingRef\.current\)/);
});
