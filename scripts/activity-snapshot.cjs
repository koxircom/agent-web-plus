'use strict';
// Read-only observations, not a global deployment gate. Never infer activity
// from runtime residency, old timestamps, or unconfirmed delivery receipts.
function classifySession(snapshot, now=Date.now(), maxAgeMs=5000) {
 const {observedAt,status,data}=snapshot||{};
 if(!Number.isFinite(observedAt)||observedAt>now||now-observedAt>maxAgeMs) return {activity:'unknown',reason:'stale-or-invalid-observation'};
 if(status!==200||!data||typeof data.running!=='boolean') return {activity:'unknown',reason:'unavailable-state'};
 const state=data.state;
 if(data.runtimeAlive===false&&data.running) return {activity:'unknown',reason:'contradictory-state'};
 if(state) {
  const fields=['isStreaming','isPromptRunning','isCompacting','isBashRunning'];
  if(fields.some(k=>typeof state[k]!=='boolean')) return {activity:'unknown',reason:'incomplete-state'};
  const active=fields.some(k=>state[k]);
  if(active!==data.running) return {activity:'unknown',reason:'contradictory-state'};
 }
 return {activity:data.running?'running':'idle',runtime:data.runtimeAlive===true?'resident':data.runtimeAlive===false?'absent':'unspecified',observedAt};
}
async function observeSession({baseUrl,sessionId,headers,fetchImpl=fetch,now=Date.now}) {
 const url=new URL('/api/agent/'+encodeURIComponent(sessionId),baseUrl);
 try {
  const response=await fetchImpl(url,{headers,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
  const data=response.status===200?await response.json():null;
  // Whitelist metadata only. Never return prompt text, credentials or file paths.
  const safe=data?{running:data.running,runtimeAlive:data.runtimeAlive,...(data.state?{state:Object.fromEntries(['isStreaming','isPromptRunning','isCompacting','isBashRunning'].map(k=>[k,data.state[k]]))}:{})}:null;
  const snapshot={observedAt:now(),status:response.status,data:safe};
  return {scope:'one-session-only',...snapshot,classification:classifySession(snapshot,now())};
 } catch {return {scope:'one-session-only',observedAt:now(),status:0,classification:{activity:'unknown',reason:'read-failed'}};}
}
module.exports={classifySession,observeSession};
