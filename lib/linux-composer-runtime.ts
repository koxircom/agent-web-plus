import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { InlineExtension, LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
import composerModes from "../bin/runtime-extensions/composer-modes";

export const AWP_LINUX_COMPOSER_PATH = "<inline:awp-managed-composer-modes>";

// Fingerprint of the existing AWP-managed extension migrated from the 30140
// agent directory. Any changed or user-owned extension keeps precedence.
export const MANAGED_LEGACY_DIGESTS: ReadonlySet<string> = new Set([
  "f84649a86f27ed4ac1af30e236cec3e998d37b97914bb507dd2e6702fcd72cf1",
  // 30141 (pi-agent) and 30142 (pi-agent-colleague) still carried earlier
  // managed copies of the same extension; they lacked pendingMode cleanup and
  // the goal delete command, but had the legacy immediate-abort pause. Treat
  // them as managed so the bundled owner (deferred pause + resume recovery)
  // takes precedence instead of being shadowed by stale copies.
  "67132c8cb16231237edeb276f25b7c2abe2a0a9d9d4f9ebb4e13f10de47a9bcd",
  "15201d65b2f13538eb739948da5a3fab6fdd68822d289dbb980abb1acc35c628",
]);

export function linuxComposerFactory(platform = process.platform): InlineExtension[] {
  return platform === "linux" ? [{ name: "awp-managed-composer-modes", factory: composerModes }] : [];
}

export function preferLinuxComposerRuntime(
  base: LoadExtensionsResult,
  agentDir: string,
  platform = process.platform,
  options: { readFile?: (path: string) => Buffer; knownDigests?: ReadonlySet<string> } = {},
): LoadExtensionsResult {
  if (platform !== "linux" || !base.extensions.some(extension => extension.path === AWP_LINUX_COMPOSER_PATH)) return base;
  const withoutInline = () => ({ ...base, extensions: base.extensions.filter(extension => extension.path !== AWP_LINUX_COMPOSER_PATH) });
  const canonical = path.resolve(agentDir, "extensions", "composer-modes.ts");
  const isCanonical = (extension: LoadExtensionsResult["extensions"][number]) =>
    path.resolve(extension.path) === canonical || Boolean(extension.resolvedPath && path.resolve(extension.resolvedPath) === canonical);
  const legacy = base.extensions.filter(isCanonical);
  if (legacy.length !== 1) return withoutInline();
  if (base.extensions.some(extension => extension.path !== AWP_LINUX_COMPOSER_PATH && !isCanonical(extension)
    && (extension.commands.has("composer-mode") || extension.commands.has("composer-goal")))) return withoutInline();
  try {
    const digest = createHash("sha256").update((options.readFile ?? readFileSync)(canonical)).digest("hex");
    if (!(options.knownDigests ?? MANAGED_LEGACY_DIGESTS).has(digest)) return withoutInline();
  } catch {
    return withoutInline();
  }
  return { ...base, extensions: base.extensions.filter(extension => !isCanonical(extension)) };
}
