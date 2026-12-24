import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const {
  RuntimePackageUpgradeControl,
  formatRuntimeCompactProgressLabel,
  formatRuntimeProgressDetail,
  isRuntimeUpgradeInProgress,
} = await jiti.import("./RuntimePackageUpgradeControl.tsx");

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

test("RuntimePackageUpgradeControl compact renders live progress and error retry states", () => {
  const baseProgress = {
    target: "pi",
    state: "downloading",
    message: "正在下载依赖（已获取 12 个包 / 共 30 个）",
    targetVersion: "1.11.0",
    startedAt: 1000,
    updatedAt: 2000,
    percent: 40,
    completedUnits: 12,
    totalUnits: 30,
    speed: "3.2 包/秒",
    detail: "@earendil-works/pi-coding-agent",
    logs: ["npm warn deprecated example"],
    error: null,
    result: null,
  };
  const htmlProgress = renderToStaticMarkup(
    React.createElement(RuntimePackageUpgradeControl, {
      target: "pi",
      variant: "compact",
      status: {
        installedVersion: "1.10.0",
        latestVersion: "1.11.0",
        updateAvailable: true,
        canUpgrade: true,
        canManage: true,
        upgradeProgress: baseProgress,
      },
    }),
  );
  assert.match(htmlProgress, /data-pi-element="pi-upgrade-button"/);
  // 可见按钮文案直接显示实时速度（不再只藏在 title 中）
  assert.match(htmlProgress, /下载中 40% · 3\.2 包\/秒/);
  assert.match(htmlProgress, /3\.2 包\/秒/);

  const htmlError = renderToStaticMarkup(
    React.createElement(RuntimePackageUpgradeControl, {
      target: "durable",
      variant: "compact",
      status: {
        installedVersion: "1.10.0",
        latestVersion: "1.11.0",
        updateAvailable: true,
        canUpgrade: true,
        canManage: true,
        upgradeProgress: {
          ...baseProgress,
          target: "durable",
          state: "error",
          message: "当前有正在运行的会话或后台任务",
          error: "当前有正在运行的会话或后台任务，请等待任务空闲或中止后再执行升级",
        },
      },
    }),
  );
  assert.match(htmlError, /升级失败·重试/);
  assert.match(htmlError, /当前有正在运行的会话或后台任务/);
});

test("formatRuntimeCompactProgressLabel and detail cover phases, speed, and logs", () => {
  assert.equal(formatRuntimeCompactProgressLabel(null), "升级中…");
  assert.equal(formatRuntimeCompactProgressLabel({ state: "preparing" }), "准备中…");
  assert.equal(formatRuntimeCompactProgressLabel({ state: "downloading", percent: 40 }), "下载中 40%");
  assert.equal(formatRuntimeCompactProgressLabel({ state: "building", percent: 88 }), "构建中 88%");
  assert.equal(formatRuntimeCompactProgressLabel({ state: "restarting" }), "重启中…");
  assert.equal(formatRuntimeCompactProgressLabel({ state: "error" }), "升级失败·重试");
  assert.equal(
    formatRuntimeCompactProgressLabel({ state: "downloading", percent: 40, speed: "3.2 包/秒" }),
    "下载中 40% · 3.2 包/秒",
  );
  assert.equal(
    formatRuntimeCompactProgressLabel({ state: "resolving", speed: "2.1 请求/秒" }),
    "检查版本… · 2.1 请求/秒",
  );
  assert.equal(
    formatRuntimeCompactProgressLabel({ state: "building", percent: 88, startedAt: 1000 }, 131000),
    "构建中 88% · 已用 2m10s",
  );
  assert.equal(isRuntimeUpgradeInProgress({ state: "downloading" }), true);
  assert.equal(isRuntimeUpgradeInProgress({ state: "completed" }), false);
  const detail = formatRuntimeProgressDetail(
    {
      state: "downloading",
      message: "正在下载依赖",
      speed: "3.2 包/秒",
      detail: "@earendil-works/pi-coding-agent",
      startedAt: 1000,
      logs: ["last log line"],
    },
    5000,
  );
  assert.match(detail, /正在下载依赖/);
  assert.match(detail, /3\.2 包\/秒/);
  assert.match(detail, /当前：@earendil-works\/pi-coding-agent/);
  assert.match(detail, /已用时 4s/);
  assert.match(detail, /last log line/);
});

test("RuntimePackageUpgradeControl inline renders progress bar, speed, and log tail", () => {
  const html = renderToStaticMarkup(
    React.createElement(RuntimePackageUpgradeControl, {
      target: "pi",
      variant: "inline",
      status: {
        installedVersion: "1.10.0",
        latestVersion: "1.11.0",
        updateAvailable: true,
        canUpgrade: true,
        canManage: true,
        upgradeProgress: {
          target: "pi",
          state: "downloading",
          message: "正在下载依赖（已获取 12 个包 / 共 30 个）",
          targetVersion: "1.11.0",
          startedAt: 1000,
          updatedAt: 2000,
          percent: 40,
          completedUnits: 12,
          totalUnits: 30,
          speed: "3.2 包/秒",
          detail: "@earendil-works/pi-coding-agent",
          logs: ["npm warn sample log"],
          error: null,
          result: null,
        },
      },
    }),
  );
  assert.match(html, /data-pi-element="pi-upgrade-progress"/);
  assert.match(html, /下载中 40%/);
  assert.match(html, /3\.2 包\/秒/);
  assert.match(html, /npm warn sample log/);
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
