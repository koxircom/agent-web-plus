import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginPackageInfo, RecommendedPluginInfo } from "./api-types";

export interface RecommendedPluginSpec {
  id: string;
  name: string;
  descriptionKey: string;
  packageName: string;
  npmSource: string;
  localDirPrefix: string;
}

export const RECOMMENDED_PLUGINS: readonly RecommendedPluginSpec[] = [
  {
    id: "llm-wiki",
    name: "LLM Wiki",
    descriptionKey: "plugins.recommended.llmWikiDesc",
    packageName: "@zosmaai/pi-llm-wiki",
    npmSource: "npm:@zosmaai/pi-llm-wiki",
    localDirPrefix: "pi-llm-wiki",
  },
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findLatestLocalPackage(spec: RecommendedPluginSpec, agentDir: string): string | null {
  const localRoot = join(agentDir, "local-packages");
  if (!existsSync(localRoot)) return null;

  let dirs: string[];
  try {
    dirs = readdirSync(localRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && entry.name.startsWith(spec.localDirPrefix))
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: "base" }));
  } catch {
    return null;
  }

  for (const dirName of dirs) {
    const dirPath = join(localRoot, dirName);
    const pkgPath = join(dirPath, "package.json");
    if (!existsSync(pkgPath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: unknown };
      if (parsed.name === spec.packageName || dirName.startsWith(spec.localDirPrefix)) {
        return dirPath;
      }
    } catch {
      continue;
    }
  }
  return null;
}

function matchesRecommendedPackage(pkg: PluginPackageInfo, spec: RecommendedPluginSpec): boolean {
  if (pkg.packageName === spec.packageName) return true;
  const boundaryRe = new RegExp(`(?:^|/|\\\\|@)${escapeRegExp(spec.localDirPrefix)}(?:$|[@/\\\\-])`, "i");
  if (boundaryRe.test(pkg.source)) return true;
  if (pkg.installedPath && boundaryRe.test(pkg.installedPath)) return true;
  return false;
}

export function resolveRecommendedPlugins(
  packages: readonly PluginPackageInfo[],
  agentDir: string,
): RecommendedPluginInfo[] {
  return RECOMMENDED_PLUGINS.map((spec) => {
    const localPath = findLatestLocalPackage(spec, agentDir);
    const candidates = packages.filter((pkg) => matchesRecommendedPackage(pkg, spec));
    const matched = candidates.find((pkg) => pkg.status !== "missing") ?? candidates[0];

    if (matched && matched.status !== "missing") {
      return {
        id: spec.id,
        name: spec.name,
        descriptionKey: spec.descriptionKey,
        packageName: spec.packageName,
        installSource: matched.source,
        localPackageAvailable: Boolean(localPath),
        status: matched.disabled ? "disabled" : "installed",
        installedSource: matched.source,
        installedScope: matched.scope,
        installedVersion: matched.version,
      };
    }

    return {
      id: spec.id,
      name: spec.name,
      descriptionKey: spec.descriptionKey,
      packageName: spec.packageName,
      installSource: localPath ?? spec.npmSource,
      localPackageAvailable: Boolean(localPath),
      status: "not_installed",
    };
  });
}
