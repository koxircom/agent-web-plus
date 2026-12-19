import { execFile } from "node:child_process";

export interface ProductionAddonVersionsSnapshot {
  versions: Record<string, string>;
  checkedAt: string | null;
  available: boolean;
}

export interface TestAddonVersionsSnapshot {
  versions: Record<string, string>;
  checkedAt: string | null;
  available: boolean;
}

export interface OdooAddonVersionSnapshots {
  production: ProductionAddonVersionsSnapshot;
  test: TestAddonVersionsSnapshot;
}

const CACHE_TTL_MS = 60_000;
const SSH_TIMEOUT_MS = 8_000;

function envOr(name: string, fallback: string): string {
  const value = process.env[name];
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

let cachedVersions: { at: number; snapshot: ProductionAddonVersionsSnapshot } | null = null;
let inflightVersions: Promise<ProductionAddonVersionsSnapshot> | null = null;

let cachedTestVersions: { at: number; snapshot: TestAddonVersionsSnapshot } | null = null;
let inflightTestVersions: Promise<TestAddonVersionsSnapshot> | null = null;

export function resetProductionAddonVersionsCacheForTest(): void {
  cachedVersions = null;
  inflightVersions = null;
  cachedTestVersions = null;
  inflightTestVersions = null;
}

export function parseInstalledAddonVersions(stdout: string): Record<string, string> {
  const versions: Record<string, string> = {};
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const sep = trimmed.indexOf("|");
    if (sep <= 0) continue;
    const name = trimmed.slice(0, sep).trim();
    const version = trimmed.slice(sep + 1).trim();
    if (!/^[a-z][a-z0-9_]*$/.test(name) || !version) continue;
    versions[name] = version;
  }
  return versions;
}

const INSTALLED_VERSION_SQL =
  "select name, latest_version from ir_module_module where state='installed'";

interface VersionQueryTarget {
  sshHost: string;
  remoteCommand: string;
}

function buildProductionQuery(): VersionQueryTarget {
  const sshHost = envOr("AWP_ODOO_PROD_SSH_HOST", "haier");
  const container = envOr("AWP_ODOO_PROD_CONTAINER", "odoo18kx_2026new");
  const dbName = envOr("AWP_ODOO_PROD_DB", "koxir2026");
  const dbUser = envOr("AWP_ODOO_PROD_DB_USER", "odoo");
  const dbPassword = envOr("AWP_ODOO_PROD_DB_PASSWORD", "odoo");
  const remote = `docker exec -e PGPASSWORD=${dbPassword} -e LC_ALL=C ${container} psql -h db -U ${dbUser} -d ${dbName} -tA -F'|' -c "${INSTALLED_VERSION_SQL}"`;
  return { sshHost, remoteCommand: remote };
}

function buildTestQuery(): VersionQueryTarget {
  const sshHost = envOr("AWP_ODOO_TEST_SSH_HOST", "nas");
  const container = envOr("AWP_ODOO_TEST_CONTAINER", "koxirdb-test");
  const dbName = envOr("AWP_ODOO_TEST_DB", "koxir2026");
  const dbUser = envOr("AWP_ODOO_TEST_DB_USER", "odoo");
  const remote = `docker exec -e LC_ALL=C ${container} psql -U ${dbUser} -d ${dbName} -tA -F'|' -c "${INSTALLED_VERSION_SQL}"`;
  return { sshHost, remoteCommand: remote };
}

/**
 * Read the installed Odoo addon versions from the production Odoo database.
 * This is the authoritative "latest version" source: when another engine
 * (Antigravity / Codex / manual deploy) upgrades an addon on production, the
 * `ir_module_module.latest_version` row changes and older AWP session records
 * stop matching it.
 */
export async function readProductionAddonVersions(): Promise<ProductionAddonVersionsSnapshot> {
  if (process.env.AWP_ODOO_PROD_VERSIONS_DISABLED === "1") {
    return { versions: {}, checkedAt: null, available: false };
  }
  const now = Date.now();
  if (cachedVersions && now - cachedVersions.at < CACHE_TTL_MS) {
    return cachedVersions.snapshot;
  }
  if (inflightVersions) return inflightVersions;

  const { sshHost, remoteCommand } = buildProductionQuery();
  const run = new Promise<ProductionAddonVersionsSnapshot>((resolve) => {
    try {
      execFile(
        "ssh",
        ["-o", "BatchMode=yes", "-o", "ConnectTimeout=6", sshHost, remoteCommand],
        { timeout: SSH_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 },
        (error, stdout) => {
          if (error) {
            const stale = cachedVersions?.snapshot;
            resolve(stale ?? { versions: {}, checkedAt: null, available: false });
            return;
          }
          const versions = parseInstalledAddonVersions(String(stdout || ""));
          const snapshot: ProductionAddonVersionsSnapshot = {
            versions,
            checkedAt: new Date().toISOString(),
            available: Object.keys(versions).length > 0,
          };
          if (snapshot.available) {
            cachedVersions = { at: Date.now(), snapshot };
          }
          resolve(snapshot);
        },
      );
    } catch {
      resolve(cachedVersions?.snapshot ?? { versions: {}, checkedAt: null, available: false });
    }
  }).finally(() => {
    inflightVersions = null;
  });

  inflightVersions = run;
  return run;
}

/**
 * Read the installed Odoo addon versions from the test Odoo database.
 * Used to distinguish "test updated, production pending" (orange) from
 * "already released to production" (green) and "historical" (white).
 */
export async function readTestAddonVersions(): Promise<TestAddonVersionsSnapshot> {
  if (process.env.AWP_ODOO_TEST_VERSIONS_DISABLED === "1") {
    return { versions: {}, checkedAt: null, available: false };
  }
  const now = Date.now();
  if (cachedTestVersions && now - cachedTestVersions.at < CACHE_TTL_MS) {
    return cachedTestVersions.snapshot;
  }
  if (inflightTestVersions) return inflightTestVersions;

  const { sshHost, remoteCommand } = buildTestQuery();
  const run = new Promise<TestAddonVersionsSnapshot>((resolve) => {
    try {
      execFile(
        "ssh",
        ["-o", "BatchMode=yes", "-o", "ConnectTimeout=6", sshHost, remoteCommand],
        { timeout: SSH_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 },
        (error, stdout) => {
          if (error) {
            const stale = cachedTestVersions?.snapshot;
            resolve(stale ?? { versions: {}, checkedAt: null, available: false });
            return;
          }
          const versions = parseInstalledAddonVersions(String(stdout || ""));
          const snapshot: TestAddonVersionsSnapshot = {
            versions,
            checkedAt: new Date().toISOString(),
            available: Object.keys(versions).length > 0,
          };
          if (snapshot.available) {
            cachedTestVersions = { at: Date.now(), snapshot };
          }
          resolve(snapshot);
        },
      );
    } catch {
      resolve(cachedTestVersions?.snapshot ?? { versions: {}, checkedAt: null, available: false });
    }
  }).finally(() => {
    inflightTestVersions = null;
  });

  inflightTestVersions = run;
  return run;
}

export async function readOdooAddonVersionSnapshots(): Promise<OdooAddonVersionSnapshots> {
  const [production, test] = await Promise.all([
    readProductionAddonVersions(),
    readTestAddonVersions(),
  ]);
  return { production, test };
}
