import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const {
  ComposerSendArrowIcon,
  ChatInputSteerFollowUpButtons,
  ChatInputStopButton,
} = await jiti.import("../components/chat-input/ChatInputComposerActionsBar.tsx");
const { ChatInput } = await jiti.import("../components/ChatInput.tsx");
const { I18nProvider } = await jiti.import("../hooks/useI18n.tsx");

const root = fileURLToPath(new URL("..", import.meta.url));
const composerCss = readFileSync(path.join(root, "app/composer.css"), "utf8");
const actionsBarSrc = readFileSync(path.join(root, "components/chat-input/ChatInputComposerActionsBar.tsx"), "utf8");
const chatInputSrc = readFileSync(path.join(root, "components/ChatInput.tsx"), "utf8");

test("all circular composer action buttons lock exact 28x28 geometry across idle, continue, followup, steer, and stop", () => {
  const lockedSelectors = [
    /\.chat-composer-card button\.chat-composer-send\s*\{\s*position:\s*relative;([^}]*)\}/,
    /\.chat-composer-card button\.chat-composer-send\.chat-composer-send--continue\s*\{([^}]*)\}/,
    /\.chat-composer-steer\s*\{([^}]*)\}/,
    /\.chat-composer-card button\.chat-composer-followup\s*\{([^}]*)\}/,
    /\.chat-composer-card button\.chat-composer-stop\s*\{([^}]*)\}/,
  ];
  for (const rx of lockedSelectors) {
    const block = composerCss.match(rx)?.[1];
    assert.ok(block, `Missing CSS rule for ${rx}`);
    assert.match(block, /flex:\s*0 0 28px;/);
    assert.match(block, /width:\s*28px;/);
    assert.match(block, /height:\s*28px;/);
    assert.match(block, /min-width:\s*28px;/);
    assert.match(block, /min-height:\s*28px;/);
    assert.match(block, /max-width:\s*28px;/);
    assert.match(block, /max-height:\s*28px;/);
    assert.match(block, /padding:\s*0;/);
    assert.match(block, /box-sizing:\s*border-box;/);
    assert.match(block, /border-radius:\s*50%;/);
  }

  // Never shrink continue arrow SVG or scale buttons on :active
  assert.doesNotMatch(composerCss, /button\.chat-composer-send\.chat-composer-send--continue\s*>\s*svg/);
  assert.doesNotMatch(composerCss, /button\.chat-composer-send[^{]*:active\s*\{[^}]*transform:\s*scale/);
  assert.doesNotMatch(composerCss, /button\.chat-composer-followup[^{]*:active\s*\{[^}]*transform:\s*scale/);
});

test("send and followup arrow SVGs lock exact 15x15 dimensions and unified 24x24 viewBox", () => {
  const svgRule = composerCss.match(/\.chat-composer-card button\.chat-composer-send\s*>\s*svg,\s*\.chat-composer-card button\.chat-composer-followup\s*>\s*svg\s*\{([^}]*)\}/)?.[1];
  assert.ok(svgRule, "Missing shared send/followup > svg CSS rule");
  assert.match(svgRule, /width:\s*15px;/);
  assert.match(svgRule, /height:\s*15px;/);
  assert.match(svgRule, /min-width:\s*15px;/);
  assert.match(svgRule, /min-height:\s*15px;/);
  assert.match(svgRule, /max-width:\s*15px;/);
  assert.match(svgRule, /max-height:\s*15px;/);
  assert.match(svgRule, /flex:\s*0 0 15px;/);

  const iconHtml = renderToStaticMarkup(React.createElement(ComposerSendArrowIcon));
  assert.match(iconHtml, /width="15"/);
  assert.match(iconHtml, /height="15"/);
  assert.match(iconHtml, /viewBox="0 0 24 24"/);
  assert.match(iconHtml, /stroke-width="2\.2"/);
  assert.match(iconHtml, /stroke-linecap="round"/);
  assert.match(iconHtml, /stroke-linejoin="round"/);

  assert.match(actionsBarSrc, /export function ComposerSendArrowIcon\(/);
  assert.match(chatInputSrc, /<ComposerSendArrowIcon\s*\/>/);
});

