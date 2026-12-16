"use client";
import type {SessionUsageSnapshot} from '@/lib/session-usage';
import {formatUsageTokens} from '@/lib/session-usage';
/** One native statistics entry for both engines, in the existing top bar. */
export function SessionUsageSummary({usage,contextUsageUnavailableReason,cost=0,mobile=false,covered=false,active=false,disabled=false,pushRight=true,locale='zh-CN',onClick}:{
 usage:SessionUsageSnapshot;contextUsageUnavailableReason?:string;cost?:number;mobile?:boolean;covered?:boolean;active?:boolean;disabled?:boolean;pushRight?:boolean;locale?:string;onClick?:(event:any)=>void;
}){
 const ctx=usage.contextUsage,tokens=usage.tokens;
 const used=ctx?.tokens!=null?formatUsageTokens(ctx.tokens):ctx?.postCompaction?'已压缩':'—';
 const window=ctx?.contextWindow?formatUsageTokens(ctx.contextWindow):'—';
 const percent=ctx?.percent;
 const contextLabel=contextUsageUnavailableReason&&!ctx?.contextWindow?'不可获取':`${used} / ${window}`;
 const tooltip=[contextUsageUnavailableReason
   ? `上下文占用：${contextUsageUnavailableReason}${ctx?.contextWindow?`（上下文上限 ${formatUsageTokens(ctx.contextWindow)} Token）`:''}`
   : `上下文占用：${ctx?.tokens!=null?formatUsageTokens(ctx.tokens):'待同步'} / ${ctx?.contextWindow?formatUsageTokens(ctx.contextWindow):'上限待同步'} Token（上次调用）`,
  ...(percent!=null?[`上下文比例：${percent.toFixed(1)}%`]:[]),
  tokens?`累计 Token：${formatUsageTokens(tokens.total)}；非缓存输入：${formatUsageTokens(tokens.input)}；输出：${formatUsageTokens(tokens.output)}；缓存读取：${formatUsageTokens(tokens.cacheRead)}；缓存写入：${formatUsageTokens(tokens.cacheWrite)}`:'累计 Token：待同步',
  ...(cost>0?[`费用：$${cost.toFixed(4)}`]:[])].join('\n');
 return <button type="button" aria-label="会话信息" aria-pressed={active} aria-hidden={covered||undefined} disabled={disabled||covered} tabIndex={covered?-1:undefined} onClick={onClick} title={tooltip}
 className={`session-usage-summary${mobile?' mobile-session-stats':` ow-topbar-btn${active?' is-active':''}`}`} data-session-usage-summary="true" data-topbar-panel-trigger="session" data-mobile-toolbar-stats={mobile?'true':undefined}
 style={{marginLeft:mobile||!pushRight?0:'auto',flex:mobile?1:'0 1 auto',maxWidth:'100%',minWidth:0,display:'flex',alignItems:'center',justifyContent:mobile?'flex-end':'flex-start',gap:mobile?7:8,padding:mobile?'0 8px':'0 8px',height:mobile?'100%':28,borderRadius:mobile?0:8,overflow:'hidden',visibility:covered?'hidden':'visible',pointerEvents:covered?'none':undefined,background:active?'var(--ow-selected, var(--bg-selected))':'none',border:0,fontSize:11,color:active?'var(--text)':'var(--text-muted)',whiteSpace:'nowrap',cursor:disabled?'default':'pointer',fontVariantNumeric:'tabular-nums'}}>
  <span data-context-usage="true" style={{flex:'0 1 auto',minWidth:0,overflow:'hidden',textOverflow:'ellipsis',color:percent!=null&&percent>90?'#ef4444':percent!=null&&percent>70?'rgba(234,179,8,.95)':undefined}}>上下文 {contextLabel}</span>
  <span data-token-usage="true" style={{flexShrink:0}}>Token {tokens?formatUsageTokens(tokens.total):'—'}</span>
  {cost>0&&<span data-cost-usage="true" style={{flexShrink:0}}>{cost>=.01?`$${cost.toFixed(2)}`:'<$0.01'}</span>}
 </button>;
}
