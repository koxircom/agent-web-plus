"use client";

import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useEnhancementPreference } from "@/hooks/useEnhancementPreference";

import type { NativeTurnUsageValue } from "@/lib/native-turn-usage";
export type { NativeTurnUsageValue } from "@/lib/native-turn-usage";

const DEEPSEEK_OFFPEAK_RATES = { input: 0.15, output: 0.6, cacheRead: 0.003 };

function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "不可用";
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(value);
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

function TokenRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="native-turn-usage-label">{label}</dt>
      <dd className="native-turn-usage-value">{value}</dd>
    </>
  );
}

function UsageRows({ values, includeTotal, costLabel }: {
  values: Pick<NativeTurnUsageValue, "input" | "output" | "cacheRead" | "cacheWrite"> & { totalTokens?: number; cost: number | null };
  includeTotal: boolean;
  costLabel: string;
}) {
  return (
    <dl className="native-turn-usage-rows">
      <TokenRow label="输入 Tokens" value={formatTokens(values.input)} />
      <TokenRow label="输出 Tokens" value={formatTokens(values.output)} />
      <TokenRow label="缓存读取 Tokens" value={formatTokens(values.cacheRead)} />
      <TokenRow label="缓存写入 Tokens" value={formatTokens(values.cacheWrite)} />
      {includeTotal && values.totalTokens !== undefined && <TokenRow label="总计 Tokens" value={formatTokens(values.totalTokens)} />}
      <TokenRow label={costLabel} value={formatCost(values.cost)} />
    </dl>
  );
}

export interface NativeTurnUsageHandle {
  toggleFromElement: (element: HTMLElement | null) => void;
  close: () => void;
}

