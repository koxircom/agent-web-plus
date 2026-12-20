"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { validateVersionSync } = require("./check-version-sync.cjs");

function createTempRepo({ pkgVersion, manifestVersion, changelogHeading, createReleaseNote = true }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "awp-ver-sync-"));
  fs.mkdirSync(path.join(dir, "enhancements", "modules"), { recursive: true });
  fs.mkdirSync(path.join(dir, "docs", "releases"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: pkgVersion }), "utf8");
  fs.writeFileSync(
    path.join(dir, "enhancements", "modules", "manifest.json"),
    JSON.stringify({ version: manifestVersion }),
    "utf8",
  );
  fs.writeFileSync(path.join(dir, "CHANGELOG.md"), `# Changelog\n\n${changelogHeading}\n\n- notes\n`, "utf8");
  if (createReleaseNote) {
    fs.writeFileSync(path.join(dir, "docs", "releases", `v${pkgVersion}.md`), `# v${pkgVersion}\n`, "utf8");
  }
  return dir;
}

test("passes when package.json, manifest.json, CHANGELOG.md, and release notes match", () => {
  const dir = createTempRepo({
    pkgVersion: "1.7.3",
    manifestVersion: "1.7.3",
    changelogHeading: "## [1.7.3] - 2026-11-28",
  });
  try {
    const res = validateVersionSync(dir);
    assert.equal(res.status, "passed");
    assert.equal(res.version, "1.7.3");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects mismatched manifest, changelog, or missing release notes", () => {
  const dir1 = createTempRepo({
    pkgVersion: "1.7.3",
    manifestVersion: "1.7.2",
    changelogHeading: "## [1.7.3] - 2026-11-28",
  });
  const dir2 = createTempRepo({
    pkgVersion: "1.7.3",
    manifestVersion: "1.7.3",
    changelogHeading: "## [1.7.2] - 2026-11-28",
  });
  const dir3 = createTempRepo({
    pkgVersion: "1.7.3",
    manifestVersion: "1.7.3",
    changelogHeading: "## [1.7.3] - 2026-11-28",
    createReleaseNote: false,
  });
  try {
    assert.throws(() => validateVersionSync(dir1), /manifest\.json version/);
    assert.throws(() => validateVersionSync(dir2), /CHANGELOG\.md top version/);
    assert.throws(() => validateVersionSync(dir3), /docs\/releases\/v1\.7\.3\.md/);
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
    fs.rmSync(dir3, { recursive: true, force: true });
  }
});
