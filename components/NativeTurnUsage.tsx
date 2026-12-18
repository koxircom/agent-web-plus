"use client";

import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useEnhancementPreference } from "@/hooks/useEnhancementPreference";
import { formatCompactTokens, formatExactTokens } from "@/lib/format-tokens";
import { createPricingRateResolver, useUsagePricingRates } from "@/lib/client-usage-pricing";
import { calculateTokenCostUsd, isPositivePricingRate } from "@/lib/token-cost-pricing";
import type { NativeTurnUsageValue } from "@/lib/native-turn-usage";

export type { NativeTurnUsageValue } from "@/lib/native-turn-usage";

const DEEPSEEK_OFFPEAK_RATES = { input: 0.15, output: 0.6, cacheRead: 0.003 };

function formatTokens(value: number): string {
  return formatCompactTokens(value, { fallback: "不可用" });
}

function formatCost(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) return "不可用";
  return `$${value.toFixed(4)}`;
}

function formatCount(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "不可用";
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(value);
}

function formatCacheHitRate(input: number, cacheRead: number): string {
  if (!Number.isFinite(input) || !Number.isFinite(cacheRead) || input < 0 || cacheRead < 0 || input + cacheRead <= 0) return "不可用";
  return `${(cacheRead / (input + cacheRead) * 100).toFixed(1)}%`;
}

function formatCacheTtlIndicator(
  expiresAt: number | null | undefined,
  nowMs: number,
): { label: string; title: string; state: "warm" | "expiring" | "expired" } | null {
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt) || expiresAt <= 0) return null;
  const remainingMs = expiresAt - nowMs;
  const expiryTime = new Date(expiresAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  if (remainingMs <= 0) {
    return { label: "缓存已过期", title: `提示词缓存已于 ${expiryTime} 过期`, state: "expired" };
  }
  if (remainingMs <= 60_000) {
    const secs = Math.max(1, Math.ceil(remainingMs / 1_000));
    return { label: `缓存 ${secs}s`, title: `提示词缓存将于 ${expiryTime} 过期（即将触发预热压缩）`, state: "expiring" };
  }
  if (remainingMs < 3_600_000) {
    const mins = Math.ceil(remainingMs / 60_000);
    return { label: `缓存 ${mins}m`, title: `提示词缓存预计于 ${expiryTime} 过期`, state: "warm" };
  }
  const hrs = (remainingMs / 3_600_000).toFixed(remainingMs >= 36_000_000 ? 0 : 1);
  return { label: `缓存 ${hrs}h`, title: `提示词缓存预计于 ${expiryTime} 过期`, state: "warm" };
}

function hasTurnData(usage: NativeTurnUsageValue): boolean {
  return usage.stepCount > 0 || [usage.input, usage.output, usage.cacheRead, usage.cacheWrite, usage.totalTokens]
    .some((value) => Number.isFinite(value) && value > 0) || usage.cost !== null;
}

function hasSubagentData(usage: NativeTurnUsageValue): boolean {
  const subagent = usage.subagent;
  return Boolean(subagent && (
    subagent.callCount > 0 || subagent.input > 0 || subagent.output > 0 || subagent.cacheRead > 0 ||
    subagent.cacheWrite > 0 || subagent.totalTokens > 0 || subagent.cost !== null
  ));
}

function isTokenBreakdownAvailable(values: { input: number; output: number; cacheRead: number; cacheWrite: number }): boolean {
  return [values.input, values.output, values.cacheRead, values.cacheWrite]
    .every((value) => Number.isFinite(value) && value >= 0);
}

function calculateDeepSeekReference(values: { input: number; output: number; cacheRead: number; cacheWrite: number }): number {
  return (
    values.input * DEEPSEEK_OFFPEAK_RATES.input +
    values.output * DEEPSEEK_OFFPEAK_RATES.output +
    values.cacheRead * DEEPSEEK_OFFPEAK_RATES.cacheRead
  ) / 1_000_000;
}

function getDeepSeekTurnReference(usage: NativeTurnUsageValue): number | null {
  if (usage.subagentIncomplete || !isTokenBreakdownAvailable(usage)) return null;
  const total = { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite };
  if (hasSubagentData(usage)) {
    if (!usage.subagent || !isTokenBreakdownAvailable(usage.subagent)) return null;
    total.input += usage.subagent.input;
    total.output += usage.subagent.output;
    total.cacheRead += usage.subagent.cacheRead;
    total.cacheWrite += usage.subagent.cacheWrite;
  }
  return calculateDeepSeekReference(total);
}

