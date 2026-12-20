# Low-NVMe-Write Build & Deployment Policy

To protect host NVMe/SSD endurance on Synology NAS and other long-running Docker deployments, **every** Agent Web Plus build and instance upgrade must follow these hard rules.

## 1. Hard Code & Script Guards (Active by Default)

1. **`next.config.ts` Production Webpack Cache Guard**:
   - In production builds (`next build --webpack`), filesystem webpack cache (~1 GiB under `.next/cache/webpack`) is **disabled by default (`config.cache = false`)** unless `AWP_WEBPACK_CACHE_DIR` points to a Linux memory-backed filesystem (`tmpfs` or `ramfs`, verified via `/proc/mounts`).
   - Passing a disk-backed path (e.g. `ext4` / `btrfs`) to `AWP_WEBPACK_CACHE_DIR` is automatically rejected in production builds to prevent accidental SSD wear.
   - Explicit local opt-in escape hatch (only when intentionally desired on a developer workstation): `AWP_ALLOW_DISK_WEBPACK_CACHE=1`.
2. **`scripts/deploy-synology-instance.sh` Incremental `rsync` Sync**:
   - Step 3 defaults to `rsync -a --delete --checksum --human-readable --stats` (falling back to `tar` only when `rsync` is unavailable).
   - Unchanged `.next/static/chunks/*`, `public/pdfjs/*`, docs, and untouched source files incur **0 bytes written** on the target SSD while stale chunks are pruned cleanly.
   - `.next/cache`, `.git`, `node_modules`, `.env*`, `tsconfig.tsbuildinfo`, and `.awp-deploy-meta.json` are excluded, and Step 4 verifies `/app/.next/cache` is absent.

## 2. Standard Staging Build & Production Upgrade Workflow

1. **Never spawn `docker run --rm` ephemeral build containers**:
   - Always execute tests, typechecks, and builds inside the existing staging container (`docker exec pi-agent-awp-test ...`), whose `/tmp` is mounted as a `4G tmpfs`.
2. **Batch changes into a single `npm run build`**:
   - Complete all code edits, documentation, SemVer bumps (`package.json`, `enhancements/modules/manifest.json`, `CHANGELOG.md`, `docs/releases/vX.Y.Z.md`), `npm run check:version`, targeted unit tests, and `npx tsc --noEmit` **before** building.
   - Run **only one** production build per release round:
     ```bash
     docker exec -e AWP_WEBPACK_CACHE_DIR=/tmp/awp-webpack-cache pi-agent-awp-test \
       sh -lc 'cd /app && npm run build'
     ```
   - Verify `.next` size stays near ~70 MiB with no `.next/cache` directory on disk.
3. **Verify staging (`30140`), then incrementally sync production (`30141`)**:
   - Restart `pi-agent-awp-test` and confirm `GET http://127.0.0.1:30140/api/health` reports the new version.
   - Sync production using the official script (skipping `--backup-dir` for routine upgrades):
     ```bash
     PI_ALLOW_RESTART=1 sh /volume5/docker2/pi-agent-awp-test/agent-web-plus/scripts/deploy-synology-instance.sh \
       --instance 30141 \
       --src /volume5/docker2/pi-agent-awp-test/agent-web-plus
     ```
   - Check the printed `rsync` stats (`Number of regular files transferred`, `Total transferred file size`, `Literal data`) and the built-in 5-second idle disk-write check (`write_bytes ≈ 0.00 MiB`).

## 3. Periodic Hygiene

- Do not leave stale temporary build directories or `.next/cache` folders inside `/workspace` checkouts; remove obsolete `.next/cache` artifacts after confirming they are not mounted by any running container.