export const NativeTurnUsage = forwardRef<NativeTurnUsageHandle, { usage: NativeTurnUsageValue }>(function NativeTurnUsage(
  { usage },
  ref,
) {
  const enabled = useEnhancementPreference("turn-usage-total");
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const externalAnchorRef = useRef<HTMLElement | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const reactId = useId();
  const popoverId = `native-turn-usage-${reactId}`;
  const totalTokens = formatTokens(usage.totalTokens);
  const cost = formatCost(usage.cost);
  const triggerText = usage.stepCount > 1
    ? `主会话 ${totalTokens} tokens${usage.cost !== null && usage.cost > 0 ? ` · ${cost}` : ""} · ${formatCount(usage.stepCount)}步`
    : "用量明细";
  const hasData = hasTurnData(usage);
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
    const trigger = externalAnchorRef.current?.isConnected ? externalAnchorRef.current : triggerRef.current;
    if (!popover || !trigger) return;

    const position = () => {
      if (!popover.isConnected || !trigger.isConnected) return;
      const anchor = trigger.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
      const viewportHeight = window.visualViewport?.height || window.innerHeight;
      const gutter = 8;
      const gap = 8;
      const aboveSpace = Math.max(0, anchor.top - gutter - gap);
      const belowSpace = Math.max(0, viewportHeight - anchor.bottom - gutter - gap);
      const naturalHeight = popover.getBoundingClientRect().height;
      const placeAbove = aboveSpace >= naturalHeight || (belowSpace < naturalHeight && aboveSpace >= belowSpace);
      const availableHeight = Math.max(80, Math.min(420, placeAbove ? aboveSpace : belowSpace));
      popover.style.maxHeight = `${availableHeight}px`;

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

    position();
    window.addEventListener("scroll", position, { capture: true, passive: true });
    window.addEventListener("resize", position, { passive: true });
    window.visualViewport?.addEventListener("resize", position, { passive: true });
    window.visualViewport?.addEventListener("scroll", position, { passive: true });
    return () => {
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
          aria-label="回合用量明细"
          data-pi-native-turn-usage-details="true"
          className="native-turn-usage-popover"
          style={{ left: -10000, top: -10000, visibility: "hidden" }}
        >
          <h2 className="native-turn-usage-title">回合用量明细</h2>
          {hasData ? (
            <>
              <section className="native-turn-usage-section" aria-labelledby={`${popoverId}-turn`}>
                <h3 id={`${popoverId}-turn`} className="native-turn-usage-sectionTitle">主会话回合总计</h3>
                {usage.model && <p className="native-turn-usage-model">模型：{usage.model}</p>}
                <UsageRows values={usage} includeTotal costLabel="主会话费用" />
                <dl className="native-turn-usage-rows"><TokenRow label="缓存命中率" value={formatCacheHitRate(usage.input, usage.cacheRead)} /></dl>
                <p className="native-turn-usage-meta">回合步数 {formatCount(usage.stepCount)} · 工具步数 {formatCount(usage.toolStepCount)}</p>
                {usage.groupingInferred && <p className="native-turn-usage-meta">回合范围按会话记录推定</p>}
              </section>
              {usage.lastStep && (
                <section className="native-turn-usage-section" aria-labelledby={`${popoverId}-last-step`}>
                  <h3 id={`${popoverId}-last-step`} className="native-turn-usage-sectionTitle">最终单步</h3>
                  <UsageRows values={usage.lastStep} includeTotal={false} costLabel="单步费用" />
                  <dl className="native-turn-usage-rows">
                    <TokenRow label="DeepSeek 参考费（不含缓存写入）" value={formatCost(deepSeekLastStep)} />
                  </dl>
                </section>
              )}
              {hasSubagentData(usage) && usage.subagent && (
                <section className="native-turn-usage-section" aria-labelledby={`${popoverId}-subagent`}>
                  <h3 id={`${popoverId}-subagent`} className="native-turn-usage-sectionTitle">子任务</h3>
                  <UsageRows values={usage.subagent} includeTotal costLabel="子任务费用" />
                  <p className="native-turn-usage-meta">子任务调用 {formatCount(usage.subagent.callCount)}次</p>
                  {usage.subagent.items && usage.subagent.items.length > 0 && (
                    <ol className="native-turn-usage-subagentItems" aria-label="子任务明细">
                      {usage.subagent.items.map((item, index) => (
                        <li className="native-turn-usage-subagentItem" key={`${item.agent || "unknown"}-${index}`}>
                          <h4 className="native-turn-usage-itemHeading">{item.agent || "子任务身份不可用"}</h4>
                          <p className="native-turn-usage-model">模型：{item.model || "不可用"}</p>
                          <UsageRows values={item} includeTotal={false} costLabel="子任务费用" />
                        </li>
                      ))}
                    </ol>
                  )}
                  <p className="native-turn-usage-comparisonText">节省估算：不可用（缺少对应模型价格）</p>
                </section>
              )}
              <section className="native-turn-usage-comparison" aria-labelledby={`${popoverId}-comparison`}>
                <h3 id={`${popoverId}-comparison`} className="native-turn-usage-comparisonTitle">DeepSeek-V4.1 Flash 低峰参考折算</h3>
                <dl className="native-turn-usage-rows">
                  <TokenRow label="主+子任务参考费（不含缓存写入）" value={formatCost(deepSeekTotal)} />
                  <TokenRow label="主+子任务实记费用" value={formatCost(combinedRecordedCost)} />
                  <TokenRow label="实记费用 / 参考费" value={deepSeekMultiplier} />
                </dl>
                <p className="native-turn-usage-rates">旧版固定费率：输入 $0.15/M、输出 $0.60/M、缓存读取 $0.003/M；旧版未提供缓存写入费率，此参考值不含缓存写入，也不是实际账单。</p>
                {(deepSeekTotal === null || combinedRecordedCost === null) && (
                  <p className="native-turn-usage-comparisonText">
                    {usage.subagentIncomplete
                      ? "子任务用量未完整提供，含子任务的参考费和实记倍数不可用。"
                      : "Token 分类或费用记录不完整，含子任务的对比不可用。"}
                  </p>
                )}
                {hasUnpricedCacheWrite(usage) && (
                  <p className="native-turn-usage-comparisonText">实记费用包含缓存写入，参考折算不含缓存写入，倍数不可比。</p>
                )}
              </section>
            </>
          ) : (
            <>
              <p className="native-turn-usage-empty">暂无用量数据</p>
              <dl className="native-turn-usage-rows">
                <TokenRow label="费用" value={formatCost(usage.cost)} />
              </dl>
            </>
          )}
          {usage.subagentIncomplete && <p className="native-turn-usage-incomplete" role="status">子任务用量未完整提供</p>}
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
        aria-label={usage.stepCount > 1 ? `${triggerText}，查看用量明细` : "查看用量明细"}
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