function getCombinedRecordedCost(usage: NativeTurnUsageValue): number | null {
  if (usage.subagentIncomplete || usage.cost === null || !Number.isFinite(usage.cost) || usage.cost < 0) return null;
  if (!hasSubagentData(usage)) return usage.cost;
  if (usage.subagent?.cost === null || usage.subagent?.cost === undefined || !Number.isFinite(usage.subagent.cost) || usage.subagent.cost < 0) return null;
  return usage.cost + usage.subagent.cost;
}

function hasUnpricedCacheWrite(usage: NativeTurnUsageValue): boolean {
  return usage.cacheWrite > 0 || (hasSubagentData(usage) && Boolean(usage.subagent && usage.subagent.cacheWrite > 0));
}

function formatMultiplier(cost: number | null, reference: number | null): string {
  if (cost === null || reference === null || reference <= 0) return "不可用";
  const ratio = cost / reference;
  return `${ratio >= 1 ? ratio.toFixed(1) : ratio.toFixed(2)}倍`;
}

function MetricTile({ label, value, exactTitle }: { label: string; value: string; exactTitle?: string }) {
  return (
    <div className="native-turn-usage-metric">
      <dt className="native-turn-usage-label">{label}</dt>
      <dd className="native-turn-usage-value" title={exactTitle}>{value}</dd>
    </div>
  );
}

function TokenRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="native-turn-usage-label">{label}</dt>
      <dd className="native-turn-usage-value">{value}</dd>
    </>
  );
}

function CompactRows({ values, includeTotal, costLabel }: {
  values: Pick<NativeTurnUsageValue, "input" | "output" | "cacheRead" | "cacheWrite"> & { totalTokens?: number; cost: number | null };
  includeTotal: boolean;
  costLabel?: string;
}) {
  return (
    <dl className="native-turn-usage-rows">
      <TokenRow label="输入 Tokens" value={formatTokens(values.input)} />
      <TokenRow label="输出 Tokens" value={formatTokens(values.output)} />
      {values.cacheRead > 0 && <TokenRow label="缓存读取 Tokens" value={formatTokens(values.cacheRead)} />}
      {values.cacheWrite > 0 && <TokenRow label="缓存写入 Tokens" value={formatTokens(values.cacheWrite)} />}
      {includeTotal && values.totalTokens !== undefined && <TokenRow label="总计 Tokens" value={formatTokens(values.totalTokens)} />}
      {costLabel && <TokenRow label={costLabel} value={formatCost(values.cost)} />}
    </dl>
  );
}

export interface NativeTurnUsageHandle {
  toggleFromElement: (element: HTMLElement | null) => void;
  close: () => void;
}

