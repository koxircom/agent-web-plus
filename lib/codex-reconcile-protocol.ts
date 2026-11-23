export type ReconcileProfile = { connectionId: string; url: string; storeIdentity: string; registrySha: string; roots: readonly string[]; expectedClosures: Readonly<Record<string, readonly string[]>> };
// Frozen independent reconciliation cohorts; no request-supplied overrides.
export const RECONCILE_PROFILES: readonly ReconcileProfile[] = [
  {
    "connectionId": "cc_37529c08-012b-4c0a-89f7-41bde3893dbf",
    "url": "http://127.0.0.1:19116",
    "storeIdentity": "new-reconcile-owner-710062c9-e4d2-4037-a3e0-92470030e360",
    "registrySha": "06ae9d1c833a8ceffc942459165076eedc767c75637ce215e8b060b6a47f55cc",
    "roots": [
      "01a1d606-2c77-76c0-8d70-1de40dfc90f7"
    ],
    "expectedClosures": {
      "01a1d606-2c77-76c0-8d70-1de40dfc90f7": [
        "01a1d606-2c77-76c0-8d70-1de40dfc90f7",
        "01a1d606-2f68-75a0-8401-5fdb2b93839d",
        "01a1d606-3327-78f3-8e1f-7f1f2b685a5a"
      ]
    }
  },
  {
    "connectionId": "cc_a58a0e81-825c-4ff3-b6c3-798a670a902e",
    "url": "http://127.0.0.1:19117",
    "storeIdentity": "new-reconcile-owner-0a595fa7-da8a-4147-8c7a-f4372c84f966",
    "registrySha": "346895f1949bbd83bb980ab49119983187ae03b1d903c4751d8ed5cccdfca096",
    "roots": [
      "01a1d606-3e49-7822-8e06-e29dac01a290"
    ],
    "expectedClosures": {
      "01a1d606-3e49-7822-8e06-e29dac01a290": [
        "01a1d606-3e49-7822-8e06-e29dac01a290",
        "01a1d606-4233-7e01-a1c2-ca6b11e6e024",
        "01a1d606-4498-7952-9d3d-0a804f587c28"
      ]
    }
  },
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
export function reconcileProfile(id: string): ReconcileProfile | undefined {
 return RECONCILE_PROFILES.find(p => p.roots.some(root => id === "codex:" + p.connectionId + ":" + root));
}
const sha = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const uuid = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
export type ReconcileCapability = { allowed: true; scope: "synthetic_cooperative_only"; protocol: "native-intent-v1"; storeIdentity: string; registrySha: string; threadId: string; operationId: string; manifestSha256: string; operationStatus: "unconfirmed"; canRedispatch: false };
export function acceptsReconcileCapability(id: string, value: unknown): value is ReconcileCapability {
 const p = reconcileProfile(id); if (!p || !value || typeof value !== "object") return false;
 const v = value as Record<string, unknown>;
 return v.allowed === true && v.scope === "synthetic_cooperative_only" && v.protocol === "native-intent-v1"
  && v.storeIdentity === p.storeIdentity && v.registrySha === p.registrySha
  && id === "codex:" + p.connectionId + ":" + v.threadId && p.roots.includes(v.threadId as string)
  && uuid(v.operationId) && sha(v.manifestSha256) && v.operationStatus === "unconfirmed" && v.canRedispatch === false;
}
export type ReconcileObservation = { operationId: string; storeIdentity: string; manifestSha256: string; evidenceSha256: string; disposition: "retained_verified" | "absent_unconfirmed"; originalStatus: "sealed" | "unknown"; canRedispatch: false; rawMutationPerformed: false };
export function acceptsReconcileResult(id: string, capability: ReconcileCapability, value: unknown): value is { observation: ReconcileObservation; operationStatus: "unconfirmed"; syntheticOnly: true; deletionConfirmed: false } {
 if (!acceptsReconcileCapability(id, capability) || !value || typeof value !== "object") return false;
 const v = value as Record<string, unknown>, o = v.observation as Record<string, unknown> | undefined;
 return v.syntheticOnly === true && v.operationStatus === "unconfirmed" && v.deletionConfirmed === false && !!o
  && o.operationId === capability.operationId && o.storeIdentity === capability.storeIdentity
  && o.manifestSha256 === capability.manifestSha256 && sha(o.evidenceSha256)
  && (o.disposition === "retained_verified" || o.disposition === "absent_unconfirmed") && v.displayState === o.disposition
  && (o.originalStatus === "sealed" || o.originalStatus === "unknown")
  && o.canRedispatch === false && o.rawMutationPerformed === false;
}
export function reconcileObservationText(value: ReconcileObservation): string {
 return value.disposition === "retained_verified"
  ? "原文完整保留，删除结果仍未确认。不会重新删除。"
  : "原文已缺失，删除结果仍未确认。不会重新删除。";
}
