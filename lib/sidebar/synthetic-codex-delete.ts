/**
 * Isolated client-side Codex delete validation + synthetic QA pin verification.
 *
 * Consolidates the previously duplicated 40-line synthetic QA check that lived
 * in both `lib/sidebar/session-actions.ts` and `lib/native-session-navigation-engine.ts`.
 * Synthetic fixtures ONLY activate on the dedicated QA port (`30140`) and
 * require an explicit server-side `/delete-capability` handshake.
 */

const CODEX_SESSION_UUID_RE =
  /^codex:(?:cc_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const SYNTHETIC_QA_PORT = "30140";

const RECONCILE_ROOT_PINS: ReadonlyArray<{
  id: string;
  storeIdentity: string;
  registrySha: string;
}> = [
  {
    id: "codex:cc_37529c08-012b-4c0a-89f7-41bde3893dbf:01a1d606-2c77-76c0-8d70-1de40dfc90f7",
    storeIdentity: "new-reconcile-owner-710062c9-e4d2-4037-a3e0-92470030e360",
    registrySha: "06ae9d1c833a8ceffc942459165076eedc767c75637ce215e8b060b6a47f55cc",
  },
  {
    id: "codex:cc_a58a0e81-825c-4ff3-b6c3-798a670a902e:01a1d606-3e49-7822-8e06-e29dac01a290",
    storeIdentity: "new-reconcile-owner-0a595fa7-da8a-4147-8c7a-f4372c84f966",
    registrySha: "346895f1949bbd83bb980ab49119983187ae03b1d903c4751d8ed5cccdfca096",
  },
  {
    id: "codex:cc_e6da3648-8dd1-4fe8-a8d3-dd473abe9ebb:01a1d64d-89e2-73e0-8871-fcd4fe1b5162",
    storeIdentity: "new-restore-ui-owner-10934db8-4721-4895-b1bd-92e6f26e987b",
    registrySha: "8ae4f5a300adf2853f084e31b3c6efa9c4f78e8ec6a8a9ee2cf301808a341577",
  },
  {
    id: "codex:cc_923bf574-161f-4998-b999-275484382fb8:01a1d64d-acf4-7b03-af4c-be933d2d7b16",
    storeIdentity: "new-restore-ui-owner-ae65af88-f1cb-4cdd-b548-4f10e3a44495",
    registrySha: "f2bdf3fbf1573fc955389906ce6ce617e0cf6c8cfb9cf182d78af10b2fc95f36",
  },
];

const RUST_FIXTURE_ROOTS = new Set([
  "codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-420f-7e83-b562-a937abfbf8cb",
  "codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-4d25-7132-91cb-ba1bdefbbcba",
  "codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-58fb-79a3-993c-d911c5e131ca",
]);

const SYNTHETIC_FIXTURE_ROOTS = new Set([
  "codex:cc_e9d2aa03-d7b7-4630-9d59-70df243f2901:01a1d51d-8cea-75a2-b911-cb6acd9c7bd5",
  "codex:cc_e9d2aa03-d7b7-4630-9d59-70df243f2901:01a1d51d-a864-7db2-b495-02ae810cfed6",
]);

type FetchLike = (input: string, init?: RequestInit) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

export async function verifyCodexSessionDeleteSafety(
  sessionId: string,
  options: { port?: string; nativeFetch?: FetchLike | null },
): Promise<true> {
  const { port, nativeFetch } = options;
  const isQaPort = port === SYNTHETIC_QA_PORT;

  const reconcileRootPin = RECONCILE_ROOT_PINS.find((pin) => pin.id === sessionId);
  if (isQaPort && reconcileRootPin) {
    if (!nativeFetch) throw new Error("Synthetic capability unavailable");
    const response = await nativeFetch(`/api/sessions/${encodeURIComponent(sessionId)}/delete-capability`, {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    const cap = (response.ok ? await response.json() : null) as Record<string, unknown> | null;
    if (
      cap?.allowed === true
      && cap.sessionId === sessionId
      && cap.scope === "synthetic_cooperative_only"
      && cap.storeIdentity === reconcileRootPin.storeIdentity
      && cap.registrySha === reconcileRootPin.registrySha
    ) {
      return true;
    }
    throw new Error("Synthetic deletion capability not confirmed");
  }

  if (isQaPort && RUST_FIXTURE_ROOTS.has(sessionId)) {
    if (!nativeFetch) throw new Error("Synthetic capability unavailable");
    const response = await nativeFetch(`/api/sessions/${encodeURIComponent(sessionId)}/delete-capability`, {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    const cap = (response.ok ? await response.json() : null) as Record<string, unknown> | null;
    if (
      cap?.allowed === true
      && cap.sessionId === sessionId
      && cap.scope === "synthetic_cooperative_only"
      && cap.storeIdentity === "awp-http-owner-859c8792-ae8b-4a46-8a98-d078501b4065"
      && cap.registrySha === "d5901d4c2a5e2ad6897643b08826e8b8f1753c67fa24580a23986707081c2294"
    ) {
      return true;
    }
    throw new Error("Synthetic capability not confirmed; deletion not sent");
  }

  if (isQaPort && SYNTHETIC_FIXTURE_ROOTS.has(sessionId)) {
    if (!nativeFetch) throw new Error("Synthetic delete capability unavailable");
    const response = await nativeFetch(`/api/sessions/${encodeURIComponent(sessionId)}/delete-capability`, {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    const capability = (response.ok ? await response.json() : null) as Record<string, unknown> | null;
    if (
      capability?.allowed === true
      && capability.scope === "synthetic_fixture"
      && capability.sessionId === sessionId
    ) {
      return true;
    }
    throw new Error("Synthetic delete capability changed; deletion not sent");
  }

  if (!CODEX_SESSION_UUID_RE.test(sessionId)) {
    throw new Error("会话标识无效，删除已取消");
  }
  if (reconcileRootPin || RUST_FIXTURE_ROOTS.has(sessionId) || SYNTHETIC_FIXTURE_ROOTS.has(sessionId)) {
    throw new Error("Synthetic deletion capability not confirmed");
  }
  return true;
}