test("dark and light theme tokens provide crisp contrast for enabled and disabled send/followup buttons", () => {
  // Dark theme enabled & hover
  assert.match(composerCss, /\.chat-composer-card button\.chat-composer-send:not\(:disabled\)\s*\{[^}]*background:\s*#f4f4f5;[^}]*color:\s*#09090b;/);
  assert.match(composerCss, /\.chat-composer-card button\.chat-composer-send:not\(:disabled\):hover\s*\{[^}]*background:\s*#ffffff;/);
  assert.match(composerCss, /\.chat-composer-card button\.chat-composer-send:disabled\s*\{[^}]*background:\s*rgba\(255,\s*255,\s*255,\s*0\.12\);[^}]*color:\s*rgba\(255,\s*255,\s*255,\s*0\.36\);/);

  // Light theme enabled & hover & disabled (both light and mist themes)
  assert.match(composerCss, /\[data-theme="light"\] \.chat-composer-card button\.chat-composer-send:not\(:disabled\)[\s\S]*?background:\s*#18181b;[^}]*color:\s*#ffffff;/);
  assert.match(composerCss, /\[data-theme="light"\] \.chat-composer-card button\.chat-composer-send:not\(:disabled\):hover[\s\S]*?background:\s*#09090b;/);
  assert.match(composerCss, /\[data-theme="light"\] \.chat-composer-card button\.chat-composer-send:disabled[\s\S]*?background:\s*rgba\(24,\s*24,\s*27,\s*0\.08\);[^}]*color:\s*rgba\(24,\s*24,\s*27,\s*0\.32\);/);

  // FollowUp matches exact same dark/light palette
  assert.match(composerCss, /\.chat-composer-card button\.chat-composer-followup\s*\{[^}]*background:\s*#f4f4f5;[^}]*color:\s*#09090b;/);
  assert.match(composerCss, /\.chat-composer-card button\.chat-composer-followup:disabled\s*\{[^}]*background:\s*rgba\(255,\s*255,\s*255,\s*0\.12\);[^}]*color:\s*rgba\(255,\s*255,\s*255,\s*0\.36\);/);
  assert.match(composerCss, /\[data-theme="light"\] \.chat-composer-card button\.chat-composer-followup:not\(:disabled\)[\s\S]*?background:\s*#18181b;[^}]*color:\s*#ffffff;/);
});

test("ChatInput renders identical ComposerSendArrowIcon SVG across empty input, typed input, compact quote input, and streaming followup", () => {
  const renderComposer = (extraProps) => renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onFollowUp() {},
        onSteer() {},
        isStreaming: false,
        hasConversation: true,
        ...extraProps,
      }),
    ),
  );

  const emptyHtml = renderComposer({ initialValue: "" });
  const typedHtml = renderComposer({ initialValue: "hello" });
  const compactQuoteHtml = renderComposer({ compact: true, initialValue: "" });
  const streamingHtml = renderComposer({ isStreaming: true, initialValue: "queued" });

  const extractSendSvg = (html, selectorAttr) => {
    const m = html.match(new RegExp(`<button[^>]*${selectorAttr}[^>]*>([\\s\\S]*?)<\\/button>`));
    assert.ok(m, `Missing button matching ${selectorAttr}`);
    return m[1];
  };

  const emptySvg = extractSendSvg(emptyHtml, 'data-pi-native-send-button="true"');
  const typedSvg = extractSendSvg(typedHtml, 'data-pi-native-send-button="true"');
  const compactSvg = extractSendSvg(compactQuoteHtml, 'data-pi-native-send-button="true"');
  const followupSvg = extractSendSvg(streamingHtml, 'aria-label="后续消息"');

  assert.equal(emptySvg, typedSvg, "Empty and typed Send buttons must render identical SVG markup");
  assert.equal(compactSvg, typedSvg, "Compact quote Send and typed Send buttons must render identical SVG markup");
  assert.equal(followupSvg, typedSvg, "Streaming FollowUp and idle Send buttons must render identical SVG markup");
  assert.match(emptySvg, /viewBox="0 0 24 24"/);
  assert.match(emptySvg, /width="15"/);
  assert.match(emptySvg, /height="15"/);

  const steerFollowHtml = renderToStaticMarkup(
    React.createElement(ChatInputSteerFollowUpButtons, {
      isCodexActive: true,
      isMobile: false,
      canQueueStreamingMessage: true,
      hasSteer: true,
      hasFollowUp: true,
      onSendQueued() {},
      followUpHint: "Follow up",
      followUpLabel: "后续消息",
    }),
  );
  assert.match(steerFollowHtml, /width="15" height="15" viewBox="0 0 24 24"/);
});

test("ChatInputStopButton delegates hover background to CSS in Codex layout and locks 12x12 stop rect", () => {
  const stopHtml = renderToStaticMarkup(
    React.createElement(ChatInputStopButton, {
      isCodexActive: true,
      awaitingContinuation: false,
      stopFeedbackPending: false,
      stopAgentLabel: "停止生成",
      stopLabel: "停止",
      onClick() {},
    }),
  );
  assert.match(stopHtml, /class="chat-composer-stop"/);
  assert.match(stopHtml, /width="12" height="12" viewBox="0 0 12 12"/);
  assert.match(actionsBarSrc, /if \(!isCodexActive\) e\.currentTarget\.style\.background/);
});
