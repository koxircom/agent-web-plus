import test from "node:test";
import assert from "node:assert/strict";
import {
  getDurableModeStorageKey,
  readDurableModePreference,
  writeDurableModePreference,
  wrapPromptForDurableMode,
} from "./durable-mode-preference.ts";

test("durable mode storage preference persists per session cleanly", () => {
  const map = new Map();
  const mockStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
  assert.equal(getDurableModeStorageKey(null), "pi:durable-mode:__new__");
  assert.equal(getDurableModeStorageKey("sess-123"), "pi:durable-mode:sess-123");
  assert.equal(readDurableModePreference("sess-123", mockStorage), false);

  writeDurableModePreference("sess-123", true, mockStorage);
  assert.equal(readDurableModePreference("sess-123", mockStorage), true);
  assert.equal(readDurableModePreference("sess-other", mockStorage), false);

  writeDurableModePreference("sess-123", false, mockStorage);
  assert.equal(readDurableModePreference("sess-123", mockStorage), false);
});

test("wrapPromptForDurableMode wraps plain prompts and preserves existing slash commands", () => {
  assert.equal(wrapPromptForDurableMode("Refactor Odoo module", false), "Refactor Odoo module");
  assert.equal(wrapPromptForDurableMode("  Refactor Odoo module  ", true), "/durable Refactor Odoo module");
  assert.equal(wrapPromptForDurableMode("Continue where you left off.", true), "/durable Continue where you left off.");
  assert.equal(wrapPromptForDurableMode("   ", true), "   ");
  assert.equal(wrapPromptForDurableMode("/durable status", true), "/durable status");
  assert.equal(wrapPromptForDurableMode("/swarm Fix all tests", true), "/swarm Fix all tests");
  assert.equal(wrapPromptForDurableMode("/compact", true), "/compact");
});
