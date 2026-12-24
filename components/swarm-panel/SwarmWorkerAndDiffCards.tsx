"use client";

import { Fragment, useState } from "react";
import type { Translate } from "@/lib/i18n/types";
import { formatCompactTokens } from "@/lib/format-tokens";
import {
  deriveWorkerGateDisplayState,
  detectSwarmUiLocale,
  deriveWorkerVerificationState,
  formatSwarmRelativeTime,
  gateStatusTone,
  verificationStateTone,
  workerOutcomeLabel,
  workerOutcomeTone,
  workerStatusTone,
  workerVerificationLabel,
  type SwarmExecutionBackend,
  type SwarmWorker,
  type SwarmWorkerExecutionEngine,
  type SwarmWorktreeDiffSummary,
} from "../swarm-panel-state";

export function SwarmIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="5" r="2.5" />
      <circle cx="5" cy="18" r="2.5" />
      <circle cx="19" cy="18" r="2.5" />
      <path d="M10.7 7.1 6.3 15.8M13.3 7.1l4.4 8.7M7.5 18h9" />
    </svg>
  );
}

export function CloseIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <line x1="6" y1="6" x2="18" y2="18" />
      <line x1="18" y1="6" x2="6" y2="18" />
    </svg>
  );
}

export function RefreshIcon({ size = 13, spinning = false }: { size?: number; spinning?: boolean }) {
  return (
    <svg className={spinning ? "sidebar-spin" : undefined} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <polyline points="21 3 21 9 15 9" />
    </svg>
  );
}

export function PlusIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

export function StopIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}

export function BranchIcon({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="6" y1="3" x2="6" y2="15" />
      <circle cx="18" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M18 9a9 9 0 0 1-9 9" />
    </svg>
  );
}

export async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown; message?: unknown };
    if (typeof data.error === "string" && data.error.trim()) return data.error.trim();
    if (typeof data.message === "string" && data.message.trim()) return data.message.trim();
  } catch {}
  return `${fallback} (HTTP ${res.status})`;
}


