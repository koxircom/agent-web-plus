import test from 'node:test';import assert from 'node:assert/strict';import {createJiti} from 'jiti';
const p=await createJiti(import.meta.url).import('./learning-maintenance-policy.ts');
const snapshot=[{id:'sources/obs-old.md',sha256:'a'.repeat(64),title:'旧网络规则',content:'旧条件下允许端口 80。'}],lessons=[{title:'网络规则已更新',content:'当前环境只允许端口 443。',kind:'experience'}],transcript='user: 纠正：当前网关只允许端口 443，旧规则不再适用。\ntoolResult: 配置核验显示端口 443';
const proposal={pageId:'sources/obs-old.md',pageSha256:'a'.repeat(64),lessonIndex:0,relation:'conflict',evidence:'当前网关只允许端口 443，旧规则不再适用。',reason:'同一网关当前规则不同'};
test('only bound, evidenced conflict proposals become non-destructive review candidates',()=>{
 const out=p.validateMaintenanceProposals({snapshot,lessons,transcript,proposals:[proposal]});assert.equal(out.length,1);assert.equal(out[0].action,'needs_review');assert.equal(out[0].pageId,proposal.pageId);assert.equal(out[0].pageSha256,proposal.pageSha256);
 for(const bad of [{...proposal,pageId:'../../outside.md'},{...proposal,pageSha256:'b'.repeat(64)},{...proposal,lessonIndex:4},{...proposal,evidence:'虚构的证据不在记录中'},{...proposal,relation:'delete'},{...proposal,extra:'unexpected'}])assert.equal(p.validateMaintenanceProposals({snapshot,lessons,transcript,proposals:[bad]}).length,0);
 assert.equal(p.validateMaintenanceProposals({snapshot,lessons,transcript,proposals:[proposal,proposal]}).length,0,'ambiguous duplicate actions are rejected');
});
test('short, empty, excessive or non-text evidence cannot authorize cleanup',()=>{
 for(const evidence of ['', '端口', 'x'.repeat(401)])assert.equal(p.validateMaintenanceProposals({snapshot,lessons,transcript,proposals:[{...proposal,evidence}]}).length,0);
 assert.equal(p.validateMaintenanceProposals({snapshot,lessons,transcript,proposals:'invalid'}).length,0);
 assert.equal(p.validateMaintenanceProposals({snapshot,lessons,transcript,proposals:Array(6).fill(proposal)}).length,0);
});
