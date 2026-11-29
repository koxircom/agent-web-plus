import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});

const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { default: PrismAsyncLight } = await jiti.import("react-syntax-highlighter/dist/esm/prism-async-light");
const { LazyCodeHighlighter } = await jiti.import("./LazyCodeHighlighter.tsx");
const { CodeBody, NativeCodePre } = await jiti.import("./MermaidBlock.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

test("MermaidBlock and MarkdownBody keep PrismAsyncLight and SvgCodeBlock behind dynamic lazy imports", async () => {
  const [mermaidSrc, markdownSrc] = await Promise.all([
    readFile(new URL("./MermaidBlock.tsx", import.meta.url), "utf8"),
    readFile(new URL("./MarkdownBody.tsx", import.meta.url), "utf8"),
  ]);

  assert.doesNotMatch(mermaidSrc, /from\s+["']react-syntax-highlighter/);
  assert.match(mermaidSrc, /lazy\(\(\)\s*=>\s*import\(["']\.\/LazyCodeHighlighter["']\)\)/);
  assert.doesNotMatch(markdownSrc, /from\s+["']\.\/SvgCodeBlock["']/);
  assert.match(markdownSrc, /lazy\(\(\)\s*=>\s*[\s\S]*import\(["']\.\/SvgCodeBlock["']\)/);
  assert.match(markdownSrc, /lazy\(\(\)\s*=>\s*[\s\S]*import\(["']\.\/MermaidBlock["']\)/);
});

test("LazyCodeHighlighter renders highlighted code with line numbers, themes, and scan guard", async () => {
  await PrismAsyncLight.preload();
  await PrismAsyncLight.loadLanguage("typescript");

  const scanGuard = {
    "data-pi-native-code-guard": "true",
    translate: "no",
  };
  const lightHtml = renderToStaticMarkup(
    React.createElement(LazyCodeHighlighter, {
      code: "const answer: number = 42;",
      lang: "typescript",
      isDark: false,
      preTag: NativeCodePre,
      scanGuard,
    }),
  );
  const darkHtml = renderToStaticMarkup(
    React.createElement(LazyCodeHighlighter, {
      code: "const answer: number = 42;",
      lang: "typescript",
      isDark: true,
      preTag: NativeCodePre,
      scanGuard,
    }),
  );

  assert.match(lightHtml, /react-syntax-highlighter-line-number/);
  assert.match(lightHtml, /data-pi-native-code-guard="true"/);
  assert.match(lightHtml, /class="token/);
  assert.match(darkHtml, /react-syntax-highlighter-line-number/);
  assert.match(darkHtml, /class="token/);
  assert.notEqual(lightHtml, darkHtml);
});

test("CodeBody renders plain NativeCodePre for empty/text languages and uses Suspense fallback before lazy load settles", async () => {
  const renderBody = (props) =>
    renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(CodeBody, props),
      ),
    );

  for (const lang of ["", "text", "plaintext", "txt", "none"]) {
    const plainHtml = renderBody({ code: "plain line 1\nplain line 2", lang });
    assert.doesNotMatch(plainHtml, /react-syntax-highlighter-line-number/);
    assert.match(plainHtml, /data-pi-native-code-guard="true"/);
    assert.match(plainHtml, /plain line 1/);
  }

  // Trigger lazy load and wait for module resolution, then confirm full highlighting renders.
  const firstPass = renderBody({ code: "const x = 1;", lang: "javascript" });
  assert.match(firstPass, /data-pi-native-code-guard="true"/);
  await delay(50);
  await PrismAsyncLight.preload();
  await PrismAsyncLight.loadLanguage("javascript");
  const hydratedHtml = renderBody({ code: "const x = 1;", lang: "javascript" });
  assert.match(hydratedHtml, /react-syntax-highlighter-line-number/);
  assert.match(hydratedHtml, /class="token/);
});
