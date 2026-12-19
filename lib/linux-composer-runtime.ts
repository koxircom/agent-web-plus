import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { InlineExtension, LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
import composerModes from "../bin/runtime-extensions/composer-modes";

export const AWP_LINUX_COMPOSER_PATH = "<inline:awp-managed-composer-modes>";

// Fingerprint of the existing AWP-managed extension migrated from the 30140
// agent directory. Any changed or user-owned extension keeps precedence.
const MANAGED_LEGACY_DIGESTS: ReadonlySet<string> = new Set([
  "f84649a86f27ed4ac1af30e236cec3e998d37b97914bb507dd2e6702fcd72cf1",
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
