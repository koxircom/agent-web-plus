import assert from 'node:assert/strict';
import test from 'node:test';
import { createJiti } from 'jiti';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const jiti = createJiti(import.meta.url, { jsx: { runtime: 'automatic' }, tsconfigPaths: true });
const { MessageView } = await jiti.import('./MessageView.tsx');
const { ExtensionWidgets } = await jiti.import('./ExtensionWidgets.tsx');
const { I18nProvider } = await jiti.import('@/hooks/useI18n');
const { setToolCallExpanded, clearExpandedToolCalls } = await jiti.import('@/lib/tool-call-expansion');
const render = element => renderToStaticMarkup(React.createElement(I18nProvider, null, element));
function assertProtectedPre(html, expectedText) {
  assert.ok(html.includes(expectedText), 'fixture content was not rendered');
  const tags = [...html.matchAll(/<pre\b[^>]*>/g)].map(match => match[0]);
  assert.ok(tags.length, 'fixture must render a pre element');
  for (const tag of tags) {
    assert.match(tag, /data-pi-native-code-guard="true"/);
    assert.match(tag, /translate="no"/);
    assert.match(tag, /data-no-translate="true"/);
    assert.match(tag, /spellcheck="false"/i);
  }
}
test('expanded tool input and result own their scan protection', () => {
  const id = 'synthetic-native-pre-guard';
  const block = { type: 'toolCall', toolCallId: id, toolName: 'bash', input: { command: 'synthetic-command' } };
  const message = { role: 'assistant', provider: 'fixture', model: 'fixture', content: [block] };
  const result = { role: 'toolResult', toolCallId: id, toolName: 'bash', content: [{ type: 'text', text: 'synthetic-result' }], isError: false };
  clearExpandedToolCalls();
  setToolCallExpanded(id, true);
  try {
    const html = render(React.createElement(MessageView, { message, toolResults: new Map([[id, result]]) }));
    assertProtectedPre(html, 'synthetic-result');
    assert.match(html, /synthetic-command/);
  } finally { clearExpandedToolCalls(); }
});
test('expanded extension widget owns its scan protection', () => {
  const html = render(React.createElement(ExtensionWidgets, { widgets: [{ key: 'fixture', lines: ['synthetic-widget-one', 'synthetic-widget-two'] }] }));
  assertProtectedPre(html, 'synthetic-widget-one');
});
