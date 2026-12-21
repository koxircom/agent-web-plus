import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Script } from "node:vm";
import { createJiti } from "jiti";
import ts from "typescript";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { BUILTIN_SLASH_COMMANDS, ChatInput, ModelErrorBanner, canClearBuiltinCommandInput, canRestoreUserMessage, canRunBuiltinSlashCommandWhileStreaming, compressImageFile, cycleListIndex, draftImagesToAttachedImages, getSlashDescription, getTooManyImagesNotice, getUpwardMenuMaxHeight, getUserMessageText, getUserMessageDraftImages, isExactSlashCommand, modelSupportsImageInput, offersBuiltinSlashCommandWhileStreaming, replaceLinksWithMarkdown, shouldCompressImageFile, slashMatchRank, submitsSlashCommandOnEnter } = await jiti.import("./ChatInput.tsx");
const { zhCNLocale } = await jiti.import("@/lib/i18n/messages/zh-CN.ts");
const { zhTWLocale } = await jiti.import("@/lib/i18n/messages/zh-TW.ts");
const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");
const { isBareMcpCommand } = await jiti.import("@/lib/mcp-command.ts");
const { ModelSelector, filterModelOptions } = await jiti.import("./ModelSelector.tsx");
const { clearDraft, getDraft, mergeRestoredSubmissionDraft, mergeRestoredSubmissionText, rekeyDraft, setDraft } = await jiti.import("@/lib/draft-store.ts");
const { routeDocumentPickerFiles, routeMediaPickerFiles } = await jiti.import("@/lib/composer-file-picker.ts");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

test("native textarea grows to four visual lines and preserves explicit locking", () => {
  const source = ts.createSourceFile("chat-input-helpers.tsx", readFileSync(new URL("./chat-input/chat-input-helpers.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "resizeChatInputTextarea");
  const script = new Script(ts.transpileModule(declaration.getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText);
  const metrics = { paddingTop: "4px", paddingBottom: "4px", borderTopWidth: "1px", borderBottomWidth: "1px", lineHeight: "24px", fontSize: "15px" };
  const context = { exports: {}, getComputedStyle: () => metrics };
  script.runInNewContext(context);
  const resize = context.exports.resizeChatInputTextarea;
  let manual = false;
  let native = true;
  const card = { dataset: {} };
  const textarea = { value: "文字", style: { height: "auto" }, scrollHeight: 32,
    closest(selector) { return selector === ".chat-composer-custom-height" ? manual : native ? card : null; } };
  resize(textarea);
  assert.equal(textarea.style.height, "34px", "one visual line includes padding and borders");
  textarea.scrollHeight = 200;
  resize(textarea);
  assert.equal(textarea.style.height, "106px", "four visual lines fit at the default composer row limit");
  textarea.scrollHeight = 296;
  resize(textarea);
  assert.equal(textarea.style.height, "106px", "overflow, including wrapped text, is capped at four lines");
  metrics.lineHeight = "32px";
  resize(textarea);
  assert.equal(textarea.style.height, "138px", "cap follows the rendered font, not a fixed pixel height");
  textarea.scrollHeight = 40;
  resize(textarea);
  assert.equal(textarea.style.height, "42px", "deleting text shrinks the input");
  textarea.value = "";
  resize(textarea);
  assert.equal(textarea.style.height, "auto", "empty input returns to its CSS minimum");
  manual = true;
  for (const height of ["60px", "360px"]) {
    textarea.value = "多行文字";
    textarea.scrollHeight = 600;
    textarea.style.height = height;
    resize(textarea);
    assert.equal(textarea.style.height, height, "manual height wins above and below the automatic cap");
  }
  manual = false;
  card.dataset.composerMinHeight = "100";
  textarea.scrollHeight = 40;
  resize(textarea);
  assert.equal(textarea.style.height, "100px", "unlocked drag sets a starting height");
  textarea.scrollHeight = 200;
  resize(textarea);
  assert.equal(textarea.style.height, "138px", "cap follows the rendered 32px line height past an unlocked starting height");
  textarea.value = "";
  resize(textarea);
  assert.equal(textarea.style.height, "100px", "empty draft keeps its unlocked starting height");
  delete card.dataset.composerMinHeight;
  native = false;
  textarea.value = "长文本";
  textarea.scrollHeight = 600;
  resize(textarea);
  assert.equal(textarea.style.height, "200px", "classic layout keeps its existing cap");
});

test("preserves pasted HTML links as Markdown without changing plain text layout", () => {
  const link = (label, href, occurrence = 0) => ({ label, href, occurrence });

  assert.equal(
    replaceLinksWithMarkdown(
      "Jobs:\nEngineer\nEngineer\nDone",
      [link("Engineer", "https://example.com/1"), link("Engineer", "https://example.com/2", 1)],
    ),
    "Jobs:\n[Engineer](https://example.com/1)\n[Engineer](https://example.com/2)\nDone",
  );
  assert.equal(
    replaceLinksWithMarkdown("Read [this]", [link("[this]", "https://example.com/a_(b)")]),
    "Read [\\[this\\]](https://example.com/a_\\(b\\))",
  );
  assert.equal(
    replaceLinksWithMarkdown("Engineer and Engineer", [link("Engineer", "https://example.com/job", 1)]),
    "Engineer and [Engineer](https://example.com/job)",
  );
  assert.equal(replaceLinksWithMarkdown("plain text", [link("missing", "https://example.com")]), null);
});

test("follow-up shortcuts preserve newline, IME, mobile and completion behavior", () => {
  const source = ts.createSourceFile("ChatInput.tsx", readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  function findHandler(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === "handleKeyDown") {
      return node.initializer.arguments[0];
    }
    return ts.forEachChild(node, findHandler);
  }
  // Execute the component's actual callback without mounting the rest of the UI.
  const script = new Script(ts.transpileModule(findHandler(source).getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText);
  const cases = [
    ["Enter follows up", {}, {}, "followup"],
    ["Ctrl+Enter steers", { ctrlKey: true }, {}, "steer"],
    ["Cmd+Enter steers", { metaKey: true }, {}, "steer"],
    ["Alt+Enter follows up", { altKey: true }, {}, "followup"],
    ["idle Alt+Enter sends", { altKey: true }, { isStreaming: false }, "send"],
    ["Shift+Enter inserts a newline", { shiftKey: true }, {}, "native"],
    ["Alt+Shift+Enter keeps native behavior", { altKey: true, shiftKey: true }, {}, "native"],
    ["composition ref blocks sending without newline", { altKey: true }, { isComposingRef: { current: true } }, "prevented"],
    ["native composition blocks sending without newline", { altKey: true, nativeEvent: { isComposing: true } }, {}, "prevented"],
    ["IME keyCode blocks sending without newline", { altKey: true, nativeEvent: { keyCode: 229 } }, {}, "prevented"],
    ["composition grace blocks sending", { altKey: true }, { lastCompositionEndAtRef: { current: 950 } }, "prevented"],
    ["released composition Enter sends within grace", { altKey: true }, { lastCompositionEndAtRef: { current: 950 }, compositionEnterReleasedRef: { current: true } }, "followup"],
    ["repeated composition Enter after fresh keydown sends", {}, { lastCompositionEndAtRef: { current: 950 }, compositionEnterReleasedRef: { current: true } }, "followup"],
    ["mobile Alt+Enter keeps native behavior", { altKey: true }, { isMobile: true }, "native"],
    ["mobile composition grace cannot send", { altKey: true }, { isMobile: true, lastCompositionEndAtRef: { current: 950 } }, "native"],
    ["mobile Ctrl+Alt+Enter steers", { altKey: true, ctrlKey: true }, { isMobile: true }, "steer"],
    ["mobile Cmd+Alt+Enter steers", { altKey: true, metaKey: true }, { isMobile: true }, "steer"],
    ["mobile modified Enter respects composition grace", { altKey: true, ctrlKey: true }, { isMobile: true, lastCompositionEndAtRef: { current: 950 } }, "prevented"],
    ["Ctrl+Enter falls back to follow-up", { ctrlKey: true }, { onSteer: undefined }, "followup"],
    ["Cmd+Enter falls back to follow-up", { metaKey: true }, { onSteer: undefined }, "followup"],
    ["slash completion takes priority", { altKey: true }, { slashMenuOpen: true, slashQuery: "help" }, "slash"],
    ["available built-in commands take priority", { altKey: true }, { slashMenuOpen: true, slashQuery: "copy", value: "/copy", displayedSlashCommands: [{ name: "copy", source: "builtin", availableWhileStreaming: true }] }, "send"],
    ["pi's built-in /mcp submits at once, also while streaming", {}, { slashMenuOpen: true, slashQuery: "mcp", value: "/mcp", displayedSlashCommands: [{ name: "mcp", source: "extension", sourceInfo: { path: "builtin:mcp" } }] }, "send"],
    ["another extension's /mcp completes first", {}, { slashMenuOpen: true, slashQuery: "mcp", value: "/mcp", displayedSlashCommands: [{ name: "mcp", source: "extension", sourceInfo: { path: "/ext/mcp.ts" } }] }, "slash"],
    ["file completion takes priority", { altKey: true }, { atMenuOpen: true, atQuery: {} }, "file"],
    ["history selection takes priority", { altKey: true }, { historyMenuOpen: true }, "history"],
  ];
  for (const [name, keys, state, expected] of cases) {
    let action = "native";
    const handler = script.runInNewContext({applyQueueEditReinsert: async () => false,
      Date: { now: () => 1000 },
      COMPOSITION_END_ENTER_GRACE_MS: 100,
      isMobile: false, isStreaming: true,
      Date: { now: () => 1000 },
    COMPOSITION_END_ENTER_GRACE_MS: 100,
    isComposingRef: { current: false }, lastCompositionEndAtRef: { current: 0 },
      historyMenuOpen: false, inputHistory: ["previous"], historyActiveIndex: 0,
      slashMenuOpen: false, slashQuery: null, displayedSlashCommands: [{}], slashActiveIndex: 0,
      atPluginEnabled: false, atMenuOpen: false, atQuery: null, atMatches: [{}], atActiveIndex: 0,
      onSteer() {}, onFollowUp() {},
      sendQueued(mode) { action = mode; }, handleSend() { action = "send"; },
      applySlashCommand() { action = "slash"; },
      submitsSlashCommandOnEnter, isBareMcpCommand, value: "", setSlashMenuOpen() {},
      applyAtCompletion() { action = "file"; },
      applyHistoryInput() { action = "history"; },
      ...state,
    });
    handler({
      key: "Enter", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false,
      nativeEvent: { isComposing: false, keyCode: 13 },
      preventDefault() { action = "prevented"; },
      ...keys,
    });
    assert.equal(action, expected, name);
  }
});

test("slash menu leaves composition keys to the input method", () => {
  const source = ts.createSourceFile("ChatInput.tsx", readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  function findHandler(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === "handleKeyDown") return node.initializer.arguments[0];
    return ts.forEachChild(node, findHandler);
  }
  const script = new Script(ts.transpileModule(findHandler(source).getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText);
  for (const key of ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Tab", "Escape"]) {
    for (const composition of [{ ref: true }, { native: true }, { keyCode: 229 }]) {
      let action = "native";
      const handler = script.runInNewContext({applyQueueEditReinsert: async () => false,
        Date: { now: () => 1000 }, COMPOSITION_END_ENTER_GRACE_MS: 100,
        isMobile: false, isStreaming: false,
        isComposingRef: { current: !!composition.ref }, lastCompositionEndAtRef: { current: 0 },
        historyMenuOpen: false, slashMenuOpen: true, slashQuery: "", displayedSlashCommands: [{}], slashActiveIndex: 0,
        atPluginEnabled: false, atMenuOpen: false, atQuery: null, inputHistory: [], value: "/",
        setSlashActiveIndex() { action = "move"; }, getNextSlashIndex() { return 1; },
        setSlashMenuOpen() { action = "close"; }, applySlashCommand() { action = "apply"; },
      });
      handler({ key, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false,
        nativeEvent: { isComposing: !!composition.native, keyCode: composition.keyCode || 0 },
        preventDefault() { action = "prevented"; },
      });
      assert.equal(action, "native", `${key} during ${JSON.stringify(composition)}`);
    }
  }
  for (const [key, expected] of [["ArrowLeft", "native"], ["ArrowRight", "native"], ["ArrowDown", "move"], ["ArrowUp", "move"]]) {
    let action = "native";
    const handler = script.runInNewContext({applyQueueEditReinsert: async () => false,
      Date: { now: () => 1000 }, COMPOSITION_END_ENTER_GRACE_MS: 100,
      isMobile: false, isStreaming: false, isComposingRef: { current: false }, lastCompositionEndAtRef: { current: 0 },
      atPluginEnabled: false,
      historyMenuOpen: false, slashMenuOpen: true, slashQuery: "", displayedSlashCommands: [{}], slashActiveIndex: 0,
      atMenuOpen: false, atQuery: null, inputHistory: [], value: "/co",
      setSlashActiveIndex() { action = "move"; }, getNextSlashIndex() { return 1; },
    });
    handler({ key, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false,
      nativeEvent: { isComposing: false, keyCode: 0 }, preventDefault() { action = "prevented"; },
    });
    assert.equal(action, expected, key);
  }
});

test("file mention arrows wrap around the match list", () => {
  const source = ts.createSourceFile("ChatInput.tsx", readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  function findHandler(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === "handleKeyDown") {
      return node.initializer.arguments[0];
    }
    return ts.forEachChild(node, findHandler);
  }
  const script = new Script(ts.transpileModule(findHandler(source).getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText);

  function move(key, atActiveIndex, length) {
    let next = null;
    const handler = script.runInNewContext({applyQueueEditReinsert: async () => false,
      Date: { now: () => 1000 },
      COMPOSITION_END_ENTER_GRACE_MS: 100,
      isMobile: false, isStreaming: false,
      isComposingRef: { current: false }, lastCompositionEndAtRef: { current: 0 },
      historyMenuOpen: false, inputHistory: [], historyActiveIndex: 0,
      slashMenuOpen: false, slashQuery: null, displayedSlashCommands: [], slashActiveIndex: 0,
      atPluginEnabled: false, atMenuOpen: true, atQuery: {}, atMatches: Array.from({ length }, () => ({})), atActiveIndex,
      onSteer() {}, onFollowUp() {},
      sendQueued() {}, handleSend() {},
      applySlashCommand() {},
      isExactSlashCommand() { return false; }, value: "@file",
      setSlashMenuOpen() {}, setAtMenuOpen() {},
      applyAtCompletion() {},
      applyHistoryInput() {},
      cycleListIndex,
      setAtActiveIndex(update) {
        next = typeof update === "function" ? update(atActiveIndex) : update;
      },
    });
    handler({
      key, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false,
      nativeEvent: { isComposing: false, keyCode: 0 },
      preventDefault() {},
    });
    return next;
  }

  assert.equal(move("ArrowDown", 0, 3), 1);
  assert.equal(move("ArrowDown", 2, 3), 0);
  assert.equal(move("ArrowUp", 0, 3), 2);
  assert.equal(move("ArrowUp", 1, 3), 0);
  assert.equal(move("ArrowDown", 0, 1), 0);
  assert.equal(move("ArrowDown", 0, 0), 0);
});

test("cycleListIndex wraps in both directions", () => {
  assert.equal(cycleListIndex(0, 3, 1), 1);
  assert.equal(cycleListIndex(2, 3, 1), 0);
  assert.equal(cycleListIndex(0, 3, -1), 2);
  assert.equal(cycleListIndex(1, 3, -1), 0);
  assert.equal(cycleListIndex(0, 1, 1), 0);
  assert.equal(cycleListIndex(4, 0, 1), 0);
  assert.equal(cycleListIndex(-1, 4, 1), 0);
});

test("shows the follow-up shortcut in the button tooltip", () => {
  const html = renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(ChatInput, {
      onSend() {}, onAbort() {}, onFollowUp() {}, isStreaming: true,
    })),
  );

  assert.match(html, /title="在 Agent 完成后排队此消息 \(Alt\/Option\+Enter\)"/);
  assert.match(html, /aria-keyshortcuts="Alt\+Enter"/);
});

test("renders the upstream model error", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ModelErrorBanner, {
        error: "Invalid models.json schema:\nproviders.custom.models.0.id must not be empty",
      }),
    ),
  );

  assert.match(html, /role="alert"/);
  assert.match(html, /模型错误/);
  assert.match(html, /providers\.custom\.models\.0\.id must not be empty/);
});

test("does not render an empty model error", () => {
  assert.equal(
    renderToStaticMarkup(
      React.createElement(I18nProvider, null, React.createElement(ModelErrorBanner, { error: null })),
    ),
    "",
  );
});

test("scope warnings never reappear when the composer mounts", () => {
  for (const warnings of [[], ['No models match pattern "ghost-gateway/*"'],
    ['Invalid thinking level "bogus" in pattern "fixture/startup:bogus". Using default instead.']]) {
    for (let mount = 0; mount < 2; mount++) {
      const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
        React.createElement(ChatInput, { onSend() {}, onAbort() {}, isStreaming: false,
          modelScopeWarnings: warnings })));
      assert.doesNotMatch(html, /模型范围警告|模型警告|ghost-gateway|Invalid thinking level|role="alert"/);
    }
  }
});