export function WorkerCard({
  worker,
  boardExecutionEngine,
  boardExecutionBackend,
  steerOpen,
  steerText,
  steering,
  decisionInput = "",
  resolvingDecision = false,
  rerunning = false,
  t,
  onOpenSteer,
  onCancelSteer,
  onSteerTextChange,
  onSubmitSteer,
  onMentionWorker,
  onDecisionInputChange,
  onResolveDecision,
  onRerunWorker,
  onInspectSession,
}: {
  worker: SwarmWorker;
  boardExecutionEngine?: SwarmWorkerExecutionEngine;
  boardExecutionBackend?: SwarmExecutionBackend;
  steerOpen: boolean;
  steerText: string;
  steering: boolean;
  decisionInput?: string;
  resolvingDecision?: boolean;
  rerunning?: boolean;
  t: Translate;
  onOpenSteer: () => void;
  onCancelSteer: () => void;
  onSteerTextChange: (text: string) => void;
  onSubmitSteer: () => void;
  onMentionWorker: () => void;
  onDecisionInputChange?: (text: string) => void;
  onResolveDecision?: (answer: string) => void;
  onRerunWorker?: (params: { instruction?: string; model?: string; cascadeDownstream: boolean }) => void;
  onInspectSession?: () => void;
}) {
  const [rerunOpen, setRerunOpen] = useState(false);
  const [rerunInstruction, setRerunInstruction] = useState("");
  const [rerunModel, setRerunModel] = useState(worker.model ?? "");
  const [rerunCascade, setRerunCascade] = useState(true);
  const isTerminalForRerun =
    worker.status === "done"
    || worker.status === "failed"
    || worker.status === "blocked"
    || worker.status === "aborted"
    || worker.status === "skipped";
  const uiLocale = detectSwarmUiLocale(t);
  const gateState = deriveWorkerGateDisplayState(worker);
  const verificationState = deriveWorkerVerificationState(worker);
  const showVerificationBadge = Boolean(
    worker.verificationState || worker.status === "done" || worker.outcome !== "pending",
  );
  const showGate = Boolean(worker.gateCommand || worker.gateResult || worker.gateRepairs > 0);
  const effectiveIso = worker.effectiveIsolation ?? worker.isolation;
  const cardStateClass =
    worker.status === "working" || gateState === "repairing"
      ? " is-working"
      : worker.status === "failed" || worker.outcome === "failed"
        ? " is-failed"
        : "";

  return (
    <article className={`swarm-worker-card${cardStateClass}`} data-swarm-worker={worker.name}>
      <div className="swarm-worker-head">
        <div className="swarm-worker-identity">
          <span className="swarm-worker-name">{`@${worker.name}`}</span>
          <span className="swarm-worker-role">{worker.role}</span>
        </div>
        <span className="swarm-badge is-muted">
          {t(`swarm.isolation.${effectiveIso}`)}
        </span>
      </div>

      {/* Separated self-reported status & objective outcome badges */}
      <div className="swarm-worker-badges">
        <span
          className={`swarm-badge is-${workerStatusTone(worker.status)}`}
          title={t("swarm.fleet.selfReport")}
          data-swarm-worker-status={worker.status}
        >
          {t(`swarm.status.${worker.status}`)}
        </span>
        <span
          className={`swarm-badge is-${workerOutcomeTone(worker.outcome)}`}
          title={t("swarm.fleet.objectiveResult")}
          data-swarm-worker-outcome={worker.outcome}
        >
          {workerOutcomeLabel(worker.outcome, uiLocale, t)}
        </span>
        {showVerificationBadge && (
          <span
            className={`swarm-badge is-${verificationStateTone(verificationState)}`}
            data-swarm-worker-verification={verificationState}
          >
            {workerVerificationLabel(verificationState, uiLocale)}
          </span>
        )}
        {((worker.executionEngine ?? boardExecutionEngine) === "codex" || (worker.executionEngine ?? boardExecutionEngine) === "acp") && (
          <span className="swarm-badge is-accent" data-swarm-worker-engine={worker.executionEngine ?? boardExecutionEngine}>
            {t((worker.executionEngine ?? boardExecutionEngine) === "acp" ? "swarm.engine.acp" : "swarm.engine.codex")}
          </span>
        )}
        {(worker.executionBackend ?? boardExecutionBackend) === "durable" && (
          <span className="swarm-badge is-accent" data-swarm-worker-backend="durable">
            {t("swarm.backend.durable")}
          </span>
        )}
        {worker.usage && worker.usage.totalTokens > 0 && (
          <span className="swarm-badge is-muted" data-swarm-worker-usage={worker.name}>
            {t("swarm.usage.workerCompact", { tokens: formatCompactTokens(worker.usage.totalTokens) })}
            {typeof worker.usage.cost === "number" ? ` · $${worker.usage.cost.toFixed(4)}` : ""}
          </span>
        )}
      </div>

      {/* DAG needs + Worktree branch + Artifact SHA + Dynamic spawn + Durable conversation */}
      {(Boolean(worker.model) || worker.needs.length > 0 || worker.worktreeBranch || worker.artifact || worker.spawnedByWorkerId || typeof worker.durableConversationId === "number") && (
        <div className="swarm-worker-meta">
          {worker.model && (
            <span className="swarm-mono-chip" data-swarm-worker-model={worker.model}>
              {`${t("swarm.fleet.modelBadge")}: ${worker.model}`}
            </span>
          )}
          {worker.needs.map((need) => (
            <span key={need} className="swarm-need-tag">
              {`${t("swarm.fleet.needs")}: @${need}`}
            </span>
          ))}
          {worker.spawnedByWorkerId && (
            <span className="swarm-need-tag" data-swarm-spawned-by={worker.spawnedByWorkerId}>
              {t("swarm.fleet.spawnedBy", { name: worker.spawnedByWorkerId })}
            </span>
          )}
          {typeof worker.durableConversationId === "number" && (
            <span className="swarm-mono-chip" data-swarm-durable-conv={worker.durableConversationId}>
              {t("swarm.fleet.durableConv", { id: worker.durableConversationId })}
            </span>
          )}
          {worker.worktreeBranch && (
            <span className="swarm-mono-chip" title={`${t("swarm.fleet.branch")}: ${worker.worktreeBranch}`}>
              <BranchIcon />
              <span>{worker.worktreeBranch}</span>
            </span>
          )}
          {worker.artifact && (
            <span
              className="swarm-mono-chip"
              data-swarm-worker-artifact={worker.artifact.headSha}
              title={worker.artifact.headSha}
            >
              {uiLocale === "en"
                ? `Artifact ${worker.artifact.headSha.slice(0, 7)} · ${worker.artifact.changedFiles.length} file(s)`
                : uiLocale === "zh-TW"
                  ? `產物 ${worker.artifact.headSha.slice(0, 7)} · ${worker.artifact.changedFiles.length} 個變更檔`
                  : `产物 ${worker.artifact.headSha.slice(0, 7)} · ${worker.artifact.changedFiles.length} 个变更文件`}
            </span>
          )}
        </div>
      )}

      {/* Shell Gate status & repair count */}
      {showGate && (
        <div className="swarm-gate-box" data-swarm-worker-gate={gateState}>
          <div className="swarm-gate-row">
            <span className={`swarm-badge is-${gateStatusTone(gateState)}`}>
              {t(`swarm.gate.${gateState}`)}
            </span>
            {worker.gateRepairs > 0 && (
              <span className="swarm-badge is-warning">
                {t("swarm.gate.repairs", { count: worker.gateRepairs })}
              </span>
            )}
            {worker.gateResult?.exitCode !== null && worker.gateResult?.exitCode !== undefined && (
              <span className="swarm-section-meta">
                {t("swarm.gate.exitCode", { code: worker.gateResult.exitCode })}
              </span>
            )}
          </div>
          {worker.gateCommand && (
            <span className="swarm-mono-chip" title={worker.gateCommand}>
              {worker.gateCommand}
            </span>
          )}
          {(worker.gateResult?.summary || worker.gateResult?.errorSummary) && (
            <div className="swarm-gate-summary">
              {worker.gateResult.errorSummary || worker.gateResult.summary}
            </div>
          )}
        </div>
      )}

      {(worker.summary || worker.error) && (
        <p className="swarm-worker-summary">{worker.error || worker.summary}</p>
      )}

      {/* Pending Human Decision Checkpoint Card */}
      {worker.status === "waiting_decision" && worker.pendingDecision && (
        <div className="swarm-decision-box" data-swarm-decision-box={worker.name}>
          <span className="swarm-decision-heading">{t("swarm.decision.heading")}</span>
          <div className="swarm-decision-question">{worker.pendingDecision.question}</div>
          {Array.isArray(worker.pendingDecision.options) && worker.pendingDecision.options.length > 0 && (
            <div className="swarm-decision-options">
              {worker.pendingDecision.options.map((opt, idx) => (
                <button
                  key={idx}
                  type="button"
                  className="swarm-btn is-sm"
                  disabled={resolvingDecision}
                  data-swarm-decision-option={opt}
                  onClick={() => onResolveDecision?.(opt)}
                >
                  {opt}
                </button>
              ))}
            </div>
          )}
          <div className="swarm-btn-group">
            <input
              type="text"
              className="swarm-input"
              style={{ flex: "1 1 160px" }}
              value={decisionInput}
              placeholder={t("swarm.decision.placeholder")}
              onChange={(event) => onDecisionInputChange?.(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && !resolvingDecision && decisionInput.trim()) {
                  event.preventDefault();
                  onResolveDecision?.(decisionInput);
                }
              }}
            />
            <button
              type="button"
              className="swarm-btn is-sm is-primary"
              disabled={resolvingDecision || !decisionInput.trim()}
              data-swarm-action="resolve-decision"
              onClick={() => onResolveDecision?.(decisionInput)}
            >
              {resolvingDecision ? t("swarm.decision.submitting") : t("swarm.decision.submit")}
            </button>
          </div>
        </div>
      )}

      {/* Inline Steer Box */}
      {steerOpen && (
        <div className="swarm-steer-box" data-swarm-steer-box={worker.name}>
          <span className="swarm-steer-title">
            {t("swarm.fleet.steerTitle", { name: worker.name })}
          </span>
          <input
            type="text"
            className="swarm-input"
            value={steerText}
            placeholder={t("swarm.fleet.steerPlaceholder")}
            onChange={(event) => onSteerTextChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing && !steering && steerText.trim()) {
                event.preventDefault();
                onSubmitSteer();
              }
            }}
          />
          <div className="swarm-btn-group">
            <button
              type="button"
              className="swarm-btn is-sm is-primary"
              disabled={steering || !steerText.trim()}
              onClick={onSubmitSteer}
              data-swarm-action="send-steer"
            >
              {steering ? t("swarm.fleet.steerSending") : t("swarm.fleet.steerSend")}
            </button>
            <button
              type="button"
              className="swarm-btn is-sm"
              disabled={steering}
              onClick={onCancelSteer}
            >
              {t("swarm.fleet.steerCancel")}
            </button>
          </div>
        </div>
      )}

      {rerunOpen && (
        <div className="swarm-steer-box" data-swarm-rerun-box={worker.name}>
          <span className="swarm-steer-title">
            {t("swarm.rerun.title", { name: worker.name })}
          </span>
          <input
            type="text"
            className="swarm-input"
            data-swarm-rerun-instruction={worker.name}
            value={rerunInstruction}
            placeholder={t("swarm.rerun.instructionPlaceholder")}
            onChange={(event) => setRerunInstruction(event.target.value)}
          />
          <input
            type="text"
            className="swarm-input"
            data-swarm-rerun-model={worker.name}
            value={rerunModel}
            placeholder={t("swarm.rerun.modelPlaceholder")}
            onChange={(event) => setRerunModel(event.target.value)}
          />
          <label className="swarm-auto-plan-check">
            <input
              type="checkbox"
              data-swarm-rerun-cascade={worker.name}
              checked={rerunCascade}
              onChange={(event) => setRerunCascade(event.target.checked)}
            />
            <span>{t("swarm.rerun.cascade")}</span>
          </label>
          <div className="swarm-btn-group">
            <button
              type="button"
              className="swarm-btn is-sm is-primary"
              disabled={rerunning}
              data-swarm-action="confirm-rerun-worker"
              onClick={() => {
                onRerunWorker?.({
                  instruction: rerunInstruction,
                  model: rerunModel,
                  cascadeDownstream: rerunCascade,
                });
                setRerunOpen(false);
              }}
            >
              {rerunning ? t("swarm.rerun.submitting") : t("swarm.rerun.confirm")}
            </button>
            <button
              type="button"
              className="swarm-btn is-sm"
              disabled={rerunning}
              onClick={() => setRerunOpen(false)}
            >
              {t("swarm.common.cancel")}
            </button>
          </div>
        </div>
      )}

      {/* Worker Equal-Height Actions */}
      <div className="swarm-btn-group" data-swarm-worker-actions={worker.name}>
        <button
          type="button"
          className={`swarm-btn is-sm${steerOpen ? " is-active" : ""}`}
          onClick={onOpenSteer}
          disabled={worker.status === "aborted" || worker.status === "skipped"}
          data-swarm-action="steer"
        >
          {t("swarm.fleet.steer")}
        </button>
        <button
          type="button"
          className="swarm-btn is-sm"
          onClick={onMentionWorker}
          data-swarm-action="mention"
        >
          {t("swarm.fleet.mentionAction")}
        </button>
        {isTerminalForRerun && onRerunWorker && (
          <button
            type="button"
            className={`swarm-btn is-sm${rerunOpen ? " is-active" : ""}`}
            onClick={() => setRerunOpen((v) => !v)}
            disabled={rerunning}
            data-swarm-action="rerun-worker"
          >
            {rerunning ? t("swarm.rerun.submitting") : t("swarm.rerun.button")}
          </button>
        )}
        {onInspectSession && (worker.subagentSessionId || worker.durableSessionId) && (
          <button
            type="button"
            className="swarm-btn is-sm"
            onClick={onInspectSession}
            data-swarm-action="open-worker-session"
          >
            {t("swarm.fleet.inspectSession")}
          </button>
        )}
      </div>
    </article>
  );
}

