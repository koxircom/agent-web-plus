import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { ComposerQueue } from '../components/ComposerQueue';
import { VerticalResizeHandle } from '../components/VerticalResizeHandle';
import { I18nProvider } from '../hooks/useI18n';

const engine = (window as Window & { __QUEUE_FIXTURE_ENGINE__?: string }).__QUEUE_FIXTURE_ENGINE__ === 'pi' ? 'pi' : 'codex';
const configuredRowCount = (window as Window & { __QUEUE_FIXTURE_COUNT__?: number }).__QUEUE_FIXTURE_COUNT__;
const rowCount = typeof configuredRowCount === 'number' ? Math.max(0, configuredRowCount) : 12;

function Fixture() {
  const fixtureWindow = window as Window & { __QUEUE_FIXTURE_RENDER_COUNT__?: number };
  fixtureWindow.__QUEUE_FIXTURE_RENDER_COUNT__ = (fixtureWindow.__QUEUE_FIXTURE_RENDER_COUNT__ ?? 0) + 1;
  const [goalHost, setGoalHost] = useState<HTMLDivElement | null>(null);
  const followUp = Array.from({ length: rowCount }, (_, index) => `合成排队消息 ${index + 1}`);
  return <I18nProvider>
    <div className="chat-composer-footer" data-pi-execution-engine={engine} style={{ maxWidth: 850, margin: '32px auto' }}>
      <ComposerQueue sessionId="fixture-session" executionEngine={engine} queuedMessages={{ steering: [], followUp, queueTokens: { steering: [], followUp: followUp.map((_, index) => `fixture-token-${index}`) }, requestIds: { steering: [], followUp: followUp.map((_, index) => `fixture-request-${index}`) } }} syncStatus="ready" goalVisible onGoalHostChange={setGoalHost} />
      {goalHost && createPortal(<div className="chat-composer-goal-summary" role="group" aria-label="当前目标，进行中的目标：合成验收目标">
        <span className="chat-composer-goal-status">进行中的目标</span>
        <span className="chat-composer-goal-text">合成验收目标</span>
        <button type="button" className="chat-composer-goal-action chat-composer-goal-pause-btn" aria-label="暂停目标">暂停</button>
        <button type="button" className="chat-composer-goal-action chat-composer-goal-delete-btn" aria-label="删除目标">删除</button>
      </div>, goalHost)}
      <div className="chat-composer-card" style={{ position: 'relative', margin: '0 auto', maxWidth: 820, border: '1px solid var(--border)', borderRadius: 18, height: 100 }}><VerticalResizeHandle aria-label="调整输入框高度" />输入框</div>
    </div>
  </I18nProvider>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