test("actual model errors remain visible alongside ignored scope diagnostics", () => {
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(ChatInput, { onSend() {}, onAbort() {}, isStreaming: false,
      modelError: "Invalid models.json schema", modelScopeWarnings: ['No models match pattern "ghost-gateway/*"'] })));
  assert.match(html, /模型错误/);
  assert.match(html, /Invalid models.json schema/);
  assert.match(html, /role="alert"/);
  assert.doesNotMatch(html, /模型范围警告|ghost-gateway/);
});

test("keeps the model selector visible when a model error leaves no options", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onModelChange() {},
        isStreaming: false,
        modelError: "Invalid models.json schema",
        modelList: [],
        modelNames: {},
      }),
    ),
  );

  assert.match(html, />无可用模型</);
  assert.match(html, /title="无可用模型"/);
});

test("desktop composer omits tool and manual compaction controls when compatibility props are supplied", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onToolPresetChange() {},
        onCompact() {},
        onAbortCompaction() {},
        isCompacting: true,
        isStreaming: false,
        toolPreset: "read-only",
      }),
    ),
  );

  assert.doesNotMatch(html, /更改工具预设|read-only|仅聊天|压缩上下文|停止压缩/);
  const source = readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /chat-composer-right-inner|toolDropdown(Open|Ref)|setToolDropdownOpen/);
});

test("renders the compact composer with the standard Send button and no session controls", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        isStreaming: false,
        compact: true,
      }),
    ),
  );

  assert.match(html, /<textarea/);
  assert.match(html, /aria-label="发送"/);
  assert.match(html, /<path d="M12 19V5"/);
  assert.match(html, /<path d="m5 12 7-7 7 7"/);
  assert.equal((html.match(/<button\b/g) ?? []).length, 1);
  assert.doesNotMatch(html, /type="file"|Attach image|Change tool preset/);
});

test("running sessions allow choosing the next model while pending changes remain locked", () => {
  for (const modelSwitching of [false, true]) {
    const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(ChatInput, {
        onSend() {}, onAbort() {}, onModelChange() {}, isStreaming: true,
        model: { provider: "owned", modelId: "queued-model" },
        modelList: [{ provider: "owned", id: "queued-model", name: "Queued model" }],
        modelSwitching,
      })));
    const trigger = html.match(/class="model-selector[^"]*"[\s\S]*?(<button[^>]*>)/)?.[1];
    assert.ok(trigger, "model trigger exists during streaming");
    assert.equal(trigger.includes('disabled=""'), modelSwitching);
  }
});

test("shows and locks the optimistic model while a switch is pending", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onModelChange() {},
        isStreaming: false,
        model: { provider: "deepseek", modelId: "deepseek-v4-flash" },
        modelList: [{ provider: "deepseek", id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" }],
        modelSwitching: true,
      }),
    ),
  );

  assert.match(html, /title="正在切换模型"/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /disabled=""/);
  assert.match(html, />DeepSeek V4 Flash</);
  assert.match(html, /animation:spin 0\.8s linear infinite/);
});

test("filters model options by name and id", () => {
  const options = [
    { provider: "ollama", modelId: "qwen3:latest", name: "Qwen 3" },
    { provider: "anthropic", modelId: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
    { provider: "openai", modelId: "gpt-5.4", name: "GPT-5.4" },
  ];

  assert.deepEqual(filterModelOptions(options, "QWEN"), [options[0]]);
  assert.deepEqual(filterModelOptions(options, "claude-sonnet"), [options[1]]);
  assert.equal(filterModelOptions(options, "OpenAI").length, 0);
  assert.equal(filterModelOptions(options, "anthropic/claude").length, 0);
  assert.equal(filterModelOptions(options, "missing").length, 0);
  assert.equal(filterModelOptions(options, "  "), options);
});

test("renders the shared field model selector as a disabled gray control", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ModelSelector, {
        options: [{ provider: "openai", modelId: "gpt-5.6-sol", name: "GPT-5.6 Sol" }],
        value: null,
        onChange() {},
        onClear() {},
        emptyLabel: "Parent default",
        ariaLabel: "Model override",
        disabled: true,
        variant: "field",
      }),
    ),
  );

  assert.match(html, /aria-label="Model override"/);
  assert.match(html, /disabled=""/);
  assert.match(html, /background:var\(--bg-panel\)/);
  assert.match(html, />Parent default</);
});

test("caps an upward menu to the visible space above its anchor", () => {
  assert.equal(getUpwardMenuMaxHeight(343, 36), 299);
  assert.equal(getUpwardMenuMaxHeight(40, 36), 0);
  // Composer sitting under a 36px top bar with only ~160px of air: a 400px
  // file list would paint through the bar and hide the leading matches.
  assert.equal(getUpwardMenuMaxHeight(200, 36), 156);
  assert.ok(getUpwardMenuMaxHeight(200, 36) < 400);
});

test("file mention menu applies the measured upward height cap", () => {
  const source = readFileSync(new URL("./chat-input/ChatInputPopovers.tsx", import.meta.url), "utf8");
  const start = source.indexOf("{!atPluginEnabled && atMenuOpen && atQuery !== null && (() => {");
  assert.notEqual(start, -1);
  const block = source.slice(start, start + 4000);
  assert.match(block, /ref=\{atMenuRef\}/);
  assert.match(block, /min\(48vh, 400px, \$\{atMenuMaxHeight\}px\)/);
  assert.match(block, /flexDirection: "column"/);
  assert.match(block, /minHeight: 0/);
  assert.equal(block.includes("maxHeight: \"min(48vh, 400px)\""), false);
});

test("file mention menu remeasures when its layout container shifts the anchor", () => {
  const source = readFileSync(new URL("./chat-input/chat-input-helpers.tsx", import.meta.url), "utf8");
  const start = source.indexOf("function subscribeUpwardMenuMaxHeight");
  assert.notEqual(start, -1);
  const block = source.slice(start, start + 1800);
  assert.match(block, /const layoutContainer = parent\?\.parentElement;/);
  assert.match(block, /anchorObserver\?\.observe\(layoutContainer\)/);
});

test("keeps large PNG screenshots as PNG at 2048px and uses JPEG compression only for photos", async () => {
  assert.equal(shouldCompressImageFile({ size: 1024 * 1024, type: "image/png" }), false);
  assert.equal(shouldCompressImageFile({ size: 1024 * 1024 + 1, type: "image/png" }), true);
  assert.equal(shouldCompressImageFile({ size: 2 * 1024 * 1024, type: "image/gif" }), false);

  const originals = {
    FileReader: globalThis.FileReader,
    createImageBitmap: globalThis.createImageBitmap,
    document: globalThis.document,
  };
  let bitmapCalls = 0;
  let closeCalls = 0;
  const canvases = [];

  globalThis.FileReader = class {
    readAsDataURL() {
      this.result = "data:image/png;base64,ORIGINAL";
      this.onload();
    }
  };
  globalThis.createImageBitmap = async () => {
    bitmapCalls += 1;
    return { width: 4096, height: 2048, close() { closeCalls += 1; } };
  };
  globalThis.document = {
    createElement: () => {
      const context = { fillStyle: "", fillRectCalls: 0, fillRect() { this.fillRectCalls += 1; }, drawImage() {} };
      const canvas = {
        width: 0,
        height: 0,
        context,
        toDataURLCalls: [],
        getContext: () => context,
        toDataURL(...args) {
          this.toDataURLCalls.push(args);
          return args[0] === "image/png"
            ? "data:image/png;base64,PNG_COMPRESSED"
            : "data:image/jpeg;base64,JPEG_COMPRESSED";
        },
      };
      canvases.push(canvas);
      return canvas;
    },
  };

  try {
    assert.deepEqual(await compressImageFile({ size: 1024, type: "image/png" }), {
      data: "ORIGINAL",
      mimeType: "image/png",
    });
    assert.deepEqual(await compressImageFile({ size: 3 * 1024 * 1024, type: "image/png" }), {
      data: "PNG_COMPRESSED",
      mimeType: "image/png",
    });
    assert.deepEqual(await compressImageFile({ size: 3 * 1024 * 1024, type: "image/jpeg" }), {
      data: "JPEG_COMPRESSED",
      mimeType: "image/jpeg",
    });
    assert.equal(bitmapCalls, 2);
    assert.deepEqual(
      canvases.map(({ width, height, toDataURLCalls, context }) => ({ width, height, toDataURLCalls, fillRectCalls: context.fillRectCalls })),
      [
        { width: 2048, height: 1024, toDataURLCalls: [["image/png"]], fillRectCalls: 0 },
        { width: 1024, height: 512, toDataURLCalls: [["image/jpeg", 0.85]], fillRectCalls: 1 },
      ],
    );
    assert.equal(closeCalls, 2);
  } finally {
    globalThis.FileReader = originals.FileReader;
    globalThis.createImageBitmap = originals.createImageBitmap;
    globalThis.document = originals.document;
  }
});

test("recognizes exact slash commands for one-Enter submission", () => {
  const builtin = { name: "copy", description: "", source: "builtin" };
  assert.equal(isExactSlashCommand("/copy", builtin), true);
  assert.equal(isExactSlashCommand("  /copy  ", builtin), true);
  assert.equal(isExactSlashCommand("/co", builtin), false);
  assert.equal(isExactSlashCommand("/copy extra", builtin), false);
  assert.equal(isExactSlashCommand("/copy", { ...builtin, source: "extension" }), false);
});

test("clears a completed built-in only while its submitted input is unchanged", () => {
  assert.equal(canClearBuiltinCommandInput("/copy", 0, "/copy"), true);
  assert.equal(canClearBuiltinCommandInput("new follow-up", 0, "/copy"), false);
  assert.equal(canClearBuiltinCommandInput("/copy", 1, "/copy"), false);
});