export function PatchDiffPreview({
  entry,
  t,
}: {
  entry?: { loading?: boolean; patch?: string; truncated?: boolean; error?: string };
  t: Translate;
}) {
  if (!entry || entry.loading) {
    return <div className="swarm-section-meta">{t("swarm.diff.loadingPatch")}</div>;
  }
  if (entry.error) {
    return <div className="swarm-section-meta" style={{ color: "#ef4444" }}>{entry.error}</div>;
  }
  if (!entry.patch || !entry.patch.trim()) {
    return <div className="swarm-section-meta">{t("swarm.diff.emptyPatch")}</div>;
  }
  const lines = entry.patch.split(/\r?\n/);
  return (
    <div data-swarm-patch-preview="true">
      <pre className="swarm-diff-patch">
        {lines.map((line, i) => {
          const cls = line.startsWith("+") && !line.startsWith("+++")
            ? " is-add"
            : line.startsWith("-") && !line.startsWith("---")
              ? " is-del"
              : line.startsWith("@@")
                ? " is-hunk"
                : "";
          return <span key={i} className={`swarm-diff-patch-line${cls}`}>{line}</span>;
        })}
      </pre>
      {entry.truncated && <div className="swarm-section-meta">{t("swarm.diff.patchTruncated")}</div>}
    </div>
  );
}

