import type { NextConfig } from "next";
import { readFileSync, realpathSync } from "fs";
import { basename, dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

const configDir = dirname(fileURLToPath(import.meta.url));
const pkgMeta = JSON.parse(readFileSync(join(configDir, "package.json"), "utf8")) as {
  version: string;
  dependencies?: Record<string, string>;
};
const { version } = pkgMeta;
let piVersion = "unknown";
try {
  const piPkgPath = join(configDir, "node_modules/@earendil-works/pi-coding-agent/package.json");
  piVersion = (JSON.parse(readFileSync(piPkgPath, "utf8")) as { version: string }).version;
} catch { /* package not found, use default */ }

let durableVersion = "unknown";
try {
  const durablePkgPath = join(configDir, "node_modules/@earendil-works/pi-durable/package.json");
  durableVersion = (JSON.parse(readFileSync(durablePkgPath, "utf8")) as { version: string }).version;
} catch {
  const depVer = pkgMeta.dependencies?.["@earendil-works/pi-durable"];
  if (typeof depVer === "string" && depVer.trim()) {
    durableVersion = depVer.trim().replace(/^[~^]/, "");
  }
}

const gfmAutolinkEmailLoader = join(configDir, "lib/gfm-autolink-email-loader.cjs");

const RAM_FS_TYPES = new Set(["tmpfs", "ramfs"]);

function decodeProcMountPath(raw: string): string {
  return raw.replace(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8)));
}

function resolveNearestExistingRealPath(targetPath: string): string {
  let cur = resolve(targetPath);
  const trailing: string[] = [];
  while (true) {
    try {
      const real = realpathSync(cur);
      return trailing.length > 0 ? join(real, ...trailing.reverse()) : real;
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return resolve(targetPath);
      trailing.push(basename(cur));
      cur = parent;
    }
  }
}

function isRamBackedMountPath(targetPath: string): boolean {
  if (process.platform !== "linux") return false;
  try {
    const mountsFile = process.env.AWP_PROC_MOUNTS_PATH?.trim() || "/proc/mounts";
    const raw = readFileSync(mountsFile, "utf8");
    const resolvedTarget = resolveNearestExistingRealPath(targetPath);
    let bestMount = "";
    let bestFsType = "";
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const fields = trimmed.split(/\s+/);
      if (fields.length < 3) continue;
      const mountPoint = decodeProcMountPath(fields[1]);
      const fsType = fields[2];
      const matches =
        mountPoint === "/"
          ? resolvedTarget.startsWith("/")
          : resolvedTarget === mountPoint || resolvedTarget.startsWith(`${mountPoint}/`);
      if (matches && mountPoint.length > bestMount.length) {
        bestMount = mountPoint;
        bestFsType = fsType;
      }
    }
    return RAM_FS_TYPES.has(bestFsType);
  } catch {
    return false;
  }
}

const nextConfig: NextConfig = {
  outputFileTracingRoot: configDir,
  outputFileTracingIncludes: {
    "/api/sessions/**": ["./bin/session-history-worker.cjs"],
    "/api/usage/ledger": ["./bin/usage-guard/**"],
  },
  experimental: {
    webpackBuildWorker: true,
    webpackMemoryOptimizations: true,
    // proxy.ts matches /api/:path*, and Next buffers the request body whenever
    // a proxy is present, capped at 10 MB by default. The upload route accepts
    // up to 100 MB per request, so raise the buffer above that or large uploads
    // are truncated and fail with "Failed to parse body as FormData."
    proxyClientMaxBodySize: "128mb",
  },
  // next/image is only used for the static logo, so the /_next/image optimizer
  // (and its sharp/libheif attack surface, see GHSA-2xp9-vwfh-vxw4) is not needed.
  images: { unoptimized: true },
  // `next dev` runs Turbopack and `npm run build` runs webpack.
  turbopack: {
    rules: {
      "**/mdast-util-gfm-autolink-literal/lib/index.js": { loaders: [gfmAutolinkEmailLoader] },
    },
  },
  webpack(config, { dev }) {
    config.module.rules.push({
      test: /[\\/]mdast-util-gfm-autolink-literal[\\/]lib[\\/]index\.js$/,
      loader: gfmAutolinkEmailLoader,
    });
    if (
      config.cache &&
      typeof config.cache === "object" &&
      config.cache.type === "filesystem"
    ) {
      const webpackCacheDir = process.env.AWP_WEBPACK_CACHE_DIR?.trim() || "";
      const allowDiskCache = process.env.AWP_ALLOW_DISK_WEBPACK_CACHE === "1";
      if (webpackCacheDir) {
        if (allowDiskCache || isRamBackedMountPath(webpackCacheDir)) {
          config.cache.cacheDirectory = resolve(webpackCacheDir);
        } else if (!dev) {
          // Guard NVMe/SSD endurance: refuse writing ~1 GiB webpack cache to non-RAM storage
          // unless explicitly opted in via AWP_ALLOW_DISK_WEBPACK_CACHE=1.
          config.cache = false;
        }
      } else if (!dev && !allowDiskCache) {
        // Hard default for production builds: never write .next/cache/webpack to disk unless
        // redirected to a verified tmpfs/ramfs directory via AWP_WEBPACK_CACHE_DIR.
        config.cache = false;
      }
    }
    return config;
  },
  // Node modules keep the syntax they ship unless listed here, and mermaid's
  // lazy diagram chunks are full of class `static {}` blocks (#753).
  transpilePackages: ["mermaid", "@mermaid-js/parser"],
  serverExternalPackages: [
    "node-pty",
    "undici",
    "web-push",
    "@earendil-works/pi-coding-agent",
    "@earendil-works/pi-agent-core",
    "@earendil-works/pi-ai",
    "@earendil-works/pi-tui",
  ],
  // Next 16 blocks cross-origin access to dev resources by default. Allow the
  // loopback and the RFC1918 LAN ranges so the dev server stays reachable
  // from other machines on the same LAN.
  allowedDevOrigins: [
    "127.0.0.1",
    "10.*.*.*",
    // 172.16.0.0/12
    "172.16.*.*",
    "172.17.*.*",
    "172.18.*.*",
    "172.19.*.*",
    "172.20.*.*",
    "172.21.*.*",
    "172.22.*.*",
    "172.23.*.*",
    "172.24.*.*",
    "172.25.*.*",
    "172.26.*.*",
    "172.27.*.*",
    "172.28.*.*",
    "172.29.*.*",
    "172.30.*.*",
    "172.31.*.*",
    "192.168.*.*",
  ],
  async headers() {
    return [
      {
        source: "/",
        headers: [
          { key: "Cache-Control", value: "private, no-cache, no-store, max-age=0, must-revalidate" },
        ],
      },
      {
        source: "/login",
        headers: [
          { key: "Cache-Control", value: "private, no-cache, no-store, max-age=0, must-revalidate" },
        ],
      },
      {
        source: "/share/:path*",
        headers: [
          { key: "Cache-Control", value: "private, no-cache, no-store, max-age=0, must-revalidate" },
        ],
      },
      {
        source: "/agent-web-assets/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
      {
        source: "/manifest.webmanifest",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
        ],
      },
    ];
  },
  env: {
    NEXT_PUBLIC_APP_VERSION: version,
    NEXT_PUBLIC_PI_VERSION: piVersion,
    NEXT_PUBLIC_DURABLE_VERSION: durableVersion,
  },
};

export default nextConfig;
