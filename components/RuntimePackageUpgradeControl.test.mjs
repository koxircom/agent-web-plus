import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { RuntimePackageUpgradeControl } = await jiti.import("./RuntimePackageUpgradeControl.tsx");

test("RuntimePackageUpgradeControl compact renders upgrade button only when admin, updateAvailable, and canUpgrade", () => {
  for (const [target, attr] of [
    ["app", "web-upgrade-button"],
    ["pi", "pi-upgrade-button"],
    ["durable", "durable-upgrade-button"],
  ]) {
    const htmlUpgradable = renderToStaticMarkup(
      React.createElement(RuntimePackageUpgradeControl, {
        target,
        variant: "compact",
        status: {
          currentVersion: "1.0.0",
          installedVersion: "1.0.0",
          latestVersion: "1.2.0",
          updateAvailable: true,
          canUpgrade: true,
          canManage: true,
        },
      }),
    );
    assert.match(htmlUpgradable, new RegExp(`data-pi-element="${attr}"`));
    assert.match(htmlUpgradable, /升级到 v1\.2\.0/);

    const htmlBlocked = renderToStaticMarkup(
      React.createElement(RuntimePackageUpgradeControl, {
        target,
        variant: "compact",
        status: {
          currentVersion: "1.0.0",
          installedVersion: "1.0.0",
          latestVersion: "1.2.0",
          updateAvailable: true,
          canUpgrade: false,
          canManage: true,
        },
      }),
    );
    assert.equal(htmlBlocked, "");

    const htmlMember = renderToStaticMarkup(
      React.createElement(RuntimePackageUpgradeControl, {
        target,
        variant: "compact",
        status: {
          currentVersion: "1.0.0",
          installedVersion: "1.0.0",
          latestVersion: "1.2.0",
          updateAvailable: true,
          canUpgrade: true,
          canManage: false,
        },
      }),
    );
    assert.equal(htmlMember, "");
  }
});

test("RuntimePackageUpgradeControl inline renders check button and one-click upgrade button or blocked reason", () => {
  const inlineUpgradable = renderToStaticMarkup(
    React.createElement(RuntimePackageUpgradeControl, {
      target: "pi",
      variant: "inline",
      status: {
        installedVersion: "1.10.0",
        latestVersion: "1.11.0",
        updateAvailable: true,
        canUpgrade: true,
        canManage: true,
      },
    }),
  );
  assert.match(inlineUpgradable, /一键升级至 v1\.11\.0/);
  assert.match(inlineUpgradable, /检查 Pi 更新/);

  const inlineBlocked = renderToStaticMarkup(
    React.createElement(RuntimePackageUpgradeControl, {
      target: "app",
      variant: "inline",
      status: {
        currentVersion: "1.36.0",
        latestVersion: "1.37.2",
        updateAvailable: true,
        canUpgrade: false,
        canManage: true,
        upgradeBlockedReason: "无 Git 仓库",
      },
    }),
  );
  assert.doesNotMatch(inlineBlocked, /一键升级至/);
  assert.match(inlineBlocked, /无 Git 仓库/);
  assert.match(inlineBlocked, /检查 AWP 更新/);
});
