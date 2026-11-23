import type { ReconcileProfile } from "./codex-reconcile-protocol";
export const RESTORE_PROFILES: readonly ReconcileProfile[] = [
  {
    "connectionId": "cc_e6da3648-8dd1-4fe8-a8d3-dd473abe9ebb",
    "url": "http://127.0.0.1:19118",
    "storeIdentity": "new-restore-ui-owner-10934db8-4721-4895-b1bd-92e6f26e987b",
    "registrySha": "8ae4f5a300adf2853f084e31b3c6efa9c4f78e8ec6a8a9ee2cf301808a341577",
    "roots": [
      "01a1d64d-89e2-73e0-8871-fcd4fe1b5162"
    ],
    "expectedClosures": {
      "01a1d64d-89e2-73e0-8871-fcd4fe1b5162": [
        "01a1d64d-89e2-73e0-8871-fcd4fe1b5162",
        "01a1d64d-8df4-78d0-bbf9-03ffa5d7b871",
        "01a1d64d-9401-7221-b439-a38ae30c289f"
      ]
    }
  },
  {
    "connectionId": "cc_923bf574-161f-4998-b999-275484382fb8",
    "url": "http://127.0.0.1:19119",
    "storeIdentity": "new-restore-ui-owner-ae65af88-f1cb-4cdd-b548-4f10e3a44495",
    "registrySha": "f2bdf3fbf1573fc955389906ce6ce617e0cf6c8cfb9cf182d78af10b2fc95f36",
    "roots": [
      "01a1d64d-acf4-7b03-af4c-be933d2d7b16"
    ],
    "expectedClosures": {
      "01a1d64d-acf4-7b03-af4c-be933d2d7b16": [
        "01a1d64d-acf4-7b03-af4c-be933d2d7b16",
        "01a1d64d-b229-7e40-8af7-957344d85bbf",
        "01a1d64d-b626-7092-a33d-02494de6a4e3"
      ]
    }
  }
];
export function restoreProfile(id:string) { return RESTORE_PROFILES.find(p=>p.roots.some(root=>id===`codex:${p.connectionId}:${root}`)); }
const sha=(v:unknown)=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const uuid=(v:unknown)=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
export type RestoreCapability={syntheticOnly:true;scope:"synthetic_cooperative_only";restoreProtocol:"native-restore-v1";storeIdentity:string;registrySha:string;root:string;allowed:boolean;restoreAlreadyAttempted:boolean;operationId:string|null;manifestSha256:string|null;operationStatus:string|null;originalStatus:string|null;restoreStatus:string|null};
export function acceptsRestoreCapability(id:string,value:unknown):value is RestoreCapability {
 const p=restoreProfile(id);if(!p||!value||typeof value!=="object")return false;const v=value as Record<string,unknown>;
 const binding=v.operationId===null?v.manifestSha256===null&&v.allowed===false:uuid(v.operationId)&&sha(v.manifestSha256)&&v.operationStatus==="unconfirmed"&&["sealed","unknown"].includes(v.originalStatus as string);
 return v.syntheticOnly===true&&v.scope==="synthetic_cooperative_only"&&v.restoreProtocol==="native-restore-v1"&&v.storeIdentity===p.storeIdentity&&v.registrySha===p.registrySha&&id===`codex:${p.connectionId}:${v.root}`&&p.roots.includes(v.root as string)&&typeof v.allowed==="boolean"&&typeof v.restoreAlreadyAttempted==="boolean"&&!(v.allowed&&v.restoreAlreadyAttempted)&&binding;
}
export type RestoreResult={syntheticOnly:true;restore:Record<string,unknown>|null;historicalCompletion:boolean;currentIntegrityVerified:boolean;originalOperationStatus:string|null;restoreAlreadyAttempted?:boolean};
export function acceptsRestoreResult(id:string,c:RestoreCapability,value:unknown):value is RestoreResult {
 if(!acceptsRestoreCapability(id,c)||!value||typeof value!=="object")return false;const v=value as RestoreResult,r=v.restore;
 if(v.syntheticOnly!==true||typeof v.historicalCompletion!=="boolean"||typeof v.currentIntegrityVerified!=="boolean")return false;
 if(r===null)return v.currentIntegrityVerified===false&&v.restoreAlreadyAttempted===false;
 return r.operationId===c.operationId&&r.storeIdentity===c.storeIdentity&&r.manifestSha256===c.manifestSha256&&sha(r.evidenceSha256)&&uuid(r.restoreId)&&r.canRedispatch===false&&["planned","applying","completed"].includes(r.status as string)&&r.originalDeleteCancelled===(r.status==="completed")&&v.originalOperationStatus==="unconfirmed"&& (r.status==="completed" ? v.currentIntegrityVerified===!v.historicalCompletion : v.currentIntegrityVerified===false);
}
export function restoreNotice(v:RestoreResult){if(!v.restore)return "尚无恢复记录。不会自动发起恢复。";if(v.restore.status!=="completed")return "恢复尚未确认；仅查询状态，不自动重试。";return v.historicalCompletion?"历史恢复操作已完成；本次仅查询记录，未重新检查当前原文。原删除回执仍未确认。":"已恢复或保留合成原文并核验一致；原删除回执仍未确认，不会重派删除。";}
