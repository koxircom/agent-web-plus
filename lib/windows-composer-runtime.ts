import path from "node:path";
import type { InlineExtension, LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
import composerModes from "../bin/runtime-extensions/composer-modes";
export const AWP_COMPOSER_PATH = "<inline:awp-windows-composer-modes>";
/** Per-AWP session replacement. Never writes the shared CLI extension. */
export function windowsComposerFactory(platform = process.platform): InlineExtension[] {
  return platform === "win32" ? [{ name: "awp-windows-composer-modes", factory: composerModes }] : [];
}
export function preferWindowsComposerRuntime(base: LoadExtensionsResult, agentDir: string, platform = process.platform): LoadExtensionsResult {
  if (platform !== "win32" || !base.extensions.some(e => e.path === AWP_COMPOSER_PATH)) return base;
  const key = (value: string) => path.win32.resolve(value).replaceAll("\\", "/").toLowerCase();
  const canonical = key(path.win32.join(agentDir, "extensions", "composer-modes.ts"));
  const legacy = (e: LoadExtensionsResult["extensions"][number]) => key(e.path) === canonical || (e.resolvedPath && key(e.resolvedPath) === canonical);
  const customOwner = base.extensions.some(e => e.path !== AWP_COMPOSER_PATH && !legacy(e) && (e.commands.has("composer-mode") || e.commands.has("composer-goal")));
  if (customOwner) return { ...base, extensions: base.extensions.filter(e => e.path !== AWP_COMPOSER_PATH), errors: [...base.errors, { path: AWP_COMPOSER_PATH, error: "AWP private composer disabled: a custom extension owns composer commands; user extensions were preserved." }] };
  return { ...base, extensions: base.extensions.filter(e => e.path === AWP_COMPOSER_PATH || !legacy(e)) };
}
