"use client";
import type {SessionUsageSnapshot} from '@/lib/session-usage';
import {formatUsageTokens} from '@/lib/session-usage';
import {formatPostCompactionEstimateNote} from '@/lib/post-compaction-context';
const RING_RADIUS=7.5;
const RING_CIRCUMFERENCE=2*Math.PI*RING_RADIUS;
/** One native statistics entry for both engines, in the existing top bar. */
export function SessionUsageSummary({usage,contextUsageUnavailableReason,cost=0,mobile=false,covered=false,active=false,disabled=false,pushRight=true,locale='zh-CN',onClick}:{
 usage:SessionUsageSnapshot;contextUsageUnavailableReason?:string;cost?:number;mobile?:boolean;covered?:boolean;active?:boolean;disabled?:boolean;pushRight?:boolean;locale?:string;onClick?:(event:any)=>void;
}){
 const ctx=usage.contextUsage,tokens=usage.tokens;
 const isEn=locale==='en';
 const isEstimatedPostCompaction=Boolean(ctx?.postCompaction&&ctx?.isEstimate&&ctx?.tokens!=null);
 const used=ctx?.tokens!=null?`${isEstimatedPostCompaction?'~':''}${formatUsageTokens(ctx.tokens)}`:ctx?.postCompaction?(isEn?'Compacted':'已压缩'):'—';
 const window=ctx?.contextWindow?formatUsageTokens(ctx.contextWindow):'—';
 const percent=ctx?.percent;
 const clampedPercent=percent!=null&&Number.isFinite(percent)?Math.max(0,Math.min(100,percent)):null;
 const visualPercent=clampedPercent!=null&&clampedPercent>0&&clampedPercent<2.5?2.5:clampedPercent;
 const dashOffset=visualPercent!=null?RING_CIRCUMFERENCE*(1-visualPercent/100):RING_CIRCUMFERENCE;
 const ringColor=clampedPercent==null?undefined:clampedPercent>90?'#ef4444':clampedPercent>70?'#eab308':'var(--text)';
 const contextLabel=contextUsageUnavailableReason&&!ctx?.contextWindow?(isEn?'Unavailable':'不可获取'):`${used} / ${window}`;
 const estimateNote=isEstimatedPostCompaction?formatPostCompactionEstimateNote(ctx?.compactedFromTokens):undefined;
 const tokenLabel=tokens?formatUsageTokens(tokens.total):'—';
 const costLabel=cost>0?(cost>=.01?`$${cost.toFixed(2)}`:'<$0.01'):'';
 const ariaLabel=isEn
  ? `Session info: Context ${contextLabel}${clampedPercent!=null?` (${clampedPercent.toFixed(1)}%${isEstimatedPostCompaction?', est.':''})`:''}, Token ${tokenLabel}${costLabel?`, Cost ${costLabel}`:''}`
  : `会话信息：上下文 ${contextLabel}${clampedPercent!=null?` (${clampedPercent.toFixed(1)}%${isEstimatedPostCompaction?'，估算':''})`:''}，Token ${tokenLabel}${costLabel?`，费用 ${costLabel}`:''}`;
 const tooltip=isEn
  ? [isEstimatedPostCompaction
      ? `Context usage: ~${formatUsageTokens(ctx!.tokens!)} / ${ctx?.contextWindow?formatUsageTokens(ctx.contextWindow):'pending'} tokens (estimated post-compaction)`
      : contextUsageUnavailableReason
        ? `Context usage: ${contextUsageUnavailableReason}${ctx?.contextWindow?` (limit ${formatUsageTokens(ctx.contextWindow)} tokens)`:''}`
        : `Context usage: ${ctx?.tokens!=null?formatUsageTokens(ctx.tokens):'pending'} / ${ctx?.contextWindow?formatUsageTokens(ctx.contextWindow):'pending'} tokens (last turn)`,
     ...(clampedPercent!=null?[`Context ratio: ${clampedPercent.toFixed(1)}%${isEstimatedPostCompaction?' (est.)':''}`]:[]),
     tokens?`Total tokens: ${formatUsageTokens(tokens.total)}; uncached input: ${formatUsageTokens(tokens.input)}; output: ${formatUsageTokens(tokens.output)}; cache read: ${formatUsageTokens(tokens.cacheRead)}; cache write: ${formatUsageTokens(tokens.cacheWrite)}`:'Total tokens: pending',
     ...(cost>0?[`Cost: $${cost.toFixed(4)}`]:[])].join('\n')
  : [isEstimatedPostCompaction
      ? `上下文占用：~${formatUsageTokens(ctx!.tokens!)} / ${ctx?.contextWindow?formatUsageTokens(ctx.contextWindow):'上限待同步'} Token（${estimateNote}）`
      : contextUsageUnavailableReason
        ? `上下文占用：${contextUsageUnavailableReason}${ctx?.contextWindow?`（上下文上限 ${formatUsageTokens(ctx.contextWindow)} Token）`:''}`
        : `上下文占用：${ctx?.tokens!=null?formatUsageTokens(ctx.tokens):'待同步'} / ${ctx?.contextWindow?formatUsageTokens(ctx.contextWindow):'上限待同步'} Token（上次调用）`,
     ...(clampedPercent!=null?[`上下文比例：${clampedPercent.toFixed(1)}%${isEstimatedPostCompaction?'（估算）':''}`]:[]),
     tokens?`累计 Token：${formatUsageTokens(tokens.total)}；非缓存输入：${formatUsageTokens(tokens.input)}；输出：${formatUsageTokens(tokens.output)}；缓存读取：${formatUsageTokens(tokens.cacheRead)}；缓存写入：${formatUsageTokens(tokens.cacheWrite)}`:'累计 Token：待同步',
     ...(cost>0?[`费用：$${cost.toFixed(4)}`]:[])].join('\n');
 const summaryClassName=`session-usage-summary${mobile?' mobile-session-stats':' ow-topbar-btn'}${active?' is-active':''}`;
 return <button type="button" aria-label={ariaLabel} aria-pressed={active} aria-hidden={covered||undefined} disabled={disabled||covered} tabIndex={covered?-1:undefined} onClick={onClick} title={tooltip}
 className={summaryClassName} data-session-usage-summary="true" data-topbar-panel-trigger="session" data-mobile-toolbar-stats={mobile?'true':undefined}
 style={{marginLeft:mobile||!pushRight?0:'auto',visibility:covered?'hidden':'visible',pointerEvents:covered?'none':undefined}}>
  <span data-context-usage="true" data-context-ring="true" data-context-percent={clampedPercent!=null?clampedPercent.toFixed(1):undefined} className="session-usage-ring" style={{color:ringColor}}>
   <svg className="session-usage-ring-svg" width="17" height="17" viewBox="0 0 20 20" aria-hidden="true">
    <circle className="session-usage-ring-track" cx="10" cy="10" r={RING_RADIUS} fill="none" stroke="var(--text-muted, currentColor)" strokeWidth="2.2" strokeOpacity={clampedPercent==null?0.35:0.24} strokeDasharray={clampedPercent==null&&ctx?.postCompaction?'2.5 2.5':undefined} />
    {clampedPercent!=null&&<circle className="session-usage-ring-arc" cx="10" cy="10" r={RING_RADIUS} fill="none" stroke={ringColor} strokeWidth="2.2" strokeLinecap="round" strokeDasharray={RING_CIRCUMFERENCE.toFixed(2)} strokeDashoffset={dashOffset.toFixed(2)} transform="rotate(-90 10 10)" />}
   </svg>
   <span className="session-usage-sr-only">{isEn?`Context ${contextLabel}`:`上下文 ${contextLabel}`}</span>
  </span>
  <span data-token-usage="true" className="session-usage-token">Token {tokenLabel}</span>
  {cost>0&&<span data-cost-usage="true" className="session-usage-cost">{costLabel}</span>}
 </button>;
}
