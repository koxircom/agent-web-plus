import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const {
  AtMentionKindIcon,
  SlashCommandKindIcon,
  renderHighlightedMatch,
  stripLeadingCategoryEmoji,
} = await jiti.import("./CompletionVisuals.tsx");

test("CompletionVisuals highlights matched substrings and renders crisp SVG icons", () => {
  const html = renderToStaticMarkup(React.createElement("span", null, renderHighlightedMatch("antigravity-guide", "guide")));
  assert.match(html, /#4f8ff7/);
  assert.match(html, /guide/);
  assert.equal(stripLeadingCategoryEmoji("🧩 插件与技能"), "插件与技能");

  const skillSvg = renderToStaticMarkup(React.createElement(SlashCommandKindIcon, { command: { name: "generative_ui", source: "skill" } }));
  assert.match(skillSvg, /<svg/);

  const mentionSvg = renderToStaticMarkup(React.createElement(AtMentionKindIcon, { id: "chrome-use", category: "plugin" }));
  assert.match(mentionSvg, /<svg/);
});
