"use client";
import {useEffect,useRef,useState} from "react";
import {restoreProfile,acceptsRestoreCapability,acceptsRestoreResult,restoreNotice} from "@/lib/codex-restore-protocol";
export function CodexRestoreAction({id,refreshKey}:{id:string;refreshKey?:boolean}){
 const [verified,setVerified]=useState(false),[allowed,setAllowed]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");const current=useRef(id),flight=useRef(false),attempted=useRef(false);current.current=id;
 const base="/api/sessions/"+encodeURIComponent(id);
 useEffect(()=>{
  const ctl=new AbortController();setAllowed(false);setVerified(false);setNotice("");attempted.current=false;
  if(!restoreProfile(id))return;
  const refresh=()=>{void fetch(base+"/restore-capability",{cache:"no-store",signal:ctl.signal}).then(r=>r.ok?r.json():null).then(v=>{if(!ctl.signal.aborted&&current.current===id&&acceptsRestoreCapability(id,v)){setVerified(true);attempted.current=attempted.current||v.restoreAlreadyAttempted;setAllowed(v.allowed&&!attempted.current);}}).catch(()=>{});};
  const onReconciled=(event:Event)=>{if((event as CustomEvent<{sessionId?:string}>).detail?.sessionId===id)refresh();};
  window.addEventListener("pi-synthetic-reconciled",onReconciled);refresh();
  return()=>{ctl.abort();window.removeEventListener("pi-synthetic-reconciled",onReconciled);};
 },[id,refreshKey,base]);
 if(!restoreProfile(id)||!verified)return null;
 async function run(write:boolean){if(flight.current||(write&&(!allowed||attempted.current)))return;flight.current=true;setBusy(true);setNotice("");try{const cr=await fetch(base+"/restore-capability",{cache:"no-store",signal:AbortSignal.timeout(8000)});const cap=cr.ok?await cr.json():null;if(!acceptsRestoreCapability(id,cap)||current.current!==id)throw new Error("能力未核实，未发送恢复请求。");if(write&&!cap.allowed)throw new Error("请只查询状态，不重新恢复。");if(write){attempted.current=true;setAllowed(false);}const r=await fetch(base+(write?"/restore":"/restore-status"),{method:write?"POST":"GET",...(write?{headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"restore"})}:{}),cache:"no-store",signal:AbortSignal.timeout(30000)});const v=r.ok?await r.json():null;if(!acceptsRestoreResult(id,cap,v))throw new Error("结果未确认；仅可查询状态，不自动重试。");if(current.current===id){if(v.restore||v.restoreAlreadyAttempted){attempted.current=true;setAllowed(false);}setNotice(restoreNotice(v));}}catch(e){if(current.current===id)setNotice(e instanceof Error?e.message:"结果未确认，不自动重试。");}finally{flight.current=false;if(current.current===id)setBusy(false);}}
 return <div className="pi-native-session-menu-note"><button type="button" data-action="restore-synthetic" disabled={!allowed||busy||attempted.current} onClick={()=>void run(true)}>保留/恢复合成原文</button><button type="button" data-action="restore-status" disabled={busy} onClick={()=>void run(false)}>查询恢复记录</button><div role="note">仅限本测试集合；恢复原文并取消后续重派，原删除回执不改写。</div>{notice&&<div role="status">{notice}</div>}</div>;
}
