import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { selectCredentialForSession } from "./credential-pool";

export const RESILIENCE_EXTENSION_NAME = "pi-web-omp-resilience";

export interface CreateResilienceExtensionOptions {
  agentDir?: string;
  sessionId: string | (() => string);
}

/**
 * Injects the session-pinned (or round-robin rotated) API credential header from
 * `omp-features.json`'s `credentialPools` before each provider request.
 */
export function applyPoolCredentialHeaders(
  headers: Record<string, string | null>,
  api: string | undefined,
  apiKey: string,
): void {
  if (!apiKey) return;
  if (api === "anthropic-messages") {
    if (apiKey.includes("sk-ant-oat")) {
      headers.Authorization = `Bearer ${apiKey}`;
    } else {
      headers["x-api-key"] = apiKey;
    }
    return;
  }
  if (api === "google-generative-ai") {
    headers["x-goog-api-key"] = apiKey;
    return;
  }
  headers.Authorization = `Bearer ${apiKey}`;
}

export function createResilienceExtension(options: CreateResilienceExtensionOptions): InlineExtension {
  const rawSessionId = options.sessionId;
  const resolveId: () => string = typeof rawSessionId === "function" ? rawSessionId : () => rawSessionId;
  return {
    name: RESILIENCE_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      pi.on("before_provider_headers", (event, ctx) => {
        const provider = ctx.model?.provider;
        if (!provider) return;
        const selected = selectCredentialForSession(provider, resolveId(), {
          agentDir: options.agentDir,
        });
        if (!selected) return;
        applyPoolCredentialHeaders(event.headers, ctx.model?.api, selected.apiKey);
      });
    },
  };
}
