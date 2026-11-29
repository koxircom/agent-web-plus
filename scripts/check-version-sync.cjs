#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const CHANGELOG_HEADING_RE = /^##\s+(?:\[?v?([^\]\s]+)\]?)/m;

function validateVersionSync(root = path.resolve(__dirname, "..")) {
  const pkgPath = path.join(root, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const version = typeof pkg.version === "string" ? pkg.version.trim() : "";
  if (!SEMVER_RE.test(version)) {
    throw new Error(`package.json version "${version}" is not valid SemVer`);
  }

  const errors = [];
  const checked = ["package.json"];

  const manifestPath = path.join(root, "enhancements", "modules", "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    errors.push("missing enhancements/modules/manifest.json");
  } else {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    checked.push("enhancements/modules/manifest.json");
    if (manifest.version !== version) {
      errors.push(`enhancements/modules/manifest.json version (${manifest.version}) !== package.json (${version})`);
    }
  }

  const changelogPath = path.join(root, "CHANGELOG.md");
  if (!fs.existsSync(changelogPath)) {
    errors.push("missing CHANGELOG.md");
  } else {
    const changelog = fs.readFileSync(changelogPath, "utf8");
    const match = changelog.match(CHANGELOG_HEADING_RE);
    checked.push("CHANGELOG.md");
    if (!match || match[1] !== version) {
      errors.push(`CHANGELOG.md top version (${match ? match[1] : "none"}) !== package.json (${version})`);
    }
  }

  const releaseNoteRel = path.join("docs", "releases", `v${version}.md`).replace(/\\/g, "/");
  const releaseNotePath = path.join(root, releaseNoteRel);
  if (!fs.existsSync(releaseNotePath)) {
    errors.push(`missing ${releaseNoteRel}`);
  } else {
    checked.push(releaseNoteRel);
  }

  if (errors.length > 0) {
    throw new Error(`Version sync check failed: ${errors.join("; ")}`);
  }

  return { status: "passed", version, checked };
}

module.exports = { validateVersionSync };

if (require.main === module) {
  try {
    console.log(JSON.stringify(validateVersionSync()));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