export const NativeTurnUsage = forwardRef<NativeTurnUsageHandle, { usage: NativeTurnUsageValue }>(function NativeTurnUsage(
  { usage: rawUsage },
  ref,
) {
  const enabled = useEnhancementPreference("turn-usage-total");
  const pricingRates = useUsagePricingRates();
  const usage = (() => {
    if ((rawUsage.cost !== null && rawUsage.cost > 0) || !rawUsage.model || rawUsage.totalTokens <= 0) {
      return rawUsage;
    }
    const resolver = createPricingRateResolver(pricingRates);
    const rate = resolver(rawUsage.model);
    if (!rate || !isPositivePricingRate(rate)) return rawUsage;
    const estCost = calculateTokenCostUsd(rawUsage, rate);
    if (estCost === null || estCost <= 0) return rawUsage;
    const lastStep = rawUsage.lastStep && (rawUsage.lastStep.cost === null || rawUsage.lastStep.cost === 0)
      ? { ...rawUsage.lastStep, cost: calculateTokenCostUsd(rawUsage.lastStep, rate) ?? rawUsage.lastStep.cost }
      : rawUsage.lastStep;
    return { ...rawUsage, cost: estCost, costEstimated: true, lastStep };
  })();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const externalAnchorRef = useRef<HTMLElement | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const positionRef = useRef<(() => void) | null>(null);
  const reactId = useId();
  const popoverId = `native-turn-usage-${reactId}`;

  const isSingleStep = Boolean(usage.singleStepOnly);
  const detailLabel = isSingleStep ? "单步用量明细" : "回合用量明细";
  const hasData = hasTurnData(usage);
  const totalTokens = formatTokens(usage.totalTokens);
  const cost = formatCost(usage.cost);
  const triggerText = hasData && Number.isFinite(usage.totalTokens) && usage.totalTokens > 0
    ? [
      `${totalTokens} tokens`,
      ...(usage.cost !== null && usage.cost > 0 ? [cost] : []),
      ...(usage.stepCount > 1 ? [`${formatCount(usage.stepCount)}步`] : []),
    ].join(" · ")
    : "用量明细";

  const exactSummaryTitle = hasData
    ? `总计 ${formatExactTokens(usage.totalTokens, "0")} tokens（输入 ${formatExactTokens(usage.input, "0")} · 输出 ${formatExactTokens(usage.output, "0")}${usage.cacheRead > 0 ? ` · 缓存读取 ${formatExactTokens(usage.cacheRead, "0")}` : ""}）\n${isSingleStep ? "点击查看单步用量卡片" : "点击查看回合用量卡片"}`
    : "点击查看用量明细";

  const hasCache = usage.cacheRead > 0 || usage.cacheWrite > 0;
  const cacheHitRate = formatCacheHitRate(usage.input, usage.cacheRead);
  const cacheTtl = formatCacheTtlIndicator(usage.promptCacheExpiresAt, Date.now());
  const showSubagent = hasSubagentData(usage) || usage.subagentIncomplete;
  const deepSeekTotal = getDeepSeekTurnReference(usage);
  const combinedRecordedCost = getCombinedRecordedCost(usage);
  const deepSeekMultiplier = hasUnpricedCacheWrite(usage)
    ? "不可用"
    : formatMultiplier(combinedRecordedCost, deepSeekTotal);
  const deepSeekLastStep = usage.lastStep && isTokenBreakdownAvailable(usage.lastStep)
    ? calculateDeepSeekReference(usage.lastStep)
    : null;

  const close = useCallback((restoreFocus = false) => {
    const restoreEl = externalAnchorRef.current ?? triggerRef.current;
    externalAnchorRef.current = null;
    setOpen(false);
    if (restoreFocus) restoreEl?.focus({ preventScroll: true });
  }, []);

  useImperativeHandle(ref, () => ({
    toggleFromElement(element: HTMLElement | null) {
      if (!element) return;
      if (open && externalAnchorRef.current === element) {
        close();
        return;
      }
      externalAnchorRef.current = element;
      setOpen(true);
    },
    close: () => close(),
  }), [close, open]);

  useLayoutEffect(() => {
    if (!enabled && !externalAnchorRef.current) setOpen(false);
  }, [enabled]);

  useEffect(() => {
    if (!open || (!enabled && !externalAnchorRef.current)) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (
        triggerRef.current?.contains(target)
        || externalAnchorRef.current?.contains(target)
        || popoverRef.current?.contains(target)
      ) return;
      close();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close(true);
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [close, enabled, open]);

  useLayoutEffect(() => {
    if (!open || (!enabled && !externalAnchorRef.current)) return;

    const popover = popoverRef.current;
    const anchorEl = externalAnchorRef.current ?? triggerRef.current;
    if (!popover || !anchorEl) return;

    const position = () => {
      if (!popover.isConnected || !anchorEl.isConnected) return;
      const anchor = anchorEl.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
      const viewportHeight = window.innerHeight;
      const gutter = 8;
      const gap = 8;
      const aboveSpace = Math.max(0, anchor.top - gutter - gap);
      const belowSpace = Math.max(0, viewportHeight - anchor.bottom - gutter - gap);
      const initialHeight = popover.getBoundingClientRect().height;
      const placeAbove = aboveSpace >= initialHeight || (belowSpace < initialHeight && aboveSpace >= belowSpace);
      const maxHeight = Math.max(120, Math.min(440, placeAbove ? aboveSpace : belowSpace));
      popover.style.maxHeight = `${maxHeight}px`;

      const size = popover.getBoundingClientRect();
      const left = Math.max(gutter, Math.min(
        anchor.left + anchor.width / 2 - size.width / 2,
        viewportWidth - size.width - gutter,
      ));
      const rawTop = placeAbove ? anchor.top - size.height - gap : anchor.bottom + gap;
      const top = Math.max(gutter, Math.min(rawTop, viewportHeight - size.height - gutter));

      if (anchor.bottom < 0 || anchor.top > viewportHeight) {
        popover.style.visibility = "hidden";
        return;
      }
      popover.style.left = `${left}px`;
      popover.style.top = `${top}px`;
      popover.style.visibility = "visible";
      popover.dataset.placement = placeAbove ? "above" : "below";
    };

    positionRef.current = position;
    position();
    const resizeObserver = typeof ResizeObserver === "function"
      ? new ResizeObserver(() => position())
      : null;
    resizeObserver?.observe(popover);
    window.addEventListener("scroll", position, { capture: true, passive: true });
    window.addEventListener("resize", position, { passive: true });
    window.visualViewport?.addEventListener("resize", position, { passive: true });
    window.visualViewport?.addEventListener("scroll", position, { passive: true });
    return () => {
      if (positionRef.current === position) positionRef.current = null;
      resizeObserver?.disconnect();
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("scroll", position);
    };
  }, [enabled, open, usage]);

  const renderPopoverPortal = () => (
    open && typeof document !== "undefined" ? createPortal(
      <div
        ref={popoverRef}
        id={popoverId}
        role="tooltip"
        aria-label={detailLabel}
        data-pi-native-turn-usage-details="true"
        className="native-turn-usage-popover"
        style={{ left: -10000, top: -10000, visibility: "hidden" }}
      >
        <div className="native-turn-usage-header">
          <h2 className="native-turn-usage-title">{detailLabel}</h2>
          {hasData && (
            <div className="native-turn-usage-badges">
              {usage.model && (
                <span className="native-turn-usage-pill" title={usage.model}>
                  {usage.model}
                </span>
              )}
              {usage.stepCount > 0 && (
                <span className="native-turn-usage-pill is-muted">
                  {isSingleStep ? "单步" : `${formatCount(usage.stepCount)}步${usage.toolStepCount > 0 ? ` · ${formatCount(usage.toolStepCount)}工具` : ""}`}
                </span>
              )}
              {cacheTtl && (
                <span
                  className={`native-turn-usage-pill is-cache-${cacheTtl.state}`}
                  data-pi-cache-ttl={cacheTtl.state}
                  title={cacheTtl.title}
                >
                  {cacheTtl.label}
                </span>
              )}
            </div>
          )}
        </div>

        {hasData ? (
          <>
            <div className="native-turn-usage-kpis" data-pi-native-turn-usage-kpis="true">
              <div className="native-turn-usage-kpi">
                <span className="native-turn-usage-kpiLabel">总计 Tokens</span>
                <strong
                  className="native-turn-usage-kpiValue"
                  title={`${formatExactTokens(usage.totalTokens, "0")} tokens`}
                >
                  {totalTokens}
                </strong>
              </div>
              <div className="native-turn-usage-kpi">
                <span className="native-turn-usage-kpiLabel">{usage.costEstimated ? "费用（估算）" : "费用"}</span>
                <strong className="native-turn-usage-kpiValue" title={usage.costEstimated ? "按模型参考单价估算" : undefined}>{cost}</strong>
              </div>
              {hasCache && (
                <div className="native-turn-usage-kpi">
                  <span className="native-turn-usage-kpiLabel">缓存命中</span>
                  <strong className="native-turn-usage-kpiValue is-positive">{cacheHitRate}</strong>
                </div>
              )}
            </div>

            <dl className="native-turn-usage-breakdown" aria-label="Token 构成">
              <MetricTile
                label="输入 Tokens"
                value={formatTokens(usage.input)}
                exactTitle={`${formatExactTokens(usage.input, "0")} tokens`}
              />
              <MetricTile
                label="输出 Tokens"
                value={formatTokens(usage.output)}
                exactTitle={`${formatExactTokens(usage.output, "0")} tokens`}
              />
              {usage.cacheRead > 0 && (
                <MetricTile
                  label="缓存读取 Tokens"
                  value={formatTokens(usage.cacheRead)}
                  exactTitle={`${formatExactTokens(usage.cacheRead, "0")} tokens`}
                />
              )}
              {usage.cacheWrite > 0 && (
                <MetricTile
                  label="缓存写入 Tokens"
                  value={formatTokens(usage.cacheWrite)}
                  exactTitle={`${formatExactTokens(usage.cacheWrite, "0")} tokens`}
                />
              )}
            </dl>

            {showSubagent && (
              <section className="native-turn-usage-cardBlock" aria-labelledby={`${popoverId}-subagent`}>
                <div className="native-turn-usage-blockHead">
                  <h3 id={`${popoverId}-subagent`} className="native-turn-usage-sectionTitle">子任务</h3>
                  {usage.subagent && (
                    <span className="native-turn-usage-pill is-muted">
                      {formatCount(usage.subagent.callCount)}次 · {formatTokens(usage.subagent.totalTokens)} · {formatCost(usage.subagent.cost)}
                    </span>
                  )}
                </div>
                {usage.subagent && usage.subagent.items && usage.subagent.items.length > 0 && (
                  <ol className="native-turn-usage-subagentItems" aria-label="子任务明细">
                    {usage.subagent.items.map((item, index) => (
                      <li className="native-turn-usage-subagentItem" key={`${item.agent || "unknown"}-${index}`}>
                        <div className="native-turn-usage-blockHead">
                          <h4 className="native-turn-usage-itemHeading">{item.agent || "子任务"}</h4>
                          <span className="native-turn-usage-model">{item.model || "不可用"}</span>
                        </div>
                        <CompactRows values={item} includeTotal={false} costLabel="子任务费用" />
                      </li>
                    ))}
                  </ol>
                )}
                {usage.subagentIncomplete && (
                  <p className="native-turn-usage-incomplete" role="status">子任务用量未完整提供</p>
                )}
              </section>
            )}

            <details className="native-turn-usage-more" onToggle={() => positionRef.current?.()}>
              <summary className="native-turn-usage-moreSummary">
                更多明细（{usage.lastStep ? "最终单步 · " : ""}参考折算）
              </summary>
              <div className="native-turn-usage-moreBody">
                {usage.lastStep && (
                  <section className="native-turn-usage-subSection" aria-labelledby={`${popoverId}-last-step`}>
                    <h3 id={`${popoverId}-last-step`} className="native-turn-usage-sectionTitle">最终单步</h3>
                    <CompactRows values={usage.lastStep} includeTotal={false} costLabel="单步费用" />
                    <dl className="native-turn-usage-rows">
                      <TokenRow label="DeepSeek 参考费（不含缓存写入）" value={formatCost(deepSeekLastStep)} />
                    </dl>
                  </section>
                )}
                <section className="native-turn-usage-subSection" aria-labelledby={`${popoverId}-comparison`}>
                  <h3 id={`${popoverId}-comparison`} className="native-turn-usage-comparisonTitle">DeepSeek-V4.1 Flash 低峰参考折算</h3>
                  <dl className="native-turn-usage-rows">
                    <TokenRow label="主+子任务参考费（不含缓存写入）" value={formatCost(deepSeekTotal)} />
                    <TokenRow label="主+子任务实记费用" value={formatCost(combinedRecordedCost)} />
                    <TokenRow label="实记费用 / 参考费" value={deepSeekMultiplier} />
                  </dl>
                  {hasUnpricedCacheWrite(usage) && (
                    <p className="native-turn-usage-comparisonText">实记费用包含缓存写入，参考折算不含缓存写入，倍数不可比。</p>
                  )}
                  {(deepSeekTotal === null || combinedRecordedCost === null) && usage.subagentIncomplete && (
                    <p className="native-turn-usage-comparisonText">子任务用量未完整提供，含子任务的参考费和实记倍数不可用。</p>
                  )}
                  <p className="native-turn-usage-rates">按输入 $0.15/M、输出 $0.60/M、缓存读取 $0.003/M 估算（仅供参考）。</p>
                  {usage.groupingInferred && <p className="native-turn-usage-rates">回合范围按会话记录推定</p>}
                </section>
              </div>
            </details>
          </>
        ) : (
          <div className="native-turn-usage-cardBlock">
            <p className="native-turn-usage-empty">暂无用量数据</p>
            <dl className="native-turn-usage-rows">
              <TokenRow label="费用" value={formatCost(usage.cost)} />
            </dl>
          </div>
        )}
      </div>,
      document.body,
    ) : null
  );

  if (!enabled) {
    return open && externalAnchorRef.current ? renderPopoverPortal() : null;
  }

  return (
    <span className="native-turn-usage-host" data-pi-native-turn-usage-host="true">
      <button
        ref={triggerRef}
        type="button"
        className="native-turn-usage-trigger"
        data-pi-native-turn-usage="true"
        title={exactSummaryTitle}
        aria-label={hasData ? `${triggerText}，查看${detailLabel}` : "查看用量明细"}
        aria-expanded={open}
        aria-haspopup="true"
        aria-controls={open ? popoverId : undefined}
        aria-describedby={open ? popoverId : undefined}
        onClick={(event) => {
          event.stopPropagation();
          if (open && externalAnchorRef.current) {
            externalAnchorRef.current = null;
            return;
          }
          externalAnchorRef.current = null;
          setOpen((value) => !value);
        }}
      >
        {triggerText}
      </button>
      {renderPopoverPortal()}
    </span>
  );
});

export function handleTurnUsageKeyDown(event: ReactKeyboardEvent<HTMLElement>, onClose: () => void) {
  if (event.key === "Escape") {
    event.preventDefault();
    onClose();
  }
}
