import test from 'node:test';import assert from 'node:assert/strict';import {createJiti} from 'jiti';import React from 'react';import {renderToStaticMarkup} from 'react-dom/server';
const jiti=createJiti(import.meta.url,{jsx:{runtime:'automatic'},tsconfigPaths:true});const {SessionUsageSummary}=await jiti.import('./SessionUsageSummary.tsx');
const usage={contextUsage:{tokens:125000,contextWindow:500000,percent:25},tokens:{input:100000,cacheRead:800000,cacheWrite:0,output:100000,total:1000000}};
const render=props=>renderToStaticMarkup(React.createElement(SessionUsageSummary,{usage,...props}));
test('shared summary exposes both occupancy/window and authoritative token consumption at either width',()=>{for(const mobile of[true,false]){const html=render({mobile});assert.match(html,/上下文 125K \/ 500K/);assert.match(html,/Token 1M/);assert.match(html,/非缓存输入/);assert.match(html,/800K/);assert.match(html,/会话信息/);assert.doesNotMatch(html,/cache read:|context:|in:|out:/)}});
test('unknown statistics are never shown as zero or an invented context window',()=>{const html=render({usage:{tokens:null,contextUsage:null}});assert.match(html,/上下文 — \/ —/);assert.match(html,/Token —/);assert.match(html,/待同步/);assert.doesNotMatch(html,/500k|Token 0/)});
test('zero remains a real measurement while mobile overlays keep the shared control inaccessible',()=>{const html=render({mobile:true,covered:true,usage:{tokens:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0},contextUsage:{tokens:0,contextWindow:500000,percent:0}}});assert.match(html,/Token 0/);assert.match(html,/上下文 0 \/ 500K/);assert.match(html,/aria-hidden="true"/);assert.match(html,/disabled/);assert.match(html,/tabindex="-1"/)});


test('statistics availability and message scope participate in top-bar invalidation even when counters stay zero',async()=>{
 const {readFileSync}=await import('node:fs');const s=readFileSync(new URL('./chat-window/useChatWindowSwarmAndStats.ts',import.meta.url),'utf8');const key=s.slice(s.indexOf('const statsKey ='),s.indexOf('const sessionStatsRef ='));assert.match(key,/sessionStats.tokenUsageAvailable/);assert.match(key,/sessionStats.messageCountsScope/);
});

test('shared details adapt columns to actual panel width instead of a desktop minimum wider than the content',async()=>{
 const {readFileSync}=await import('node:fs');const s=readFileSync(new URL('./app-shell/AppShellTopBar.tsx',import.meta.url),'utf8');
 assert.match(s,/session-info-popover/);
 assert.doesNotMatch(s,/minmax\(360px, 1\.7fr\)/);
});

test('explains unavailable historical context without confusing cumulative tokens and keeps a known window',()=>{
 const reason='历史会话没有保存当时的上下文占用；累计 Token 是全会话总量，不能还原当时占用。';
 const html=render({usage:{tokens:usage.tokens,contextUsage:null},contextUsageUnavailableReason:reason});
 assert.match(html,/上下文 不可获取/);assert.match(html,/历史会话没有保存/);assert.match(html,/Token 1M/);
 assert.doesNotMatch(html,/stroke-dasharray="2\.5 2\.5"/);
 const partial=render({usage:{tokens:usage.tokens,contextUsage:{tokens:null,contextWindow:500000,percent:null}},contextUsageUnavailableReason:reason});
 assert.match(partial,/500K/);assert.match(partial,/历史会话没有保存/);
});

test('computeSessionStats consumes persisted usage context instead of showing the unavailable placeholder',async()=>{
 const {computeSessionStats}=await jiti.import('../hooks/use-agent-session/session-stats-and-cache.ts');
 const data={sessionId:'s-usage',context:{messages:[],entryIds:[],oldestEntryId:null,hasMore:false,thinkingLevel:'off',model:null},leafId:null,stats:{userMessages:1,assistantMessages:1,toolCalls:0,toolResults:0,totalMessages:2,tokens:{input:100,output:20,cacheRead:300,cacheWrite:0,total:420},cost:0.01},usage:{contextUsage:{tokens:420,contextWindow:1000,percent:42},tokens:{input:100,output:20,cacheRead:300,cacheWrite:0,total:420}}};
 const stats=computeSessionStats({sessionId:'s-usage',executionEngine:'pi',data,messages:[],sessionStatsOverride:null,contextUsage:null,contextUsageUnavailable:null});
 assert.equal(stats?.contextUsage?.tokens,420);
 assert.equal(stats?.contextUsage?.contextWindow,1000);
 assert.equal(stats?.contextUsageUnavailableReason,undefined);
 const html=render({usage:{contextUsage:stats?.contextUsage,tokens:stats?.tokens},contextUsageUnavailableReason:stats?.contextUsageUnavailableReason});
 assert.match(html,/上下文 420 \/ 1K/);
 assert.match(html,/data-context-percent="42.0"/);
});

