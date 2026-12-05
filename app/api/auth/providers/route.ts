import { getCachedAuthProvidersPayload } from "@/lib/auth-providers-cache";

export const dynamic = "force-dynamic";

// Providers that declare an OAuth login method, including anthropic
// (Claude Pro/Max) — see lib/provider-listing.ts (#309).
export async function GET() {
  return Response.json(await getCachedAuthProvidersPayload());
}
