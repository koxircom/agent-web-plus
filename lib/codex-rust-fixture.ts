import { RESTORE_PROFILES } from "./codex-restore-protocol";
import { RECONCILE_PROFILES } from "./codex-reconcile-protocol";
// Frozen synthetic cohort. No runtime settings or request-supplied overrides.
export const RUST_FIXTURE = {
  "connectionId": "cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938",
  "deleteRoots": [
    "01a1d5b3-420f-7e83-b562-a937abfbf8cb",
    "01a1d5b3-4d25-7132-91cb-ba1bdefbbcba",
    "01a1d5b3-58fb-79a3-993c-d911c5e131ca"
  ],
  "expectedClosures": {
    "01a1d5b3-420f-7e83-b562-a937abfbf8cb": [
      "01a1d5b3-420f-7e83-b562-a937abfbf8cb",
      "01a1d5b3-4636-7731-8099-45930a606a3b",
      "01a1d5b3-498b-79e2-a907-cec55deb6a8a"
    ],
    "01a1d5b3-4d25-7132-91cb-ba1bdefbbcba": [
      "01a1d5b3-4d25-7132-91cb-ba1bdefbbcba",
      "01a1d5b3-4fd1-79e0-b843-e7851821b5de",
      "01a1d5b3-5360-7d92-bee2-b90ecd4d1c62"
    ],
    "01a1d5b3-58fb-79a3-993c-d911c5e131ca": [
      "01a1d5b3-58fb-79a3-993c-d911c5e131ca",
      "01a1d5b3-5cb0-7613-9aa7-d600a9196695",
      "01a1d5b3-5fad-7272-a231-a9d8bda54d07"
    ]
  },
  "storeIdentity": "awp-http-owner-859c8792-ae8b-4a46-8a98-d078501b4065",
  "registrySha": "d5901d4c2a5e2ad6897643b08826e8b8f1753c67fa24580a23986707081c2294",
  "url": "http://127.0.0.1:19115",
  "scope": "synthetic_cooperative_only"
} as const;

type RustFixture = { connectionId: string; url: string; storeIdentity: string; registrySha: string; scope: string; deleteRoots: readonly string[]; expectedClosures: Readonly<Record<string, readonly string[]>> };
export function rustFixtureForId(id: string): RustFixture | undefined {
 if (RUST_FIXTURE.deleteRoots.some(root => id === "codex:" + RUST_FIXTURE.connectionId + ":" + root)) return RUST_FIXTURE;
 const p = [...RECONCILE_PROFILES, ...RESTORE_PROFILES].find(p => p.roots.some(root => id === "codex:" + p.connectionId + ":" + root));
 return p ? { ...p, deleteRoots: p.roots, scope: "synthetic_cooperative_only" } : undefined;
}
export function isRustFixtureRoot(id: string): boolean { return Boolean(rustFixtureForId(id)); }
export function acceptsRustFixtureCapability(id: string, value: unknown): boolean {
 const fixture = rustFixtureForId(id);
 if (!fixture || !value || typeof value !== "object") return false;
 const v = value as Record<string, unknown>;
 return v.allowed === true && v.scope === fixture.scope && v.storeIdentity === fixture.storeIdentity && v.registrySha === fixture.registrySha;
}