test('renders dollar cost badge beside token count when cost is positive',()=>{
 const html=render({cost:12.345});
 assert.match(html,/data-cost-usage="true"/);
 assert.match(html,/\$12\.35/);
 const small=render({cost:0.004});
 assert.match(small,/(?:&lt;|<)\$0\.01/);
});

test('computeSessionStats provides contextUsageUnavailableReason once session tokens are loaded without live contextUsage',async()=>{
 const {computeSessionStats}=await jiti.import('../hooks/use-agent-session/session-stats-and-cache.ts');
 const piLoaded=computeSessionStats({sessionId:'s1',executionEngine:'pi',data:{sessionId:'s1',context:{messages:[],entryIds:[],oldestEntryId:null,hasMore:false,thinkingLevel:'off',model:null},leafId:null,stats:{userMessages:1,assistantMessages:1,toolCalls:0,toolResults:0,totalMessages:2,tokens:{input:100,output:50,cacheRead:0,cacheWrite:0,total:150},cost:0.01}},messages:[],sessionStatsOverride:null,contextUsage:null,contextUsageUnavailable:null});
 assert.ok(piLoaded?.contextUsageUnavailableReason);
 const acpLoaded=computeSessionStats({sessionId:'acp:1',executionEngine:'acp',data:{sessionId:'acp:1',context:{messages:[],entryIds:[],oldestEntryId:null,hasMore:false,thinkingLevel:'off',model:null},leafId:null,usage:{tokens:{input:10,output:20,cacheRead:0,cacheWrite:0,total:30},contextUsage:null}},messages:[],sessionStatsOverride:null,contextUsage:null,contextUsageUnavailable:null});
 assert.ok(acpLoaded?.contextUsageUnavailableReason);
 const acpPending=computeSessionStats({sessionId:'acp:1',executionEngine:'acp',data:{sessionId:'acp:1',context:{messages:[],entryIds:[],oldestEntryId:null,hasMore:false,thinkingLevel:'off',model:null},leafId:null,usage:{tokens:null,contextUsage:null}},messages:[],sessionStatsOverride:null,contextUsage:null,contextUsageUnavailable:null});
 assert.equal(acpPending?.contextUsageUnavailableReason,undefined);
});

test('keeps desktop usage summary intrinsic and lets only token text ellipsize before cost',async()=>{
 const {readFileSync}=await import('node:fs');
 const css=readFileSync(new URL('./SessionUsageSummary.css',import.meta.url),'utf8');
 assert.match(css,/\.session-usage-summary\s*\{[^}]*flex:\s*0 0 auto;/);
 assert.match(css,/\.session-usage-token\s*\{[^}]*text-overflow:\s*ellipsis;/);
 assert.match(css,/\.session-usage-cost\s*\{[^}]*flex:\s*0 0 auto;/);
 assert.doesNotMatch(css,/!important/);
 const html=render({cost:12.345});
 assert.match(html,/class="session-usage-summary ow-topbar-btn"/);
 assert.match(html,/data-token-usage="true" class="session-usage-token"/);
 assert.match(html,/data-cost-usage="true" class="session-usage-cost"/);
 assert.doesNotMatch(html,/class="session-usage-summary[^"]*"[^>]*style="[^"]*overflow/);
});

test('renders circular SVG context ring with color thresholds and responsive token/cost classes',()=>{
  const low=render({cost:1.24});
  assert.match(low,/data-context-ring="true"/);
  assert.match(low,/class="session-usage-ring-svg"/);
  assert.match(low,/stroke="var\(--text\)"/);
  assert.match(low,/class="session-usage-token"/);
  assert.match(low,/class="session-usage-cost"/);
  const warn=render({usage:{...usage,contextUsage:{tokens:400000,contextWindow:500000,percent:80}}});
  assert.match(warn,/stroke="#eab308"/);
  const crit=render({usage:{...usage,contextUsage:{tokens:480000,contextWindow:500000,percent:96}}});
  assert.match(crit,/stroke="#ef4444"/);
});
