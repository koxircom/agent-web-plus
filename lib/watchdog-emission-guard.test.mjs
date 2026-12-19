import { test } from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const mod = jiti("./watchdog-emission-guard.ts");

test("AdvisorEmissionGuard filters noise, deduplicates, escalates rank, and enforces budget", () => {
  const guard = new mod.AdvisorEmissionGuard({ budgetPerUpdate: 2 });
  guard.beginUpdate();

  assert.deepEqual(guard.admit("Looks good!", { rank: 1, pending: true }), {
    accepted: false,
    reason: "noise",
  });
  assert.deepEqual(guard.admit("Missing unit test for error branch", { rank: 1, pending: true }), {
    accepted: true,
  });
  // Duplicate at same rank rejected
  assert.deepEqual(guard.admit("Missing unit test for error branch", { rank: 1, pending: true }), {
    accepted: false,
    reason: "duplicate",
  });
  // Second pending slot fills budget
  assert.deepEqual(guard.admit("API schema mismatch in route", { rank: 2, pending: true }), {
    accepted: true,
  });
  // Third note with same rank 1 suppressed by rate-limit; rank 3 (blocker) bypasses & clears pending
  assert.deepEqual(guard.admit("Minor naming nit", { rank: 1, pending: true }), {
    accepted: false,
    reason: "rate-limit",
  });
  assert.deepEqual(guard.admit("Deletes production table without guard", { rank: 3, pending: false }), {
    accepted: true,
  });
});