export function DiffSummaryRow({
  diff,
  expanded,
  expandedPatchKeys,
  patchCache,
  t,
  onToggle,
  onTogglePatch,
  onMergeWorker,
}: {
  diff: SwarmWorktreeDiffSummary;
  expanded: boolean;
  expandedPatchKeys: ReadonlySet<string>;
  patchCache: Record<string, { loading?: boolean; patch?: string; truncated?: boolean; error?: string }>;
  t: Translate;
  onToggle: () => void;
  onTogglePatch?: (workerId: string, filePath: string) => void;
  onMergeWorker?: () => void;
}) {
  return (
    <div className="swarm-diff-item" data-swarm-diff-worker={diff.workerName}>
      <div className="swarm-diff-row">
        <div className="swarm-diff-meta">
          <span className="swarm-worker-name">{`@${diff.workerName}`}</span>
          {diff.branch && (
            <span className="swarm-mono-chip" title={diff.branch}>
              <BranchIcon />
              <span>{diff.branch}</span>
            </span>
          )}
          <span className="swarm-section-meta">
            {t("swarm.diff.filesCount", { count: diff.filesChanged })}
          </span>
          <span className="swarm-diff-stat-add">{`+${diff.insertions}`}</span>
          <span className="swarm-diff-stat-del">{`-${diff.deletions}`}</span>
          {diff.merged && (
            <span className="swarm-badge is-ok">{t("swarm.diff.merged")}</span>
          )}
          {diff.cleanedUp && (
            <span className="swarm-badge is-muted">{t("swarm.diff.cleaned")}</span>
          )}
        </div>
        <div className="swarm-btn-group">
          {diff.canMerge && !diff.merged && onMergeWorker && (
            <button
              type="button"
              className="swarm-btn is-sm is-primary"
              onClick={onMergeWorker}
              data-swarm-action="merge-worker"
            >
              {t("swarm.diff.mergeWorkerButton")}
            </button>
          )}
          <button
            type="button"
            className="swarm-btn is-sm"
            onClick={onToggle}
            aria-expanded={expanded}
            data-swarm-action="toggle-diff"
          >
            {expanded ? t("swarm.diff.hideDiff") : t("swarm.diff.viewDiff")}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="swarm-diff-files">
          {diff.files.length === 0 ? (
            <span className="swarm-section-meta">{diff.reason || t("swarm.diff.noFileDetails")}</span>
          ) : (
            diff.files.map((file) => {
              const patchKey = `${diff.workerId}\0${file.path}`;
              const patchOpen = expandedPatchKeys.has(patchKey);
              const patchEntry = patchCache[patchKey];
              return (
                <Fragment key={file.path}>
                  <div className="swarm-diff-file-row">
                    <span className="swarm-diff-file-path" title={file.path}>
                      {file.status ? `[${file.status}] ${file.path}` : file.path}
                    </span>
                    <span className="swarm-diff-file-nums">
                      {file.binary ? (
                        <span>{t("swarm.diff.binary")}</span>
                      ) : (
                        <>
                          <span className="swarm-diff-stat-add">{`+${file.additions}`}</span>
                          <span className="swarm-diff-stat-del">{`-${file.deletions}`}</span>
                        </>
                      )}
                      {onTogglePatch && (
                        <button
                          type="button"
                          className="swarm-btn is-sm"
                          data-swarm-action="toggle-patch"
                          onClick={() => onTogglePatch(diff.workerId, file.path)}
                        >
                          {patchOpen ? t("swarm.diff.hidePatch") : t("swarm.diff.previewPatch")}
                        </button>
                      )}
                    </span>
                  </div>
                  {patchOpen && <PatchDiffPreview entry={patchEntry} t={t} />}
                </Fragment>
              );
            })
          )}
          {diff.diffStatText && (
            <pre className="swarm-diff-preview">{diff.diffStatText}</pre>
          )}
        </div>
      )}
    </div>
  );
}
