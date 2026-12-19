import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  getLocalePlugin,
  getSupportedLocaleMetadata,
  getSupportedLocales,
  loadLocalePlugin,
  resolveBrowserLocale,
} = await jiti.import("./registry.ts");

test("uses the first supported browser language and falls back to English", () => {
  assert.equal(resolveBrowserLocale(["zh-CN", "en-US"]), "zh-CN");
  assert.equal(resolveBrowserLocale(["zh", "en-US"]), "zh-CN");
  assert.equal(resolveBrowserLocale(["zh-Hans", "zh-TW"]), "zh-CN");
  assert.equal(resolveBrowserLocale(["zh-Hans-HK", "en-US"]), "zh-CN");
  assert.equal(resolveBrowserLocale(["zh-SG", "en-US"]), "zh-CN");
  assert.equal(resolveBrowserLocale(["zh-MY", "en-US"]), "zh-CN");
  assert.equal(resolveBrowserLocale(["zh-TW", "en-US"]), "zh-TW");
  assert.equal(resolveBrowserLocale(["ZH-tW", "en-US"]), "zh-TW");
  assert.equal(resolveBrowserLocale(["zh-Hant", "en-US"]), "zh-TW");
  assert.equal(resolveBrowserLocale(["zh-Hant-HK", "en-US"]), "zh-TW");
  assert.equal(resolveBrowserLocale(["zh-HK", "en-US"]), "zh-TW");
  assert.equal(resolveBrowserLocale(["zh-MO", "en-US"]), "zh-TW");
  assert.equal(resolveBrowserLocale(["en-US", "zh-CN"]), "en");
  assert.equal(resolveBrowserLocale(["fr-FR", "zh-CN"]), "zh-CN");
  assert.equal(resolveBrowserLocale(["fr-FR"]), "en");
  assert.equal(resolveBrowserLocale([]), "en");
});

test("keeps only zh-CN synchronous and lazily loads and caches en/zh-TW on demand", async () => {
  const registrySrc = await readFile(new URL("./registry.ts", import.meta.url), "utf8");
  assert.doesNotMatch(registrySrc, /from\s+["']\.\/messages\/en["']/);
  assert.doesNotMatch(registrySrc, /from\s+["']\.\/messages\/zh-TW["']/);
  assert.match(registrySrc, /import\(["']\.\/messages\/en["']\)/);
  assert.match(registrySrc, /import\(["']\.\/messages\/zh-TW["']\)/);

  assert.deepEqual(getSupportedLocales(), ["en", "zh-CN", "zh-TW"]);
  assert.deepEqual(
    getSupportedLocaleMetadata().map((item) => [item.id, item.label]),
    [
      ["en", "English"],
      ["zh-CN", "简体中文"],
      ["zh-TW", "繁體中文"],
    ],
  );

  assert.equal(getLocalePlugin("zh-CN")?.id, "zh-CN");
  assert.equal(getLocalePlugin("zh-CN")?.label, "简体中文");
  assert.equal(getLocalePlugin("en"), undefined);
  assert.equal(getLocalePlugin("zh-TW"), undefined);
  assert.equal(getLocalePlugin("missing"), undefined);
  assert.equal(await loadLocalePlugin("missing"), undefined);

  const [enFirst, enConcurrent] = await Promise.all([
    loadLocalePlugin("en"),
    loadLocalePlugin("en"),
  ]);
  assert.ok(enFirst);
  assert.equal(enFirst, enConcurrent);
  assert.equal(enFirst.id, "en");
  assert.equal(getLocalePlugin("en"), enFirst);
  assert.equal(await loadLocalePlugin("en"), enFirst);

  const twLoaded = await loadLocalePlugin("zh-TW");
  assert.equal(twLoaded?.label, "繁體中文");
  assert.equal(twLoaded?.messages["common.language"], "語言");
  assert.equal(getLocalePlugin("zh-TW"), twLoaded);
  assert.equal(await loadLocalePlugin("zh-TW"), twLoaded);
});

test("built-in locale packages have the complete English key and required placeholder sets", async () => {
  await Promise.all(getSupportedLocales().map((id) => loadLocalePlugin(id)));
  const englishMessages = getLocalePlugin("en").messages;
  const englishKeys = Object.keys(englishMessages).sort();
  const placeholders = (message) => [...message.matchAll(/\{([\w.-]+)\}/g)].map((match) => match[1]).sort();
  const optionalPlaceholders = { "files.conflictSummary": ["countSuffix"] };

  for (const locale of getSupportedLocales().filter((id) => id !== "en")) {
    const messages = getLocalePlugin(locale).messages;
    assert.deepEqual(Object.keys(messages).sort(), englishKeys, `${locale} keys must match English`);
    for (const key of englishKeys) {
      const optional = optionalPlaceholders[key] ?? [];
      const required = placeholders(englishMessages[key]).filter((name) => !optional.includes(name));
      const translated = placeholders(messages[key]).filter((name) => !optional.includes(name));
      assert.deepEqual(translated, required, `${locale}.${key} placeholders must match English`);
    }
  }
});