test("locks built-in command submission until it settles", async () => {
  const sourceText = readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8");
  const source = ts.createSourceFile("ChatInput.tsx", sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  function findCallback(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === "runBuiltinCommand") {
      return node.initializer.arguments[0];
    }
    return ts.forEachChild(node, findCallback);
  }
  const callback = new Script(ts.transpileModule(findCallback(source).getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText).runInNewContext({applyQueueEditReinsert: async () => false,lastSubmissionAtRef:{current:-Infinity},performance,
    attachedImages: [],
    attachedImagesRef: { current: [] },
    builtinCommandPendingRef: { current: false },
    canClearBuiltinCommandInput,
    clearInput() {},
    onBuiltinCommand: async () => new Promise((resolve) => { callback.resolve = resolve; }),
    setBuiltinCommandPending(value) { callback.pendingStates.push(value); },
    valueRef: { current: "/reload" },
  });
  callback.pendingStates = [];

  const first = callback("/reload");
  assert.deepEqual(callback.pendingStates, [true]);
  assert.equal(await callback("/reload"), true);
  assert.deepEqual(callback.pendingStates, [true]);
  callback.resolve({ handled: true });
  assert.equal(await first, true);
  assert.deepEqual(callback.pendingStates, [true, false]);
  assert.match(sourceText, /inert=\{builtinCommandPending \|\| undefined\}\s+aria-busy=\{builtinCommandPending\}/);
});

test("keeps only read-only built-ins available while a run is active", () => {
  assert.equal(canRunBuiltinSlashCommandWhileStreaming("/copy"), true);
  assert.equal(canRunBuiltinSlashCommandWhileStreaming("/session"), true);
  assert.equal(canRunBuiltinSlashCommandWhileStreaming("/compact"), false);
  assert.equal(canRunBuiltinSlashCommandWhileStreaming("/auto-compact"), false);
  assert.equal(canRunBuiltinSlashCommandWhileStreaming("/reload"), false);
});

test("a bare /mcp reaches the built-in handler while a run is active", () => {
  assert.equal(offersBuiltinSlashCommandWhileStreaming("/mcp"), true);
  assert.equal(offersBuiltinSlashCommandWhileStreaming("/copy"), true);
  assert.equal(offersBuiltinSlashCommandWhileStreaming("/compact"), false);
  // Subcommands act on the session's connections and are queued like any message.
  assert.equal(offersBuiltinSlashCommandWhileStreaming("/mcp login docs"), false);
  assert.equal(offersBuiltinSlashCommandWhileStreaming("/mcp:1"), false);
  // The built-in list itself is unchanged: /mcp is not one of the composer's built-ins.
  assert.equal(canRunBuiltinSlashCommandWhileStreaming("/mcp"), false);
});

test("Enter on pi's built-in /mcp submits it at once; other extension commands still complete first", () => {
  const builtinMcp = { name: "mcp", source: "extension", sourceInfo: { path: "builtin:mcp", source: "builtin", scope: "temporary", origin: "top-level" } };
  const otherMcp = { ...builtinMcp, sourceInfo: { ...builtinMcp.sourceInfo, path: "/ext/mcp.ts" } };
  const copy = { name: "copy", description: "", source: "builtin", availableWhileStreaming: true };
  const compact = { name: "compact", description: "", source: "builtin" };

  assert.equal(submitsSlashCommandOnEnter("/mcp", builtinMcp, false), true);
  assert.equal(submitsSlashCommandOnEnter("/mcp", builtinMcp, true), true);
  assert.equal(submitsSlashCommandOnEnter("/mc", builtinMcp, false), false);
  assert.equal(submitsSlashCommandOnEnter("/mcp", otherMcp, false), false);
  assert.equal(submitsSlashCommandOnEnter("/deploy", { ...otherMcp, name: "deploy" }, false), false);
  // The composer's built-ins keep their rule: typed in full, and while streaming only those allowed then.
  assert.equal(submitsSlashCommandOnEnter("/copy", copy, true), true);
  assert.equal(submitsSlashCommandOnEnter("/compact", compact, false), true);
  assert.equal(submitsSlashCommandOnEnter("/compact", compact, true), false);
  assert.equal(submitsSlashCommandOnEnter("/co", copy, false), false);

  const sourceText = readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8");
  assert.match(sourceText, /if \(submitsSlashCommandOnEnter\(value, selectedCommand, isStreaming\)\) \{/);
});

function findChatInputCallbackAst(name) {
  const candidates = [
    "./ChatInput.tsx",
    "./chat-input/useChatInputAttachmentsAndDrag.ts",
    "./chat-input/useChatInputUndoAndEffects.ts",
    "./chat-input/useChatInputComposerMenus.ts",
    "./chat-input/useChatInputHeightResizer.ts",
  ];
  for (const rel of candidates) {
    const sourceText = readFileSync(new URL(rel, import.meta.url), "utf8");
    const source = ts.createSourceFile(rel, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    function visit(node) {
      if (ts.isVariableDeclaration(node) && node.name.getText(source) === name && node.initializer && ts.isCallExpression(node.initializer)) {
        return node.initializer.arguments[0];
      }
      return ts.forEachChild(node, visit);
    }
    const found = visit(source);
    if (found) return { source, node: found };
  }
  throw new Error(`Callback not found: ${name}`);
}

function chatInputCallback(name, context) {
  const { source, node } = findChatInputCallbackAst(name);
  const pasteSrc = ts.createSourceFile("runChatInputPaste.ts", readFileSync(new URL("./chat-input/runChatInputPaste.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const pasteDecl = pasteSrc.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === "runChatInputPaste");
  const runPasteJs = pasteDecl ? ts.transpileModule(pasteDecl.getText(pasteSrc).replace(/^export\s+/, ""), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText : "";
  return new Script((runPasteJs ? runPasteJs + "\n" : "") + ts.transpileModule(node.getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText).runInNewContext({applyQueueEditReinsert: async () => false,lastSubmissionAtRef:{current:-Infinity},performance,
    applyQueueEditReinsert: async () => false,
    allowEmptyContinue: false,
    atPluginEnabled: false,
    attachedFiles: context.attachedFiles ?? [],
    attachedFilesRef: {current: context.attachedFiles ?? []},
    awaitingContinuation: false,
    displayedQuickReply: null,
    draftKey: context.draftKey ?? "fixture",
    pendingImagesForOwner: () => 0,
    directSubmissionPendingRef: {current: false},
    attachedImagesRef: {current: context.attachedImages ?? []},
    valueRef: {current: context.value},
    queuedSubmissionPendingRef: {current: false}, queuedPreviewVisible:false,
    draftKeyRef: {current: 'fixture'}, queuedMessages: {steering: [], followUp: []}, setQueuedSubmissionPreview(){},
    setQueuedSubmissionPending(){}, MAX_ATTACHED_IMAGES: 10,
    recordUndoSnapshot: () => {}, updateHashQuery: () => {}, isComposingRef: { current: false }, setValue: () => {}, textareaRef: { current: null }, offersBuiltinSlashCommandWhileStreaming,
    routeDocumentPickerFiles,
    routeMediaPickerFiles,
    ...context,
  });
}

test("while a run streams, a bare /mcp opens Settings or is queued as before", async () => {
  const run = async (value, handled, { mode = "steer", images = [] } = {}) => {
    const calls = { builtin: [], prompts: [], cleared: 0 };
    const sendQueued = chatInputCallback("sendQueued", {
      value,
      attachedImages: images,
      onAudioUnlock() {},
      clearInput() { calls.cleared += 1; },
      onBuiltinCommand: async () => ({ handled }),
      canRunBuiltinSlashCommandWhileStreaming,
      isBareMcpCommand,
      runBuiltinCommand: async (message) => { calls.builtin.push(message); return handled; },
      onPromptWithStreamingBehavior: (message, behavior, attached, onRegistered) => { calls.prompts.push([message, behavior, attached?.length ?? 0]); onRegistered({requestId:"synthetic-request"}); },
      onSteer() { throw new Error("slash messages are prompts"); },
      onFollowUp() { throw new Error("slash messages are prompts"); },
    });
    sendQueued(mode);
    await new Promise((resolve) => setImmediate(resolve));
    return calls;
  };

  // Owned: Settings opened, nothing queued, the handler clears the input itself.
  assert.deepEqual(await run("/mcp", true), { builtin: ["/mcp"], prompts: [], cleared: 0 });
  // Another extension's /mcp: queued exactly as before.
  assert.deepEqual(await run("/mcp", false), { builtin: ["/mcp"], prompts: [["/mcp", "steer", 0]], cleared: 1 });
  assert.deepEqual(await run("/mcp", false, { mode: "followup" }), { builtin: ["/mcp"], prompts: [["/mcp", "followUp", 0]], cleared: 1 });
  // Subcommands and a /mcp with images never reach the handler.
  assert.deepEqual(await run("/mcp login docs", true), { builtin: [], prompts: [["/mcp login docs", "steer", 0]], cleared: 1 });
  assert.deepEqual(await run("/mcp", true, { images: [{}] }), { builtin: [], prompts: [["/mcp", "steer", 1]], cleared: 1 });
  // The composer's own built-ins are unchanged.
  assert.deepEqual(await run("/copy", true), { builtin: ["/copy"], prompts: [], cleared: 0 });
});

test("handleSend lets a handled /mcp through while streaming and sends an unowned one when idle", async () => {
  const run = async (value, { isStreaming, handled }) => {
    const calls = { builtin: [], sent: [] };
    const handleSend = chatInputCallback("handleSend", {
      value,
      attachedImages: [],
      onAudioUnlock() {},
      isStreaming,
      offersBuiltinSlashCommandWhileStreaming,
      runBuiltinCommand: async (message) => { calls.builtin.push(message); return handled; },
      clearInput() {},
      onSend: (message) => calls.sent.push(message),
    });
    await handleSend();
    return calls;
  };
  assert.deepEqual(await run("/mcp", { isStreaming: true, handled: true }), { builtin: ["/mcp"], sent: [] });
  assert.deepEqual(await run("/mcp", { isStreaming: false, handled: true }), { builtin: ["/mcp"], sent: [] });
  assert.deepEqual(await run("/mcp", { isStreaming: false, handled: false }), { builtin: ["/mcp"], sent: ["/mcp"] });
  // Streaming without steer handlers keeps any other message in the composer, as before.
  assert.deepEqual(await run("/mcp login", { isStreaming: true, handled: false }), { builtin: [], sent: [] });
});

test("restores text and base64 images when editing a user message", () => {
  const message = {
    role: "user",
    content: [
      { type: "text", text: "Review this image @src/example.ts " },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
    ],
  };

  assert.equal(getUserMessageText(message), "Review this image @src/example.ts ");
  assert.deepEqual(getUserMessageDraftImages(message), [
    { data: "AQID", mimeType: "image/png" },
  ]);

  const messageWithDimension = {
    role: "user",
    content: [
      { type: "text", text: "历史提问文本\n\n[Image: original 2248x2480, displayed at 1813x2000. Multiply coordinates by 1.24 to map to original image.]" }
    ]
  };
  assert.equal(getUserMessageText(messageWithDimension), "历史提问文本");
});

test("restores legacy flat image entries when editing a user message", () => {
  const message = {
    role: "user",
    content: [
      { type: "image", data: "AQID", mimeType: "image/jpeg" },
    ],
  };

  assert.deepEqual(getUserMessageDraftImages(message), [
    { data: "AQID", mimeType: "image/jpeg" },
  ]);
});

test("does not restore a historical message over a pending image attachment", () => {
  assert.equal(canRestoreUserMessage("", 0, 0), true);
  assert.equal(canRestoreUserMessage("", 1, 0), false);
  assert.equal(canRestoreUserMessage("", 0, 1), false);
  assert.equal(canRestoreUserMessage("draft", 0, 0), false);
});

test("restores a cleared submission using the queued React state", () => {
  let value = "failed submission";
  const updates = [
    () => "",
    (current) => mergeRestoredSubmissionText("failed submission", current),
  ];

  for (const update of updates) value = update(value);

  assert.equal(value, "failed submission");
  assert.equal(
    mergeRestoredSubmissionText("failed submission", "new draft"),
    "failed submission\n\nnew draft",
  );
  assert.equal(
    mergeRestoredSubmissionText("failed submission", "failed submission"),
    "failed submission\n\nfailed submission",
  );
});

test("keeps a failed first submission recoverable across a composer remount", () => {
  const image = { data: "AQID", mimeType: "image/png" };
  const restored = mergeRestoredSubmissionDraft(
    "failed submission",
    [image],
    "",
    [],
  );

  assert.deepEqual(restored, {
    value: "failed submission",
    images: [image],
  });
  assert.deepEqual(
    mergeRestoredSubmissionDraft("failed submission", [image], "new draft", []),
    {
      value: "failed submission\n\nnew draft",
      images: [image],
    },
  );
});

test("preserves duplicate image attachments when restoring a submission", () => {
  const image = { data: "AQID", mimeType: "image/png" };
  const restored = mergeRestoredSubmissionDraft("", [image, image], "", [image]);

  assert.deepEqual(restored.images, [image, image, image]);
});

test("moves a provisional new-session draft to the real session key", () => {
  const provisionalKey = "new:/tmp/rekey-test";
  const sessionKey = "session-rekey-test";
  clearDraft(provisionalKey);
  clearDraft(sessionKey);
  setDraft(provisionalKey, { value: "queued while preflight ran", images: [] });

  assert.deepEqual(rekeyDraft(provisionalKey, sessionKey), {
    value: "queued while preflight ran",
    images: [],
  });
  assert.equal(getDraft(provisionalKey), null);
  assert.deepEqual(getDraft(sessionKey), {
    value: "queued while preflight ran",
    images: [],
  });

  clearDraft(sessionKey);
});

test("rekey keeps a synchronously restored draft when React state is still empty", () => {
  const provisionalKey = "new:/tmp/rekey-race";
  const sessionKey = "session-rekey-race";
  clearDraft(provisionalKey);
  clearDraft(sessionKey);
  setDraft(provisionalKey, { value: "restored before state flush", images: [] });

  assert.deepEqual(
    rekeyDraft(provisionalKey, sessionKey, { value: "", images: [] }),
    { value: "restored before state flush", images: [] },
  );
  assert.equal(getDraft(provisionalKey), null);
  assert.deepEqual(getDraft(sessionKey), {
    value: "restored before state flush",
    images: [],
  });

  clearDraft(sessionKey);
});

test("renders compact errors above the input as a wrapping alert", () => {
  const error = "Compaction failed: OpenAI API error (403): <html>request forbidden</html>";
  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ChatInput, {
        onSend() {},
        onAbort() {},
        onCompact() {},
        isStreaming: false,
        compactError: error,
      }),
    ),
  );

  assert.match(html, /role="alert"/);
  assert.match(html, /Compaction failed: OpenAI API error/);
  assert.match(html, /&lt;html&gt;request forbidden&lt;\/html&gt;/);
  assert.match(html, /white-space:pre-wrap/);
  assert.ok(html.indexOf('role="alert"') < html.indexOf("<textarea"));
});

test("modelSupportsImageInput warns only when modality info is known and lacks image", () => {
  const modelList = [
    { id: "text-only", name: "Text Only", provider: "ollama", input: ["text"] },
    { id: "vision", name: "Vision", provider: "anthropic", input: ["text", "image"] },
    { id: "unknown", name: "Unknown", provider: "custom", input: undefined },
  ];

  assert.equal(modelSupportsImageInput({ provider: "ollama", modelId: "text-only" }, modelList), false);
  assert.equal(modelSupportsImageInput({ provider: "anthropic", modelId: "vision" }, modelList), true);
  // Unknown modality info never blocks the user.
  assert.equal(modelSupportsImageInput({ provider: "custom", modelId: "unknown" }, modelList), true);
  // Model missing from the list is treated as unknown.
  assert.equal(modelSupportsImageInput({ provider: "x", modelId: "missing" }, modelList), true);
  assert.equal(modelSupportsImageInput(null, modelList), true);
  assert.equal(modelSupportsImageInput({ provider: "ollama", modelId: "text-only" }, undefined), true);
});

test("renders image warnings for known text-only defaults without an explicit model selection", () => {
  const draftKey = "new:/tmp/image-warning-default";
  const modelList = [
    { id: "text-only", name: "Text Only", provider: "custom", input: ["text"] },
    { id: "vision", name: "Vision", provider: "custom", input: ["text", "image"] },
    { id: "unknown", name: "Unknown", provider: "custom" },
  ];
  setDraft(draftKey, {
    value: "Describe this image",
    images: [{ data: "aW1hZ2U=", mimeType: "image/png" }],
  });

  try {
    for (const [modelId, warningExpected] of [["text-only", true], ["vision", false], ["unknown", false], [null, false]]) {
      const html = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          null,
          React.createElement(ChatInput, {
            onSend() {},
            onAbort() {},
            isStreaming: false,
            isAutoModelSelection: true,
            model: modelId ? { provider: "custom", modelId } : null,
            modelList,
            draftKey,
          }),
        ),
      );

      assert.match(html, /<img/);
      assert.equal(html.includes("图片可能无法发送"), warningExpected, `default model: ${modelId}`);
      if (warningExpected) {
        assert.match(html, /当前选择的模型（Text Only）不支持图片输入/);
        assert.ok(html.indexOf('role="alert"') < html.indexOf("<textarea"));
      }
    }
  } finally {
    clearDraft(draftKey);
  }
});

test("draftImagesToAttachedImages preserves all valid images beyond 10 while filtering invalid ones", () => {
  const makeImg = (idx) => ({
    data: Buffer.from(`img-${idx}`, "utf8").toString("base64"),
    mimeType: "image/png",
  });
  const elevenValid = Array.from({ length: 11 }, (_, i) => makeImg(i + 1));
  const decoded = draftImagesToAttachedImages([
    ...elevenValid,
    { data: "invalid-base64!", mimeType: "image/png" },
  ]);

  assert.equal(decoded.length, 11);
  assert.deepEqual(
    decoded.map(({ data, mimeType }) => ({ data, mimeType })),
    elevenValid,
  );
  assert.equal(getTooManyImagesNotice(10), null);
  assert.match(getTooManyImagesNotice(11)?.title ?? "", /11\/10/);
  assert.match(getTooManyImagesNotice(11)?.body ?? "", /Remove 1 image or send in batches/);
});

test("ChatInput restoreSubmission preserves all 11 images and text when draft grows from 1 to 9 during delayed recall, and handles 2+1, failed submission, and different draftKey", async () => {
  const { recallSessionQueue } = await jiti.import("@/lib/queue-recall-client.ts");
  const queueActions = await jiti.import("@/lib/queue-actions.ts");
  const { Agent } = await jiti.import("@earendil-works/pi-agent-core");

  const sourceText = readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8");
  const source = ts.createSourceFile("ChatInput.tsx", sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  function findRestoreMethod(node) {
    if (ts.isMethodDeclaration(node) && node.name.getText(source) === "restoreSubmission") {
      return node;
    }
    return ts.forEachChild(node, findRestoreMethod);
  }
  const methodNode = findRestoreMethod(source);
  assert.ok(methodNode, "restoreSubmission method must exist in ChatInput.tsx");
  const fnExpr = `(${methodNode.parameters.map((p) => p.getText(source)).join(", ")}) => ${methodNode.body.getText(source)}`;
  const restoreScript = new Script(ts.transpileModule(fnExpr, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText);

  const makeImg = (idx) => ({
    data: Buffer.from(`chatinput-img-${idx}`, "utf8").toString("base64"),
    mimeType: "image/png",
  });
  const toAttached = (img) => ({
    ...img,
    previewUrl: `data:${img.mimeType};base64,${img.data}`,
  });

  function createHarness(initialDraftKey, initialText, initialImages) {
    const state = {
      draftKeyRef: { current: initialDraftKey },
      valueRef: { current: initialText },
      attachedImagesRef: { current: initialImages.map(toAttached) },
      attachedFilesRef: { current: [] },
      valueState: initialText,
      attachedImagesState: initialImages.map(toAttached),
      textareaRef: { current: null },
    };
    setDraft(initialDraftKey, { value: initialText, images: initialImages });
    const restoreSubmission = restoreScript.runInNewContext({applyQueueEditReinsert: async () => false,
      Array,
      Object,
      Math,
      draftKeyRef: state.draftKeyRef,
      valueRef: state.valueRef,
      attachedImagesRef: state.attachedImagesRef,
      attachedFilesRef: state.attachedFilesRef,
      textareaRef: state.textareaRef,
      getDraft,
      setDraft,
      mergeRestoredSubmissionDraft,
      mergeRestoredSubmissionText,
      draftImagesToAttachedImages,
      imageToDraftImage: (img) => ({ data: img.data, mimeType: img.mimeType }),
      setValue(updater) {
        state.valueState = typeof updater === "function" ? updater(state.valueState) : updater;
      },
      setAttachedImages(updater) {
        state.attachedImagesState = typeof updater === "function" ? updater(state.attachedImagesState) : updater;
      },
      setAttachedFiles() {},
      setAtQuery() {},
      setHistoryMenuOpen() {},
      requestAnimationFrame() {},
    });
    return { state, restoreSubmission };
  }

  // 1. Delayed RPC race: draft grows from 1 to 9 images while recall_all_queued_messages is in flight, returns 2 -> 11 kept
  const raceKey = "chatinput-race-sid";
  clearDraft(raceKey);
  const initialImg = makeImg(1);
  const addedDuringRpc = Array.from({ length: 8 }, (_, i) => makeImg(i + 2)); // 2..9
  const recalled1 = makeImg(10);
  const recalled2 = makeImg(11);
  const { state: raceState, restoreSubmission: raceRestore } = createHarness(
    raceKey,
    "existing user text",
    [initialImg],
  );

  const agent = new Agent({ streamFn: async () => { throw new Error("unused"); } });
  agent.state.isStreaming = true;
  const fakeSession = {
    sessionId: raceKey,
    isStreaming: true,
    isCompacting: false,
    agent,
    _steeringMessages: ["recalled steer"],
    _followUpMessages: ["recalled followup"],
    _emitQueueUpdate() {},
  };
  agent.steer({
    role: "user",
    content: [{ type: "text", text: "recalled steer" }, { type: "image", ...recalled1 }],
    timestamp: Date.now(),
  });
  agent.followUp({
    role: "user",
    content: [{ type: "text", text: "recalled followup" }, { type: "image", ...recalled2 }],
    timestamp: Date.now(),
  });

  const outcome = await recallSessionQueue({
    sessionId: raceKey,
    targetDraftKey: raceKey,
    getExistingDraftImageCount: () => raceState.attachedImagesRef.current.length,
    sendCommand: async (_sid, cmd) => {
      if (cmd.type === "get_queue_actions") {
        return queueActions.snapshot(fakeSession);
      }
      if (cmd.type === "recall_all_queued_messages") {
        await new Promise((r) => setTimeout(r, 10));
        // User adds 8 images while recall RPC is in flight -> draft now has 9 images
        const nineImages = [initialImg, ...addedDuringRpc];
        raceState.attachedImagesRef.current = nineImages.map(toAttached);
        raceState.attachedImagesState = nineImages.map(toAttached);
        setDraft(raceKey, { value: raceState.valueRef.current, images: nineImages });
        return queueActions.recallAll(fakeSession, cmd.tokens);
      }
      throw new Error(`Unexpected: ${cmd.type}`);
    },
    restoreSubmission: (text, images, targetDraftKey) => {
      raceRestore(text, images?.map(({ data, mimeType }) => ({ data, mimeType })), targetDraftKey);
    },
  });

  assert.equal(outcome.recalled, true);
  assert.equal(raceState.valueState, "recalled steer\n\nrecalled followup\n\nexisting user text");
  assert.equal(raceState.attachedImagesState.length, 11);
  assert.equal(raceState.attachedImagesRef.current.length, 11);
  assert.deepEqual(
    Array.from(raceState.attachedImagesState, ({ data, mimeType }) => ({ data, mimeType })),
    [recalled1, recalled2, initialImg, ...addedDuringRpc],
  );
  assert.deepEqual(getDraft(raceKey), {
    value: "recalled steer\n\nrecalled followup\n\nexisting user text",
    images: [recalled1, recalled2, initialImg, ...addedDuringRpc],
  });
  clearDraft(raceKey);

  // 2. Normal 2+1 recall
  const normalKey = "chatinput-normal-2plus1";
  clearDraft(normalKey);
  const { state: normalState, restoreSubmission: normalRestore } = createHarness(
    normalKey,
    "draft one",
    [makeImg(3)],
  );
  normalRestore("queued two", [makeImg(1), makeImg(2)], normalKey);
  assert.equal(normalState.valueState, "queued two\n\ndraft one");
  assert.equal(normalState.attachedImagesState.length, 3);
  assert.deepEqual(getDraft(normalKey)?.images, [makeImg(1), makeImg(2), makeImg(3)]);
  clearDraft(normalKey);

  // 3. Failed submission recovery and different draft key isolation
  const activeKey = "chatinput-active-session";
  const backgroundKey = "chatinput-background-session";
  clearDraft(activeKey);
  clearDraft(backgroundKey);
  setDraft(backgroundKey, { value: "bg draft", images: [makeImg(20)] });
  const { state: activeState, restoreSubmission: activeRestore } = createHarness(
    activeKey,
    "",
    [],
  );
  // Restore into background draft key without touching active composer
  activeRestore("failed bg submit", [makeImg(19)], backgroundKey);
  assert.equal(activeState.valueState, "");
  assert.equal(activeState.attachedImagesState.length, 0);
  assert.deepEqual(getDraft(backgroundKey), {
    value: "failed bg submit\n\nbg draft",
    images: [makeImg(19), makeImg(20)],
  });
  // Restore failed submission into active composer
  activeRestore("failed active submit", [makeImg(18)], activeKey);
  assert.equal(activeState.valueState, "failed active submit");
  assert.deepEqual(getDraft(activeKey)?.images, [makeImg(18)]);
  clearDraft(activeKey);
  clearDraft(backgroundKey);
});

test("over-limit draft (>10 images) renders all previews and warning banner, blocks handleSend and sendQueued without clearing draft, and keeps addImages capped at 10", async () => {
  const draftKey = "over-limit-submit-guard";
  clearDraft(draftKey);
  const makeImg = (idx) => ({
    data: Buffer.from(`guard-img-${idx}`, "utf8").toString("base64"),
    mimeType: "image/png",
  });
  const elevenImages = Array.from({ length: 11 }, (_, i) => makeImg(i + 1));
  setDraft(draftKey, {
    value: "preserve this text and 11 images",
    images: elevenImages,
  });

  try {
    // 1. SSR render check: all 11 images rendered, warning banner visible, Send button disabled
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(ChatInput, {
          onSend() {},
          onAbort() {},
          isStreaming: false,
          draftKey,
        }),
      ),
    );
    assert.equal((html.match(/<img\b/g) ?? []).length, 11);
    assert.match(html, /已附加 11 张图片（单次发送上限 10 张）/);
    assert.match(html, /请先删减多余图片或分批发送/);
    assert.match(html, /<button(?=[^>]*disabled="")(?=[^>]*aria-label="发送")[^>]*>/);

    // 2. Execute actual handleSend & sendQueued from ChatInput.tsx and extracted hooks
    function findCallbackCode(name) {
      const { source, node } = findChatInputCallbackAst(name);
      return node.getText(source);
    }

    const MAX_ATTACHED_IMAGES = 10;
    const MAX_ATTACHED_IMAGE_BYTES = 10 * 1024 * 1024;
    let sendCalls = 0;
    let steerCalls = 0;
    let followUpCalls = 0;
    let clearCalls = 0;

    const attachedEleven = draftImagesToAttachedImages(elevenImages);
    const handleSendFn = new Script(ts.transpileModule(findCallbackCode("handleSend"), {
      compilerOptions: { target: ts.ScriptTarget.ES2020 },
    }).outputText).runInNewContext({applyQueueEditReinsert: async () => false,lastSubmissionAtRef:{current:-Infinity},performance,
      pendingImagesForOwner: () => 0,
      queuedSubmissionPendingRef: { current: false }, queuedPreviewVisible:false,
      setQueuedSubmissionPending() {},
      value: "preserve this text and 11 images",
      draftKey: "fixture",
      valueRef: {current: "preserve this text and 11 images"},
      draftKeyRef: {current: "fixture"},
      attachedFiles: [],
      attachedFilesRef: {current: []},
      directSubmissionPendingRef: {current: false},
      attachedImages: attachedEleven,
      attachedImagesRef: { current: attachedEleven },
      MAX_ATTACHED_IMAGES,
      onAudioUnlock() {},
      isStreaming: false,
      canRunBuiltinSlashCommandWhileStreaming,
      runBuiltinCommand: async () => false,
      clearInput() {
        clearCalls += 1;
        clearDraft(draftKey);
      },
      onSend() {
        sendCalls += 1;
      },
    });

    const sendQueuedFn = new Script(ts.transpileModule(findCallbackCode("sendQueued"), {
      compilerOptions: { target: ts.ScriptTarget.ES2020 },
    }).outputText).runInNewContext({applyQueueEditReinsert: async () => false,lastSubmissionAtRef:{current:-Infinity},performance,
      pendingImagesForOwner: () => 0,
      queuedSubmissionPendingRef: { current: false }, queuedPreviewVisible:false,
      setQueuedSubmissionPending() {},
      value: "preserve this text and 11 images",
      draftKey: "fixture",
      valueRef: {current: "preserve this text and 11 images"},
      draftKeyRef: {current: "fixture"},
      attachedFiles: [],
      attachedFilesRef: {current: []},
      directSubmissionPendingRef: {current: false},
      attachedImages: attachedEleven,
      attachedImagesRef: { current: attachedEleven },
      MAX_ATTACHED_IMAGES,
      onAudioUnlock() {},
      onBuiltinCommand: undefined,
      canRunBuiltinSlashCommandWhileStreaming,
      runBuiltinCommand: async () => false,
      onPromptWithStreamingBehavior: undefined,
      clearInput() {
        clearCalls += 1;
        clearDraft(draftKey);
      },
      onSteer() {
        steerCalls += 1;
      },
      onFollowUp() {
        followUpCalls += 1;
      },
    });

    await handleSendFn();
    await sendQueuedFn("steer");
    await sendQueuedFn("followup");

    assert.equal(sendCalls, 0, "must not call onSend when images > 10");
    assert.equal(steerCalls, 0, "must not call onSteer when images > 10");
    assert.equal(followUpCalls, 0, "must not call onFollowUp when images > 10");
    assert.equal(clearCalls, 0, "must not clear input or draft when images > 10");
    assert.equal(getDraft(draftKey)?.images.length, 11, "draft in store must remain intact with 11 images");

    // Once user removes 1 image (down to 10), handleSend succeeds
    const attachedTen = attachedEleven.slice(0, 10);
    const handleSendTenFn = new Script(ts.transpileModule(findCallbackCode("handleSend"), {
      compilerOptions: { target: ts.ScriptTarget.ES2020 },
    }).outputText).runInNewContext({applyQueueEditReinsert: async () => false,lastSubmissionAtRef:{current:-Infinity},performance,
      pendingImagesForOwner: () => 0,
      value: "preserve this text and 11 images",
      valueRef: {current: "preserve this text and 11 images"},
      draftKeyRef: {current: "fixture"},
      attachedFiles: [],
      attachedFilesRef: {current: []},
      directSubmissionPendingRef: {current: false},
      attachedImages: attachedTen,
      attachedImagesRef: { current: attachedTen },
      MAX_ATTACHED_IMAGES,
      onAudioUnlock() {},
      isStreaming: false,
      canRunBuiltinSlashCommandWhileStreaming,
      runBuiltinCommand: async () => false,
      clearInput() {
        clearCalls += 1;
      },
      onSend(_msg, imgs) {
        sendCalls += 1;
        assert.equal(imgs.length, 10);
      },
    });
    await handleSendTenFn();
    assert.equal(sendCalls, 1);
    assert.equal(clearCalls, 1);

    // 3. Ordinary addImages (processImageFiles) still enforces strict 10-image cap
    let currentAttached = attachedTen.slice(0, 8);
    const attachedImagesRef = { current: currentAttached };
    const pendingImageCountRef = { current: 0 };
    const pendingImageOwnersRef = { current: new Set() };
    const fileOpsSrc = ts.createSourceFile("runChatInputFileOps.ts", readFileSync(new URL("./chat-input/runChatInputFileOps.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const runProcessDecl = fileOpsSrc.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === "runProcessImageFiles");
    const runProcessJs = ts.transpileModule(runProcessDecl.getText(fileOpsSrc).replace(/^export\s+/, ""), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
    const fileOpsCtx = {lastSubmissionAtRef:{current:-Infinity},performance,
      compact: false,
      MAX_ATTACHED_IMAGES,
      MAX_ATTACHED_IMAGE_BYTES,
      attachedImagesRef,
      pendingImageCountRef,
      pendingImageOwnersRef,
      pendingImagesForOwner: (key) => [...pendingImageOwnersRef.current].filter(item => item.key === key).reduce((sum, item) => sum + item.count, 0),
      draftKeyRef: { current: "fixture" },
      committedImageOwnerRef: { current: { key: "fixture", mounted: true } },
      attachedFilesRef: { current: [] }, valueRef: { current: "" },
      imageToDraftImage: image => ({ data: image.data, mimeType: image.mimeType }),
      setDraft() {}, setImageProcessingRevision() {},
      preloadImageCapabilities() {},
      compressImageFile: async (file) => ({ data: file.data, mimeType: file.type }),
      URL: { createObjectURL: (file) => `blob:${file.name}`, revokeObjectURL() {} },
      revokeImagePreview() {},
      setAttachedImages(next) {
        currentAttached = next;
      },
    
    };
    const processImageFilesFn = new Script(
      runProcessJs + "\n" + ts.transpileModule(findCallbackCode("processImageFiles"), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
    ).runInNewContext({applyQueueEditReinsert: async () => false, ...fileOpsCtx, fileOpsCtx });

    await processImageFilesFn([
      { name: "a.png", type: "image/png", size: 100, data: makeImg(21).data },
      { name: "b.png", type: "image/png", size: 100, data: makeImg(22).data },
      { name: "c.png", type: "image/png", size: 100, data: makeImg(23).data },
      { name: "d.png", type: "image/png", size: 100, data: makeImg(24).data },
    ]);
    assert.equal(currentAttached.length, 10, "ordinary addImages must cap at 10");
    assert.equal(pendingImageCountRef.current, 0);
  } finally {
    clearDraft(draftKey);
  }
});


test("queued submission immediately shows pending, clears once and blocks duplicate until acknowledgement", async () => {
 const source=ts.createSourceFile("ChatInput.tsx",readFileSync(new URL("./ChatInput.tsx",import.meta.url),"utf8"),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let callback;function visit(n){if(ts.isVariableDeclaration(n)&&n.name.getText(source)==="sendQueued")callback=n.initializer.arguments[0];ts.forEachChild(n,visit);}visit(source);assert(callback);
 let release;const held=new Promise(r=>release=r),pending=[],ref={current:false};let cleared=0,sends=0,preview=null,registered;
 const run=new Script(ts.transpileModule(callback.getText(source),{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText).runInNewContext({applyQueueEditReinsert: async () => false,lastSubmissionAtRef:{current:-Infinity},performance,pendingImagesForOwner:()=>0,valueRef:{current:"引导内容"},draftKey:"fixture",draftKeyRef:{current:'fixture'},queuedMessages:{steering:[],followUp:[]},setQueuedSubmissionPreview:value=>preview=typeof value==='function'?value(preview):value,value:"引导内容",attachedImages:[],attachedImagesRef:{current:[]},attachedFiles:[],attachedFilesRef:{current:[]},MAX_ATTACHED_IMAGES:10,queuedPreviewVisible:false,queuedSubmissionPendingRef:ref,setQueuedSubmissionPending:v=>pending.push(v),onAudioUnlock:undefined,onBuiltinCommand:undefined,onPromptWithStreamingBehavior:undefined,clearInput:()=>cleared++,onSteer:(_text,_images,onRegistered)=>{sends++;registered=onRegistered;return held;},onFollowUp:undefined});
 const first=run("steer");assert.equal(preview.text,'引导内容');assert.equal(preview.draftKey,'fixture');assert.equal(preview.kind,'steering');assert.deepEqual(pending,[true]);assert.equal(cleared,0,'draft remains until durable outbox registration');assert.equal(sends,1);registered({requestId:'synthetic-request',durable:false});assert.equal(cleared,0,'identity alone does not clear the draft');registered({requestId:'synthetic-request',durable:true});assert.equal(cleared,1);
 await run("steer");assert.equal(sends,1);release();await first;assert.deepEqual(pending,[true,false]);assert.equal(ref.current,false);assert.equal(preview.text,"引导内容","HTTP acknowledgement alone must not retire the only visible queue copy");
});


test("native extension payload sends once and clears through the native callback", async () => {
  const calls=[];let commits=0,clears=0;
  const prepareNativeAnnotationSubmission=(kind,body)=>{assert.equal(kind,"send");assert.equal(body,"");return {text:"annotation and attachment payload",commit(){commits++;}};};
  const send=chatInputCallback("handleSend",{prepareNativeAnnotationSubmission,value:"",attachedImages:[],isStreaming:false,runBuiltinCommand:async()=>false,onAudioUnlock(){},clearInput(){clears++;},onSend(text){calls.push(text);}});
  await send();assert.deepEqual(calls,["annotation and attachment payload"]);assert.equal(clears,1);assert.equal(commits,1);
});
test("native queued extension payload commits only after acceptance, preserving rejected payload", async () => {
  for(const rejected of [false,true]){
    let commits=0,seen;const prepareNativeAnnotationSubmission=(kind)=>{assert.equal(kind,"followup");return {text:"queued annotation",commit(){commits++;}};};
    const send=chatInputCallback("sendQueued",{prepareNativeAnnotationSubmission,value:"",attachedImages:[],onBuiltinCommand:null,onAudioUnlock(){},clearInput(){},onFollowUp:async text=>{seen=text;if(rejected)throw new Error("rejected");}});
    if(rejected)await assert.rejects(send("followup"),/rejected/);else await send("followup");
    assert.equal(seen,"queued annotation");assert.equal(commits,rejected?0:1);
  }
});

// Retired UI must not return through a native render or a responsive CSS path.
test("retired more controls menu has no composer render, state or styles", () => {
  const source = readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../app/composer.css", import.meta.url), "utf8");
  assert.doesNotMatch(source, /chat\.(moreControls|collapseControls)|controlsMenu(Open|Ref)|setControlsMenuOpen|chat-composer-(more-btn|mobile-popover)/);
  assert.doesNotMatch(styles, /chat-composer-(more-btn|mobile-popover)/);
});

test("goal and plan controls share neutral mode icons and expose an accessible exit", () => {
  const input = readFileSync(new URL("./chat-input/NativeComposerModeControls.tsx", import.meta.url), "utf8");
  const menu = readFileSync(new URL("./NativeComposerAddMenu.tsx", import.meta.url), "utf8");
  const sprite = readFileSync(new URL("../public/icons/composer-mode-icons.svg", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../app/composer.css", import.meta.url), "utf8");
  assert.match(input, /switchMode\("normal", snapshot\.sessionId \?\? undefined(?:, \{ draftKey \})?\)/);
  assert.match(input, /aria-label=\{`退出\$\{modeLabel\}模式`\}/);
  assert.match(input, /title=\{modePending \? "尚未启用：[^"\n]+" : `退出\$\{modeLabel\}模式`\}/);
  assert.match(menu, /import composerModeIcons from "\.\.\/lib\/composer-mode-icons\.json"/);
  assert.match(menu, /composerModeIcons\[item\]\.map/);
  assert.match(menu, /item === "goal" \? "设置要持续追求的目标" : "开启计划模式；快捷键 Shift\+Tab"/);
  assert.match(sprite, /<symbol id="goal"[^>]*><g[^>]*stroke-width="1\.7"/);
  assert.match(sprite, /<symbol id="plan"[^>]*><g[^>]*stroke-width="1\.7"/);
  const chip = styles.match(/\.chat-composer-card \.chat-composer-mode-chip\s*\{([^}]+)\}/)?.[1];
  assert.ok(chip);
  const capsule = styles.match(/\.chat-composer-card \.chat-composer-control-capsule\s*\{([^}]+)\}/)?.[1];
  assert.match(capsule, /height: 24px/);
  assert.match(chip, /color: var\(--text\)/);
  assert.doesNotMatch(chip, /--accent/);
});

test("streaming steer stays an accessible icon-only queue action in both layouts", () => {
  const input = [
    readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8"),
    readFileSync(new URL("./chat-input/ChatInputComposerActionsBar.tsx", import.meta.url), "utf8"),
  ].join("\n");
  const styles = readFileSync(new URL("../app/composer.css", import.meta.url), "utf8");
  assert.match(input, /aria-label="将消息加入引导队列"/);
  assert.match(input, /title="将消息加入引导队列"/);
  assert.match(input, /className="chat-composer-steer pi-enh-cursor-send pi-enh-cursor-steer"/);
  assert.match(input, /ComposerQueueIcon kind="promote"/);
  assert.doesNotMatch(input, /chat-composer-steer-label|t\("chat\.steer"\)/);
  assert.doesNotMatch(styles, /chat-composer-steer-label|chat-composer-card button\.chat-composer-steer/);
  const steer = styles.match(/\.chat-composer-steer\s*\{([^}]+)\}/)?.[1];
  assert.ok(steer);
  assert.match(steer, /width: 28px/);
  assert.match(steer, /background: transparent/);
  assert.doesNotMatch(steer, /#eab308|234, 179, 8/);
  assert.match(styles, /\.chat-composer-steer:disabled\s*\{[^}]*opacity: \.45/);
});


test("a single Escape only arms the stop; the second press inside the window aborts", () => {
  let aborts = 0;
  const armedRef = { current: false };
  let timer = null;
  const setArmed = () => {};
  const clearArm = () => { if (timer) { clearTimeout(timer); timer = null; } armedRef.current = false; };
  const handle = chatInputCallback("handleKeyDown", {
    Date: { now: () => 1000 },
    COMPOSITION_END_ENTER_GRACE_MS: 100,
    isMobile: false, isStreaming: true, isComposingRef: { current: false },
    lastCompositionEndAtRef: { current: 0 },
    historyMenuOpen: false, inputHistory: [], slashMenuOpen: false, slashQuery: null,
    atMenuOpen: false, atQuery: null, value: "", visibleSuggestion: null, suggestionKey: null,
    awaitingContinuation: false, extensionUiWaiting: false, retryInfo: undefined,
    atPluginEnabled: false, atPluginMenuOpen: false,
    escapeStopArmedRef: armedRef,
    setEscapeStopArmed: setArmed,
    clearEscapeStopArm: clearArm,
    escapeStopTimerRef: { get current() { return timer; }, set current(v) { timer = v; } },
    setTimeout: (fn, ms) => { timer = { fn, ms }; return timer; },
    clearTimeout: () => { timer = null; },
    onAbort: () => { aborts += 1; },
    setHistoryMenuOpen() {}, setAtMenuOpen() {}, setSlashMenuOpen() {}, setAtPluginMenuOpen() {},
    setConsumedSuggestionKey() {}, cancelSuggestionTouch() {},
    acceptInlineSuggestion: () => false,
    getArgumentCompletionTarget: () => null,
    argumentCompletionSnapshotKey: () => null,
    argumentCompletionOwnsEscape: () => false,
    invalidateArgumentCompletion() {}, applyArgumentCompletion() {}, applySlashCommand() {},
    applyAtCompletion() {}, applyAtPluginCompletion() {}, applyHashCompletion() {}, applyHistoryInput() {},
    onBuiltinCommand: undefined, onSteer: undefined, onFollowUp: undefined,
    displayedSlashCommands: [], slashActiveIndex: 0, atMatches: [], atActiveIndex: 0,
    atPluginMatches: [], atPluginActiveIndex: 0, hashMenuOpen: false, hashQuery: null,
    hashMatches: [], hashActiveIndex: 0, historyActiveIndex: 0, handleSend() {},
    handleUndoRedoShortcut: () => false, getNextSlashIndex: () => 0, sendQueued() {},
  });
  const escape = () => ({ key: "Escape", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
    nativeEvent: {}, preventDefault() {} });

  handle(escape());
  assert.equal(aborts, 0, "the first Escape must never abort the run");
  assert.equal(armedRef.current, true, "the first Escape arms the stop");
  handle(escape());
  assert.equal(aborts, 1, "a confirming Escape aborts exactly once");
  assert.equal(armedRef.current, false, "the arm is cleared after aborting");
  handle(escape());
  assert.equal(aborts, 1, "a later single Escape only arms again");
});

test("esc-guard disabled restores single-press Escape abort", () => {
  let aborts = 0;
  const armedRef = { current: false };
  let timer = null;
  const handle = chatInputCallback("handleKeyDown", {
    Date: { now: () => 1000 },
    COMPOSITION_END_ENTER_GRACE_MS: 100,
    isEnhancementPluginFastActive: () => false,
    isMobile: false, isStreaming: true, isComposingRef: { current: false },
    lastCompositionEndAtRef: { current: 0 },
    historyMenuOpen: false, inputHistory: [], slashMenuOpen: false, slashQuery: null,
    atMenuOpen: false, atQuery: null, value: "", visibleSuggestion: null, suggestionKey: null,
    awaitingContinuation: false, extensionUiWaiting: false, retryInfo: undefined,
    atPluginEnabled: false, atPluginMenuOpen: false,
    escapeStopArmedRef: armedRef,
    setEscapeStopArmed: () => {},
    clearEscapeStopArm: () => { if (timer) { clearTimeout(timer); timer = null; } armedRef.current = false; },
    escapeStopTimerRef: { get current() { return timer; }, set current(v) { timer = v; } },
    setTimeout: (fn, ms) => { timer = { fn, ms }; return timer; },
    clearTimeout: () => { timer = null; },
    onAbort: () => { aborts += 1; },
    setHistoryMenuOpen() {}, setAtMenuOpen() {}, setSlashMenuOpen() {}, setAtPluginMenuOpen() {},
    setConsumedSuggestionKey() {}, cancelSuggestionTouch() {},
    acceptInlineSuggestion: () => false,
    getArgumentCompletionTarget: () => null,
    argumentCompletionSnapshotKey: () => null,
    argumentCompletionOwnsEscape: () => false,
    invalidateArgumentCompletion() {}, applyArgumentCompletion() {}, applySlashCommand() {},
    applyAtCompletion() {}, applyAtPluginCompletion() {}, applyHashCompletion() {}, applyHistoryInput() {},
    onBuiltinCommand: undefined, onSteer: undefined, onFollowUp: undefined,
    displayedSlashCommands: [], slashActiveIndex: 0, atMatches: [], atActiveIndex: 0,
    atPluginMatches: [], atPluginActiveIndex: 0, hashMenuOpen: false, hashQuery: null,
    hashMatches: [], hashActiveIndex: 0, historyActiveIndex: 0, handleSend() {},
    handleUndoRedoShortcut: () => false, getNextSlashIndex: () => 0, sendQueued() {},
  });
  handle({ key: "Escape", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, nativeEvent: {}, preventDefault() {} });
  assert.equal(aborts, 1);
});

test("Send-to-Stop pointer gesture cannot abort, while keyboard and a later deliberate Stop still work", () => {
  let now = 1000, calls = 0;
  const lastSubmissionAtRef = {current: now};
  const stop = chatInputCallback("handleStopClick", {lastSubmissionAtRef, performance: {now: () => now}, onAbort: () => calls++});
  for (const detail of [1, 2]) { now = 1100; stop({detail}); }
  assert.equal(calls, 0, "rapid second mouse click or touch tap must not become Stop");
  stop({detail: 0});
  assert.equal(calls, 1, "keyboard Stop stays immediate");
  now = 1500; stop({detail: 1});
  assert.equal(calls, 2, "a separate deliberate pointer Stop still works");
});

test('inline suggestion is gray placeholder content, never draft data or an enabled Send payload',()=>{
 const suggestion={id:'assistant',sessionId:'sid',text:'帮我检查模型配置的写入路径。'};
 const render=props=>renderToStaticMarkup(React.createElement(I18nProvider,null,React.createElement(ChatInput,{onSend(){throw Error('must not send')},onAbort(){},isStreaming:false,draftKey:'sid',inlineSuggestion:suggestion,...props})));
 const empty=render({});assert.match(empty,/placeholder="帮我检查模型配置的写入路径。"/);assert.match(empty,/data-pi-inline-suggestion=/);assert.match(empty,/<textarea[^>]*><\/textarea>/);
 for(const props of [{isStreaming:true},{draftKey:'other'},{compact:true},{extensionPanel:React.createElement('div',null,'Ask User')},{queuedMessages:{steering:[],followUp:['queued']}}])assert.doesNotMatch(render(props),/data-pi-inline-suggestion=/);
});
test('accepting a suggestion only updates the current empty draft and cannot overwrite later typing',()=>{
 const state={value:'',consumed:null};const ta={value:'',isConnected:true,setSelectionRange(){},style:{height:'auto'},closest(){return null}};const valueRef={current:''},draftKeyRef={current:'sid'};
 const accept=chatInputCallback('acceptInlineSuggestion',{visibleSuggestion:{text:'suggestion'},suggestionKey:'sid:a',draftKey:'sid',draftKeyRef,valueRef,textareaRef:{current:ta},isComposingRef:{current:false},setValue:v=>state.value=v,setConsumedSuggestionKey:k=>state.consumed=k,lastSuggestionTapRef:{current:null},requestAnimationFrame(){},onSend(){throw Error('must not send')}});
 assert.equal(accept(),true);assert.equal(valueRef.current,'suggestion');assert.equal(state.value,'suggestion');assert.equal(state.consumed,'sid:a');assert.equal(accept(),false);
 valueRef.current='user typing';assert.equal(accept(),false);valueRef.current='';draftKeyRef.current='other';assert.equal(accept(),false);
});

test('Tab accepts only a visible suggestion after native menus; modifiers and IME retain their behavior',()=>{
 const calls=[];const base={Date:{now:()=>1000},COMPOSITION_END_ENTER_GRACE_MS:100,isMobile:false,isStreaming:false,isComposingRef:{current:false},lastCompositionEndAtRef:{current:0},historyMenuOpen:false,inputHistory:[],slashMenuOpen:false,slashQuery:null,atMenuOpen:false,atQuery:null,value:'',onAbort(){calls.push('abort')},onSteer:undefined,onFollowUp:undefined,visibleSuggestion:{text:'suggestion'},suggestionKey:'sid:a',setConsumedSuggestionKey(){calls.push('dismiss')},cancelSuggestionTouch(){},acceptInlineSuggestion(){calls.push('accept');return true}};
 const event=extra=>({key:'Tab',shiftKey:false,ctrlKey:false,metaKey:false,altKey:false,nativeEvent:{},preventDefault(){calls.push('prevent')},...extra});
 chatInputCallback('handleKeyDown',base)(event({}));assert.deepEqual(calls,['accept','prevent']);
 for(const extra of [{shiftKey:true},{ctrlKey:true},{metaKey:true},{altKey:true},{nativeEvent:{isComposing:true}}]){calls.length=0;chatInputCallback('handleKeyDown',base)(event(extra));assert.deepEqual(calls,[])}
 calls.length=0;chatInputCallback('handleKeyDown',base)(event({key:'Escape'}));assert.deepEqual(calls,['prevent','dismiss']);
});

test('native empty-send continuation preserves the old action without substituting enhanced payloads',async()=>{
 for(const [allowed,payload,expected] of [[true,null,'继续'],[false,null,null],[true,'annotation payload','annotation payload']]){
  const calls=[];const send=chatInputCallback('handleSend',{value:'',attachedImages:[],allowEmptyContinue:allowed,isStreaming:false,runBuiltinCommand:async()=>false,prepareNativeAnnotationSubmission:()=>payload?{text:payload,commit(){}}:null,onAudioUnlock(){},clearInput(){},onSend(text){calls.push(text)}});await send({type:'click'});assert.deepEqual(calls,expected?[expected]:[]);
  if(!payload){calls.length=0;await send();assert.deepEqual(calls,[],'an empty textarea Enter must not become an implicit continuation');}
 }
});

test('explicit rejected queue callback does not commit the quote payload',async()=>{
 let commits=0,preview;const prepareNativeAnnotationSubmission=()=>({text:'引用正文',commit(){commits++;}});
 const run=chatInputCallback('sendQueued',{prepareNativeAnnotationSubmission,value:'',attachedImages:[],queuedPreviewVisible:false,onFollowUp:async()=>false,onAudioUnlock(){},onBuiltinCommand:null,onPromptWithStreamingBehavior:undefined,onSteer:undefined,clearInput(){},setQueuedSubmissionPreview:v=>preview=typeof v==='function'?v(preview):v});
 await run('followup');assert.equal(commits,0);assert.equal(preview,null);
});


test('direct submit claims one intent before await and ignores a stale click after clear',async()=>{
 let release;let held=new Promise(resolve=>release=resolve);const values={current:'建议内容'},images={current:[]},calls=[];
 const send=chatInputCallback('handleSend',{valueRef:values,attachedImagesRef:images,isStreaming:false,runBuiltinCommand:async()=>{await held;return false},onAudioUnlock(){},clearInput(){values.current=''},onSend:text=>calls.push(text)});
 const first=send();await send();assert.equal(calls.length,0);release();await first;assert.deepEqual(calls,['建议内容']);
 await send();assert.deepEqual(calls,['建议内容'],'stale callbacks read the consumed ref, not the old render closure');
 values.current='建议内容';held=Promise.resolve();await send();assert.deepEqual(calls,['建议内容','建议内容'],'a separately entered same-text message is an independent intent');
});

test("actual ChatInput React fixture queues 0/1/3/99: empty/populated/running has queue arrow only without digit and topology >= 32 circle icons without clipping", async () => {
  const queueScenarios = [
    { count: 0, messages: { steering: [], followUp: [] } },
    { count: 1, messages: { steering: [], followUp: ["item1"] } },
    { count: 3, messages: { steering: ["s1"], followUp: ["f1", "f2"] } },
    { count: 99, messages: { steering: Array(49).fill("s"), followUp: Array(50).fill("f") } },
  ];

  for (const { count, messages } of queueScenarios) {
    for (const empty of [true, false]) {
      // 1. Idle state (running: false)
      const idleHtml = renderToStaticMarkup(
        React.createElement(I18nProvider, null,
          React.createElement(ChatInput, {
            onSend() {},
            onAbort() {},
            onFollowUp() {},
            onSteer() {},
            isStreaming: false,
            queuedMessages: messages,
            initialValue: empty ? "" : "Hello world",
          })
        )
      );
      assert.match(idleHtml, /aria-label="发送"/);
      assert.match(idleHtml, /<path d="M12 19V5"/);
      assert.match(idleHtml, /<path d="m5 12 7-7 7 7"/);
      assert.doesNotMatch(idleHtml, /pi-enh-queue-count-badge/);
      if (count > 0) {
        assert.doesNotMatch(idleHtml, new RegExp(`>${count}<`));
      }

      // 2. Running state (running: true)
      const runningHtml = renderToStaticMarkup(
        React.createElement(I18nProvider, null,
          React.createElement(ChatInput, {
            onSend() {},
            onAbort() {},
            onFollowUp() {},
            onSteer() {},
            isStreaming: true,
            queuedMessages: messages,
            initialValue: empty ? "" : "Hello world",
          })
        )
      );
      assert.match(runningHtml, /aria-label="后续消息"/);
      assert.match(runningHtml, /<path d="M12 19V5"/);
      assert.match(runningHtml, /<path d="m5 12 7-7 7 7"/);
      assert.doesNotMatch(runningHtml, /pi-enh-queue-count-badge/);
      if (count > 0) {
        const followupMatch = runningHtml.match(/<button[^>]*aria-label="后续消息"[^>]*>([\s\S]*?)<\/button>/);
        assert.ok(followupMatch);
        assert.doesNotMatch(followupMatch[1], new RegExp(`\\b${count}\\b`));
        assert.doesNotMatch(followupMatch[1], /pi-enh-queue-count-badge/);
        assert.match(followupMatch[1], /<svg[^>]*>[\s\S]*?<path d="M12 19V5"[\s\S]*?<path d="m5 12 7-7 7 7"[\s\S]*?<\/svg>/);
      }
    }
  }

  // 3. Topology check: styles ensure constant 28px circle geometry, 15px arrow, and layered rgba disabled state
  const composerCss = readFileSync(new URL("../app/composer.css", import.meta.url), "utf8");
  assert.match(composerCss, /\.chat-composer-card button\.chat-composer-send\s*\{[^}]*border-radius:\s*50%/);
  assert.match(composerCss, /\.chat-composer-card button\.chat-composer-followup\s*\{[^}]*border-radius:\s*50%/);
  assert.match(composerCss, /\.chat-composer-card button\.chat-composer-followup:disabled\s*\{[^}]*background:\s*rgba\(255,\s*255,\s*255,\s*0\.12\)/);
  assert.doesNotMatch(composerCss, /pi-enh-queue-count-badge/);
  const enhCss = readFileSync(new URL("../app/enhancements.css", import.meta.url), "utf8");
  assert.doesNotMatch(enhCss, /\.pi-enh-queue-count-badge\b/);

  // 4. Steer and followup behavior functions work as intended (positive tests)
  const steerCalls = [];
  const steerAction = chatInputCallback("sendQueued", {
    value: "引导内容",
    attachedImages: [],
    queuedPreviewVisible: false,
    onSteer: async (text) => { steerCalls.push(text); return true; },
    onFollowUp: undefined,
    onAudioUnlock() {},
    onBuiltinCommand: null,
    clearInput() {},
    setQueuedSubmissionPreview() {},
    setQueuedSubmissionPending() {},
  });
  await steerAction("steer");
  assert.deepEqual(steerCalls, ["引导内容"], "steer callback receives prompt correctly");

  const followupCalls = [];
  const followupAction = chatInputCallback("sendQueued", {
    value: "后续消息内容",
    attachedImages: [],
    queuedPreviewVisible: false,
    onSteer: undefined,
    onFollowUp: async (text) => { followupCalls.push(text); return true; },
    onAudioUnlock() {},
    onBuiltinCommand: null,
    clearInput() {},
    setQueuedSubmissionPreview() {},
    setQueuedSubmissionPending() {},
  });
  await followupAction("followup");
  assert.deepEqual(followupCalls, ["后续消息内容"], "followup callback receives prompt correctly");
});

test("ChatInput handlePaste routes SVG to processNativeFiles, PNG to processImageFiles, handles mixed PNG+SVG without drops, and preserves pure text paste", async () => {
  const pngFile = { name: "diagram.png", type: "image/png" };
  const svgFile = { name: "icon.svg", type: "image/svg+xml" };
  const upperSvgFile = { name: "VECTOR.SVG", type: "" };

  let processedImages = [];
  let processedNative = [];
  let prevented = false;

  const resetState = () => {
    processedImages = [];
    processedNative = [];
    prevented = false;
  };

  const createPasteEvent = (fileItems = [], textData = {}) => {
    return {
      clipboardData: {
        items: fileItems.map(f => ({
          kind: "file",
          type: f.type,
          getAsFile: () => f,
        })),
        files: fileItems,
        getData: (format) => textData[format] ?? "",
      },
      preventDefault: () => { prevented = true; },
      currentTarget: { value: "", selectionStart: 0, selectionEnd: 0 },
    };
  };

  const pasteHandler = chatInputCallback("handlePaste", {
    compact: false,
    isComposingRef: { current: false },
    isEnhancementPluginEnabled: () => false,
    processImageFiles: (files) => { processedImages.push(...files); },
    processNativeFiles: (files) => { processedNative.push(...files); },
    updateAtQuery: () => {},
    setValue: () => {},
    setHistoryMenuOpen: () => {},
    focusEditable: () => {},
    replaceLinksWithMarkdown: () => null,
  });

  // 1. 单独粘贴 PNG：进入 processImageFiles，不进入 processNativeFiles
  resetState();
  pasteHandler(createPasteEvent([pngFile]));
  assert.equal(prevented, true);
  assert.deepEqual(processedImages, [pngFile]);
  assert.deepEqual(processedNative, []);

  // 2. 单独粘贴 SVG（含 MIME 与无 MIME 大写）：进入 processNativeFiles，不进入 processImageFiles
  resetState();
  pasteHandler(createPasteEvent([svgFile]));
  assert.equal(prevented, true);
  assert.deepEqual(processedImages, []);
  assert.deepEqual(processedNative, [svgFile]);

  resetState();
  pasteHandler(createPasteEvent([upperSvgFile]));
  assert.equal(prevented, true);
  assert.deepEqual(processedImages, []);
  assert.deepEqual(processedNative, [upperSvgFile]);

  // 3. 混合粘贴 PNG + SVG：两者均被处理，互不丢失
  resetState();
  pasteHandler(createPasteEvent([pngFile, svgFile]));
  assert.equal(prevented, true);
  assert.deepEqual(processedImages, [pngFile]);
  assert.deepEqual(processedNative, [svgFile]);

  // 4. 普通纯文本粘贴：不触发文件处理
  resetState();
  const textPasteEvent = {
    clipboardData: {
      items: [{ kind: "string", type: "text/plain", getAsFile: () => null }],
      files: [],
      getData: (format) => format === "text/plain" ? "普通纯文本粘贴内容" : "",
    },
    preventDefault: () => { prevented = true; },
    currentTarget: { value: "", selectionStart: 0, selectionEnd: 0 },
  };
  pasteHandler(textPasteEvent);
  assert.deepEqual(processedImages, [], "纯文本粘贴绝不调用 processImageFiles");
  assert.deepEqual(processedNative, [], "纯文本粘贴绝不调用 processNativeFiles");
  assert.equal(prevented, false, "普通纯文本粘贴（无 html links）不阻止默认粘贴行为");
});


test("ChatInput paste consumes one clipboard file source without losing equal-metadata files", () => {
  const images = [];
  const documents = [];
  let prevented = 0;
  const handler = chatInputCallback("handlePaste", {
    compact: false,
    processImageFiles: (files) => images.push(...files),
    processNativeFiles: (files) => documents.push(...files),
    updateAtQuery() {}, setValue() {}, setHistoryMenuOpen() {}, focusEditable() {},
    replaceLinksWithMarkdown: () => null,
  });
  const a = { name: "image.png", type: "image/png", size: 42, lastModified: 1 };
  const duplicateWrapper = { ...a, lastModified: 2 };
  const paste = (files, items) => handler({
    clipboardData: { files, items, getData: () => "" },
    preventDefault: () => prevented++,
    currentTarget: { value: "", selectionStart: 0, selectionEnd: 0 },
  });
  let itemReads = 0;
  paste([a], [{ kind: "file", getAsFile: () => { itemReads++; return duplicateWrapper; } }]);
  assert.deepEqual(images, [a], "one native image is not doubled by the items wrapper");
  assert.equal(itemReads, 0, "do not read the second representation when files is present");
  images.length = 0;
  const b = { ...a };
  paste([a, b], []);
  assert.deepEqual(images, [a, b], "distinct files with equal metadata remain distinct");
  images.length = 0;
  const svg = { name: "icon.svg", type: "image/svg+xml" };
  paste([], [{ kind: "file", getAsFile: () => a }, { kind: "file", getAsFile: () => null }, { kind: "file", getAsFile: () => svg }]);
  assert.deepEqual(images, [a], "items-only browsers still import images once");
  assert.deepEqual(documents, [svg], "items-only mixed paste retains documents");
  paste([a], []);
  assert.deepEqual(images, [a, a], "separate intentional paste events are not suppressed");
  assert.equal(prevented, 4);
});

test("registers /durable and /swarm built-in slash commands with trilingual copy and streaming support", () => {
  const durable = BUILTIN_SLASH_COMMANDS.find((cmd) => cmd.name === "durable");
  const swarm = BUILTIN_SLASH_COMMANDS.find((cmd) => cmd.name === "swarm");

  assert.deepEqual(durable, {
    name: "durable",
    description: "chat.commandDurable",
    source: "builtin",
    availableWhileStreaming: true,
  });
  assert.deepEqual(swarm, {
    name: "swarm",
    description: "chat.commandSwarm",
    source: "builtin",
    availableWhileStreaming: true,
  });

  const zhCN = zhCNLocale.messages;
  const zhTW = zhTWLocale.messages;
  const en = enLocale.messages;
  assert.equal(zhCN["chat.commandDurable"], "持久化长任务（独立进程断点续跑）：/durable <任务> | status | resume | cancel");
  assert.equal(zhCN["chat.commandSwarm"], "多代理并行协作面板与调度：/swarm [目标] | status | stop | steer");
  assert.ok(zhTW["chat.commandDurable"] && zhTW["chat.commandSwarm"]);
  assert.ok(en["chat.commandDurable"] && en["chat.commandSwarm"]);

  const tZh = (key) => zhCN[key] ?? key;
  const durMatches = BUILTIN_SLASH_COMMANDS.filter((cmd) =>
    cmd.name.toLowerCase().includes("dur") || getSlashDescription(cmd, tZh).toLowerCase().includes("dur"),
  );
  const swaMatches = BUILTIN_SLASH_COMMANDS.filter((cmd) =>
    cmd.name.toLowerCase().includes("swa") || getSlashDescription(cmd, tZh).toLowerCase().includes("swa"),
  );
  assert.deepEqual(durMatches.map((c) => c.name), ["durable"]);
  assert.deepEqual(swaMatches.map((c) => c.name), ["swarm"]);
  assert.equal(slashMatchRank(durable, "dur", tZh), 1);
  assert.equal(slashMatchRank(swarm, "swarm", tZh), 0);

  // Prefix /dur and /swa complete to `/durable ` / `/swarm `, while exact `/swarm` submits directly (also while streaming)
  assert.equal(submitsSlashCommandOnEnter("/dur", durable, false), false);
  assert.equal(submitsSlashCommandOnEnter("/swa", swarm, false), false);
  assert.equal(submitsSlashCommandOnEnter("/durable", durable, true), true);
  assert.equal(submitsSlashCommandOnEnter("/swarm", swarm, true), true);
  assert.equal(offersBuiltinSlashCommandWhileStreaming("/durable status"), true);
  assert.equal(offersBuiltinSlashCommandWhileStreaming("/swarm"), true);
});

test("lazy-loads heavy overlays and menus via next/dynamic without static imports", () => {
  const source = [
    readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8"),
    readFileSync(new URL("./chat-input/ChatInputLazyControls.tsx", import.meta.url), "utf8"),
    readFileSync(new URL("./chat-input/useChatInputUndoAndEffects.ts", import.meta.url), "utf8"),
  ].join("\n");
  for (const mod of ["ImagePreview", "ComposerQueue", "SavedPromptMenu", "NativeComposerAddMenu", "ModelSelector"]) {
    assert.doesNotMatch(source, new RegExp(`^import\\s+\\{[^}]*\\}\\s+from\\s+["']\\.{1,2}/${mod}["']`, "m"));
    assert.match(source, new RegExp(`dynamic\\(\\s*\\(\\)\\s*=>\\s*import\\(["']\\.{1,2}/${mod}["']\\)`));
  }
  assert.match(source, /recoverableSubmissions\.some\(needsPromptRecovery\)/);
  assert.match(source, /pi:composer-preferences-change/);
});

test("handleKeyDown guards undo/redo against IME composition and delegates Ctrl+Z outside composition", () => {
  let undoCalls = 0;
  const run = (overrides) => chatInputCallback("handleKeyDown", {
    Date: { now: () => 1000 },
    COMPOSITION_END_ENTER_GRACE_MS: 100,
    isComposingRef: { current: false },
    lastCompositionEndAtRef: { current: 0 },
    isMobile: false,
    isStreaming: false,
    awaitingContinuation: false,
    slashMenuOpen: false,
    slashQuery: null,
    atPluginEnabled: false,
    atPluginMenuOpen: false,
    atMenuOpen: false,
    atQuery: null,
    historyMenuOpen: false,
    inputHistory: [],
    value: "abc",
    handleUndoRedoShortcut: () => { undoCalls += 1; return true; },
    ...overrides,
  });

  run({ isComposingRef: { current: true } })({
    key: "z", ctrlKey: true, shiftKey: false, altKey: false, metaKey: false,
    nativeEvent: { isComposing: false, keyCode: 90 }, preventDefault() {},
  });
  assert.equal(undoCalls, 0, "IME composition must block undo shortcut");

  run({})({
    key: "z", ctrlKey: true, shiftKey: false, altKey: false, metaKey: false,
    nativeEvent: { isComposing: false, keyCode: 90 }, preventDefault() {},
  });
  assert.equal(undoCalls, 1, "Ctrl+Z outside composition triggers undo/redo handler");
});

test("continue icon button omits visible label while centering icon and model selector preserves descender clearance", () => {
  const input = [
    readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8"),
    readFileSync(new URL("./chat-input/ChatInputLazyControls.tsx", import.meta.url), "utf8"),
  ].join("\n");
  const selector = readFileSync(new URL("./ModelSelector.tsx", import.meta.url), "utf8");
  const composerCss = readFileSync(new URL("../app/composer.css", import.meta.url), "utf8");

  assert.match(input, /data-pi-continue-button=\{allowEmptyContinue \? "true" : undefined\}/);
  assert.match(input, /chat-composer-send--continue/);
  assert.doesNotMatch(input, /<span className="chat-composer-send-label">继续<\/span>/);
  assert.match(composerCss, /\.chat-composer-card button\.chat-composer-send\.chat-composer-send--continue\s*\{[^}]*align-items:\s*center;[^}]*justify-content:\s*center;/);
  assert.doesNotMatch(composerCss, /\.chat-composer-card button\.chat-composer-send\.chat-composer-send--continue\s*>\s*svg/);
  assert.match(composerCss, /\.chat-composer-card button\.chat-composer-send\s*>\s*svg,\s*\.chat-composer-card button\.chat-composer-followup\s*>\s*svg\s*\{[^}]*width:\s*15px;[^}]*height:\s*15px;/);
  assert.match(composerCss, /\.chat-composer-card \.chat-composer-model-controls \.model-selector > button,\s*\.chat-composer-card \.chat-composer-model-controls \.thinking-selector > button\s*\{[^}]*line-height:\s*1\.45;/);
  assert.match(input, /lineHeight:\s*1\.45[^>]*>\{currentName\}</);
  assert.match(selector, /lineHeight:\s*1\.45[^>]*>\{renderLabel\?\.\(currentName, value\?\.modelId\) \?\? currentName\}</);
});

test("high-context warning banner removed in favor of silent background compaction", () => {
  const input = [
    readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8"),
    readFileSync(new URL("./chat-input/ChatInputBanners.tsx", import.meta.url), "utf8"),
  ].join("\n");
  const windowSrc = readFileSync(new URL("./ChatWindow.tsx", import.meta.url), "utf8") + "\n" + readFileSync(new URL("./chat-window/useChatWindowSwarmAndStats.ts", import.meta.url), "utf8");
  const composerCss = readFileSync(new URL("../app/composer.css", import.meta.url), "utf8");
  const eventHandlerSrc = readFileSync(new URL("../hooks/use-agent-session/processAgentEvent.ts", import.meta.url), "utf8");

  assert.match(windowSrc, /onCompact=\{\(session \|\| isNew\) \? handleCompact : undefined\}/);
  assert.doesNotMatch(input, /data-pi-high-context-banner/);
  assert.doesNotMatch(input, /data-pi-high-context-compact-btn/);
  assert.doesNotMatch(input, /chat-high-context-banner/);
  assert.doesNotMatch(input, /showHighContextBanner/);
  assert.doesNotMatch(composerCss, /\.chat-high-context-banner\s*\{/);
  assert.doesNotMatch(composerCss, /\.chat-high-context-compact-btn\s*\{/);
  assert.match(eventHandlerSrc, /if \(event\.background === true\) break;/);
  assert.match(eventHandlerSrc, /if \(event\.background === true\) \{\s*if \(!event\.errorMessage && !event\.aborted && ctx\.sessionIdRef\.current\) \{\s*ctx\.loadSession\(ctx\.sessionIdRef\.current\);\s*\}\s*break;/);
});

test("Pi Durable composer toggle & on-demand popover contract keeps zero idle polling and lives in add menu when idle", () => {
  const input = [
    readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8"),
    readFileSync(new URL("./NativeComposerAddMenu.tsx", import.meta.url), "utf8"),
    readFileSync(new URL("./chat-input/NativeComposerModeControls.tsx", import.meta.url), "utf8"),
    readFileSync(new URL("./chat-input/ChatInputDurableControl.tsx", import.meta.url), "utf8"),
    readFileSync(new URL("./chat-input/useDurableComposerControls.ts", import.meta.url), "utf8"),
  ].join("\n");
  const windowSrc = readFileSync(new URL("./ChatWindow.tsx", import.meta.url), "utf8") + "\n" + readFileSync(new URL("./chat-window/useChatWindowSwarmAndStats.ts", import.meta.url), "utf8");
  const composerCss = readFileSync(new URL("../app/composer.css", import.meta.url), "utf8");

  assert.match(input, /data-pi-durable-toggle="true"/);
  assert.match(input, /data-pi-durable-status-btn="true"/);
  assert.match(input, /data-pi-durable-reload-btn="true"/);
  assert.match(input, /createPortal\(/);
  assert.match(input, /executionEngine === "pi" && onDurableModeChange/);
  assert.match(windowSrc, /wrapPromptForDurableMode\(message, true\)/);
  assert.match(composerCss, /\.chat-composer-durable-popover\s*\{[^}]*position:\s*fixed;/);
});

test("draft-store persists session references alone and preserves them across attachment and imperative updates", async () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const storageMap = new Map();
  storageMap.set("pi-enh-plugin-composer-draft-cache", "true");
  const storage = {
    get length() { return storageMap.size; },
    key(i) { return Array.from(storageMap.keys())[i] ?? null; },
    getItem(k) { return storageMap.get(String(k)) ?? null; },
    setItem(k, v) { storageMap.set(String(k), String(v)); },
    removeItem(k) { storageMap.delete(String(k)); },
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: "http://127.0.0.1:30141", search: "" },
      sessionStorage: storage,
      addEventListener() {},
      removeEventListener() {},
    },
  });

  try {
    const draftStoreMod = await jiti.import("@/lib/draft-store.ts");
    const refTarget = { id: "sess-ref-1", title: "Referenced Session", cwd: "/proj/a" };
    const key = "new:tab-1:/proj/a";
    draftStoreMod.clearDraft(key);
    draftStoreMod.setDraft(key, { value: "", images: [], references: [refTarget] });
    assert.equal(draftStoreMod.persistDraftNow(key), true, "reference-only draft must persist cleanly");

    const rawStored = JSON.parse(storage.getItem("pi-enh-composer-draft-v3:" + encodeURIComponent(key)));
    assert.deepEqual(rawStored.references, [refTarget]);

    const restoredScoped = draftStoreMod.getDraft("new:tab-2:/proj/a");
    assert.deepEqual(restoredScoped?.references, [refTarget]);

    const { createImperativeComposerHelpers } = await jiti.import("./chat-input/chatInputImperativeOps.ts");
    const attachedRefs = { current: [refTarget] };
    const valueRef = { current: "hello" };
    const attachedImagesRef = { current: [] };
    const attachedFilesRef = { current: [] };
    const ops = createImperativeComposerHelpers({
      textareaRef: { current: null },
      valueRef,
      value: "hello",
      draftKeyRef: { current: "sess-op-1" },
      attachedImagesRef,
      attachedFilesRef,
      attachedReferencesRef: attachedRefs,
      buildCurrentDraft: (overrides = {}) => ({
        value: "value" in overrides ? (overrides.value ?? "") : valueRef.current,
        images: "images" in overrides ? (overrides.images ?? []) : [],
        ...("files" in overrides ? (overrides.files?.length ? { files: overrides.files } : {}) : {}),
        ...("references" in overrides ? (overrides.references?.length ? { references: overrides.references } : {}) : { references: attachedRefs.current }),
      }),
      pendingImageCountRef: { current: 0 },
      draftHydrationPromiseRef: { current: Promise.resolve() },
      pendingImageOwnersRef: { current: new Set() },
      pendingImagesForOwner: () => 0,
      setValue() {},
      setAtQuery() {},
      setHistoryMenuOpen() {},
      setAttachedImages() {},
      setAttachedFiles() {},
      setAttachedReferences() {},
      consumeDocumentFiles() {},
      processImageFiles: async () => false,
    });
    assert.equal(ops.appendAttachedImage({
      data: Buffer.from("tiny-png").toString("base64"),
      mimeType: "image/png",
    }), true);
    assert.deepEqual(draftStoreMod.getDraft("sess-op-1")?.references, [refTarget]);
    draftStoreMod.clearDraft(key);
    draftStoreMod.clearDraft("new:tab-2:/proj/a");
    draftStoreMod.clearDraft("sess-op-1");
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else delete globalThis.window;
    if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
    else delete globalThis.localStorage;
  }
});

test("ComposerQueue menu uses delete icon and two-step confirmation; ChatWindow drop respects composer-file-paste preference", () => {
  const queueSrc = readFileSync(new URL("./ComposerQueue.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(queueSrc, /关闭排队/);
  assert.match(queueSrc, /<QueueIcon kind="delete" \/>\s*\{menuConfirmDelete \? "确认删除排队消息" : "删除排队消息"\}/);

  const swarmStatsSrc = readFileSync(new URL("./chat-window/useChatWindowSwarmAndStats.ts", import.meta.url), "utf8");
  assert.match(swarmStatsSrc, /isComposerFilePasteEnabled\(\)/);
  assert.match(swarmStatsSrc, /file\.type\.startsWith\("image\/"\)/);
});

test("processAgentSessionEvent connected does not mark rpcPromptPendingRef solely from !isStreaming and useSessionReconciliation guards sessionPending", async () => {
  const { processAgentSessionEvent } = await jiti.import("../hooks/use-agent-session/processAgentEvent.ts");
  const rpcPromptPendingRef = { current: false };
  const ctx = {
    sessionIdRef: { current: "sess-conn" },
    nativeTaskClockRef: { current: null },
    optimisticUserMessageRef: { current: null },
    extensionUiRevisionRef: { current: 0 },
    agentStateRevisionRef: { current: 0 },
    notifiedPromptRunIdRef: { current: 0 },
    rememberConsumedQueueRequest: () => {},
    stopRequestedRef: { current: false },
    executionEngine: "pi",
    observeNativeTaskStart: () => {},
    recordNativeTaskTiming: () => {},
    syncLiveModel: () => {},
    scheduleEventStreamClose: () => {},
    notifyPromptStage: () => false,
    reconcileAgentState: async () => {},
    setRetryInfo: () => {},
    setIsCompacting: () => {},
    settleUiStage: () => false,
    setContextUsage: () => {},
    setData: () => {},
    loadSession: async () => null,
    sseConnectedOnceRef: { current: "sess-conn" },
    refreshPromptInbox: async () => {},
    setWebCardsRevision: () => {},
    dispatch: () => {},
    agentRunningRef: { current: false },
    sdkAgentActiveRef: { current: false },
    rpcPromptPendingRef,
    setAgentRunning: () => {},
    setAgentPhase: () => {},
    cancelEventStreamGrace: () => {},
    setExtensionDialogs: () => {},
    setExtensionCustomUis: () => {},
    assistantRunIdentityRef: { current: null },
    dataRef: { current: null },
    activeLeafIdRef: { current: null },
    promptRunIdRef: { current: 1 },
  };
  processAgentSessionEvent({ type: "connected", isRunning: true, isStreaming: false }, ctx);
  assert.equal(rpcPromptPendingRef.current, false, "non-streaming connected snapshot must not assume rpcPromptPendingRef");

  const reconSrc = readFileSync(new URL("../hooks/use-agent-session/useSessionReconciliation.ts", import.meta.url), "utf8");
  const hookSrc = readFileSync(new URL("../hooks/useAgentSession.ts", import.meta.url), "utf8");
  assert.match(hookSrc, /sessionPending:\s*isPendingLocalOnly/);
  assert.match(reconSrc, /sessionPending\?: boolean/);
  assert.doesNotMatch(reconSrc, /!state\.isStreaming/);
  assert.doesNotMatch(hookSrc, /!liveState\?\.isStreaming/);
});

test("ModelSelector keeps filter input visible above threshold without auto-focusing or triggering soft keyboard", () => {
  const selectorSrc = readFileSync(new URL("./ModelSelector.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(selectorSrc, /\bautoFocus\b/);
  assert.match(selectorSrc, /placeholder=\{t\("chat\.filterModels"\)\}/);
  assert.doesNotMatch(selectorSrc, /autoFocus=\{!isMobile\}/);
});

test("extractSlashQuery triggers with existing text and preserves prefix on apply", async () => {
  const { createJiti } = await import("jiti");
  const jiti = createJiti(import.meta.url, { alias: { "@": new URL("..", import.meta.url).pathname } });
  const { extractSlashQuery, applySlashCommandToValue } = await jiti.import("./chat-input/chat-input-helpers.tsx");
  assert.deepEqual(extractSlashQuery("/swa"), { start: 0, query: "swa" });
  assert.deepEqual(extractSlashQuery("／"), { start: 0, query: "" });
  assert.deepEqual(extractSlashQuery("你好 /swa"), { start: 3, query: "swa" });
  assert.deepEqual(extractSlashQuery("已有内容/"), { start: 4, query: "" });
  assert.deepEqual(extractSlashQuery("第一行\n/comp"), { start: 4, query: "comp" });
  assert.equal(extractSlashQuery("已有内容 /swarm "), null);
  assert.equal(extractSlashQuery("http://10.0.0.2:30140/api"), null);
  assert.equal(extractSlashQuery("components/ChatInput.tsx"), null);
  assert.equal(extractSlashQuery("你好 /swa", true), null);
  assert.equal(applySlashCommandToValue("/swa", "swarm"), "/swarm ");
  assert.equal(applySlashCommandToValue("先分析一下 /swa", "swarm"), "先分析一下 /swarm ");
  assert.equal(applySlashCommandToValue("先分析一下/swa", "swarm"), "先分析一下/swarm ");
});


test("textarea IME composition prevents stray newlines and releases Enter on keyup", () => {
  const source = readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8");
  assert.match(source, /compositionEnterReleasedRef = useRef\(true\)/);
  assert.match(source, /compositionConfirmKeyActiveRef = useRef\(false\)/);
  assert.match(source, /onCompositionEnd=\{[\s\S]*?compositionEnterReleasedRef\.current = !compositionConfirmKeyActiveRef\.current;/);
  assert.match(source, /onKeyUp=\{\(\) => \{[\s\S]*?compositionConfirmKeyActiveRef\.current = false;\s*\n\s*compositionEnterReleasedRef\.current = true;\s*\n\s*\}\}/);
  assert.match(source, /if \(sendShortcut && \(isComposing \|\| recentlyComposed\)\) \{[\s\S]*?e\.preventDefault\(\);\s*\n\s*return;/);
});
