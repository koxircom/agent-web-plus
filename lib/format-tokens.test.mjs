import assert from "node:assert/strict";
import test from "node:test";
import { formatCompactTokens, formatExactTokens } from "./format-tokens.ts";

test("formatCompactTokens formats sub-1K integers and K/M/B/T ranges cleanly", () => {
  assert.equal(formatCompactTokens(0), "0");
  assert.equal(formatCompactTokens(262), "262");
  assert.equal(formatCompactTokens(999), "999");

  assert.equal(formatCompactTokens(1_000), "1K");
  assert.equal(formatCompactTokens(9_196), "9.2K");
  assert.equal(formatCompactTokens(48_448), "48.4K");
  assert.equal(formatCompactTokens(89_600), "89.6K");
  assert.equal(formatCompactTokens(346_548), "346.5K");
  assert.equal(formatCompactTokens(999_960), "1M");

  assert.equal(formatCompactTokens(1_000_000), "1M");
  assert.equal(formatCompactTokens(1_250_000), "1.25M");
  assert.equal(formatCompactTokens(2_755_714), "2.76M");
  assert.equal(formatCompactTokens(12_500_000), "12.5M");
  assert.equal(formatCompactTokens(999_960_000), "1B");

  assert.equal(formatCompactTokens(1_000_000_000), "1B");
  assert.equal(formatCompactTokens(1_250_000_000), "1.25B");
  assert.equal(formatCompactTokens(12_500_000_000), "12.5B");
  assert.equal(formatCompactTokens(999_960_000_000), "1T");

  assert.equal(formatCompactTokens(1_250_000_000_000), "1.25T");
});

test("formatCompactTokens handles fallbacks, lowercaseK, and formatExactTokens", () => {
  assert.equal(formatCompactTokens(null), "0");
  assert.equal(formatCompactTokens(undefined, { fallback: "不可用" }), "不可用");
  assert.equal(formatCompactTokens(-5, { fallback: "不可用" }), "不可用");
  assert.equal(formatCompactTokens(Number.NaN, { fallback: "—" }), "—");
  assert.equal(formatCompactTokens(2_500, { lowercaseK: true }), "2.5k");

  assert.equal(formatExactTokens(2_755_714), "2,755,714");
  assert.equal(formatExactTokens(-1, "不可用"), "不可用");
});
