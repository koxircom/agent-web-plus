import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createJiti } from 'jiti';
import fs from 'node:fs';

const j = createJiti(import.meta.url, { jsx: { runtime: 'automatic' }, tsconfigPaths: true });
const { NewSessionBrandHeader } = await j.import('./NewSessionBrandHeader.tsx');
const { I18nProvider } = await j.import('../hooks/useI18n.tsx');
const componentSource = fs.readFileSync(new URL('./NewSessionBrandHeader.tsx', import.meta.url), 'utf8');
const render = (props = {}) => renderToStaticMarkup(React.createElement(
  I18nProvider,
  { initialLocale: 'zh-CN' },
  React.createElement(NewSessionBrandHeader, {
    appVersion: '1.4.0-rc.4',
    piVersion: '1.3.0',
    updateData: null,
    ...props,
  }),
));

test('Codex shows installed and running versions separately with official links', () => {
  const html = render({ executionEngine: 'codex', connectionId: 'cc_bridge', codexStatus: {
    currentVersion: '0.163.0',
    installedVersion: '0.163.0',
    runningVersion: '0.162.0',
    runtimeStatus: 'running',
    activationState: 'waiting_for_idle',
    activationMessage: '等待当前任务空闲后切换',
    latestVersion: '0.164.0',
    updateAvailable: true,
    releaseUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.164.0',
  } });

  assert.match(html, /data-pi-element="hero-ambient-watermark"/);
  const wordmark = html.match(/<span\b[^>]*data-pi-element="hero-ambient-wordmark"[^>]*>.*?<\/span><\/div>/s)[0];
  assert.equal(wordmark.replace(/<[^>]+>/g, ''), 'AgentWebPlus');
  assert.doesNotMatch(html, /#4F5AE8|#7850E8/);
  assert.match(html, /CLI 已安装/);
  assert.match(html, /data-pi-element="codex-cli-running-version-row"/);
  assert.match(html, /运行中 v0\.162\.0/);
  assert.ok(html.indexOf('data-pi-element="codex-cli-version-row"') < html.indexOf('data-pi-element="codex-cli-running-version-row"'));
  assert.match(html, /v1\.4\.0-rc\.4/);
  assert.match(html, /href="https:\/\/github\.com\/openai\/codex"/);
  assert.match(html, /href="https:\/\/github\.com\/openai\/codex\/releases\/tag\/rust-v0\.164\.0"/);
  assert.match(html, /待任务空闲后切换/);
  assert.doesNotMatch(html, /data-pi-element="pi-version"/);
});

test('unknown Codex versions and runtime states are explicit without a fake Pi version', () => {
  const html = render({ executionEngine: 'codex', connectionId: 'cc_bridge', codexStatus: {
    currentVersion: null,
    installedVersion: null,
    runningVersion: null,
    runtimeStatus: 'unknown',
    activationState: 'manual',
    activationMessage: '运行状态暂不可用',
    latestVersion: null,
    updateAvailable: false,
    releaseUrl: '',
    versionError: '暂不可用',
    updateError: '查询失败',
  } });

  assert.match(html, /CLI 已安装/);
  assert.match(html, /运行状态暂不可用/);
  assert.match(html, /更新检查暂不可用/);
  assert.doesNotMatch(html, /v1\.3\.0/);
  assert.doesNotMatch(html, /等待当前任务空闲后切换/);
});

test('Pi keeps its engine symbol, installed Agent version, and optional Durable version + update link', () => {
  const html = render({
    durableVersion: '1.7.0',
    durableReleaseStatus: {
      installedVersion: '1.7.0',
      sidecarVersion: '1.6.9',
      latestVersion: '1.8.0',
      updateAvailable: true,
      releaseUrl: 'https://www.npmjs.com/package/@earendil-works/pi-durable/v/1.8.0',
    },
  });
  assert.match(html, /data-pi-element="hero-ambient-watermark"/);
  assert.match(html, />Agent<\/span><span[^>]*>Web<\/span><span[^>]*>Plus<\/span>/);
  assert.doesNotMatch(html, /codex-cli-version-row/);
  assert.match(html, /v1\.3\.0/);
  assert.match(html, /data-pi-element="durable-version-row"/);
  assert.match(html, /durable .*v1\.7\.0/);
  assert.match(html, /data-pi-element="durable-latest-release"/);
  assert.match(html, /v1\.8\.0/);
  assert.doesNotMatch(html, /Codex CLI/);
});

test('the native welcome version subtree rejects old enhancement ownership', () => {
  const mod06Url = new URL('../enhancements/modules/06-chat-view-and-tool-cards.js', import.meta.url);
  const source = fs.existsSync(mod06Url) ? fs.readFileSync(mod06Url, 'utf8') : '';
  assert.doesNotMatch(source, /syncStandaloneVersionDom|syncPiAgentUpdateBadge/);
});

test('hero bottom bar aligns with composer top straight edge and yields to keyboard', () => {
  const desktopHtml = render({ isMobile: false, columnEndInset: 0 });
  assert.match(desktopHtml, /data-pi-element="hero-bottom-bar"[^>]*max-width:calc\(var\(--chat-content-max-width, 820px\) \+ 32px\)/);
  assert.match(desktopHtml, /data-pi-element="hero-bottom-bar"[^>]*padding:10px 34px 8px 34px/);
  assert.match(desktopHtml, /data-pi-element="new-session-brand-header"[^>]*flex:1 1 auto;min-height:0/);
  const mobileHtml = render({ isMobile: true });
  assert.match(mobileHtml, /data-pi-element="hero-bottom-bar"[^>]*max-width:calc\(var\(--chat-content-max-width, 820px\) \+ 16px\)/);
  assert.match(mobileHtml, /data-pi-element="hero-bottom-bar"[^>]*padding:8px 26px/);
  assert.match(desktopHtml, /data-pi-element="version-info-col"[^>]*margin-left:auto/);
  assert.match(mobileHtml, /data-pi-element="version-info-col"[^>]*margin-left:auto/);
  const composerCss = fs.readFileSync(new URL('../app/composer.css', import.meta.url), 'utf8');
  assert.match(composerCss, /html\[data-keyboard-open\] \[data-pi-new-session-hero="true"\]\s*\{\s*justify-content:\s*flex-end;\s*padding-top:\s*0;/);
  assert.match(composerCss, /\.pi-new-session-watermark\s*\{\s*display:\s*flex;/);
  assert.match(composerCss, /html\[data-keyboard-open\] \.pi-new-session-watermark\s*\{\s*display:\s*none;/);
});

test('both engines share the unified ambient watermark hero header bottom-aligned with versions', () => {
  for (const executionEngine of ['pi', 'codex', 'acp']) {
    const html = render({ executionEngine });
    assert.match(html, /data-pi-element="hero-ambient-watermark"/);
    assert.match(html, /data-pi-element="hero-ambient-wordmark"/);
    assert.match(html, /data-pi-element="hero-bottom-bar"[^>]*align-items:flex-end;justify-content:space-between/);
    assert.match(html, /display:flex;flex-direction:column;align-items:flex-start/);
    assert.doesNotMatch(html, /#4F5AE8|#7850E8/);
  }
});

test('Codex status polling refreshes visibly and shares one effect-owned request controller', () => {
  assert.match(componentSource, /if \(!active \|\| document\.visibilityState === "hidden" \|\| inFlight\) return/);
  assert.match(componentSource, /setInterval\(\(\) => \{\s*if \(document\.visibilityState === "visible"\) void refreshCodexStatus\(\);\s*\}, 30_000\)/);
  assert.match(componentSource, /addEventListener\("visibilitychange", refreshWhenVisible\)/);
  assert.match(componentSource, /removeEventListener\("visibilitychange", refreshWhenVisible\)/);
  assert.match(componentSource, /controller\.abort\(\)/);
});

test('initial pending state without injected status displays loading indicator instead of unavailable', () => {
  const html = render({ executionEngine: 'codex', connectionId: 'cc_bridge' });
  assert.match(html, /CLI 已安装 <span[^>]*>正在读取<\/span>/);
  assert.match(html, /data-pi-element="codex-cli-running-version"[^>]*>正在读取<\/span>/);
  assert.doesNotMatch(html, /版本暂不可用/);
  assert.doesNotMatch(html, /运行状态暂不可用/);
});

test('fast local-only update query is sent first and preserves real status on subsequent check failure', () => {
  assert.match(componentSource, /fetch\(["`\x27]\/api\/codex-update\?localOnly=1/);
  assert.match(componentSource, /fetch\(["`\x27]\/api\/codex-update(?:\$\{|["`\x27])/);
  assert.match(componentSource, /roundFreshLocal/);
  assert.match(componentSource, /prevInstalled/);
  assert.match(componentSource, /状态读取失败/);
});

test('stale version snapshot on read failure shows last-known version with failure note and never claims running', () => {
  const html = render({ executionEngine: 'codex', connectionId: 'cc_bridge', codexStatus: {
    currentVersion: '0.163.0',
    installedVersion: '0.163.0',
    runningVersion: null,
    runtimeStatus: 'unknown',
    activationState: 'manual',
    activationMessage: '运行状态暂不可用',
    latestVersion: null,
    updateAvailable: false,
    releaseUrl: '',
    versionError: '状态读取失败',
    updateError: 'Codex CLI 更新检查失败',
  } });

  assert.match(html, /CLI 已安装/);
  assert.match(html, /v0\.163\.0（上次读取）/);
  assert.match(html, /状态读取失败/);
  assert.doesNotMatch(html, /运行中/);
  assert.match(html, /更新检查暂不可用/);
});


test('Desktop-managed mode is compact and does not fabricate installed CLI or running state', () => {
  const html = render({ executionEngine: 'codex', connectionId: 'cc_bridge', codexStatus: { runtimeKind: 'windows-desktop', installedVersion:null, runningVersion:null, currentVersion:null, runtimeStatus:'unknown', activationState:'manual', activationMessage:'', latestVersion:null, updateAvailable:false, releaseUrl:'' } });
  assert.match(html, /Codex 桌面托管/);
  assert.doesNotMatch(html, /CLI 已安装|版本暂不可用|运行状态暂不可用/);
});

test('self-reported running-only Codex shows running version with update link and hides unavailable installed row', () => {
  const html = render({
    executionEngine: 'codex',
    connectionId: 'cc_bridge',
    codexStatus: {
      currentVersion: null,
      installedVersion: null,
      runningVersion: '0.171.0',
      runningVersionSource: 'server-initialize',
      runtimeStatus: 'running',
      activationState: 'manual',
      activationMessage: '运行状态暂不可用',
      latestVersion: '0.172.0',
      updateAvailable: true,
      releaseUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.172.0',
      versionError: 'Codex CLI 版本暂不可用',
    },
  });
  assert.match(html, /运行端自报/);
  assert.match(html, /v0\.171\.0/);
  assert.match(html, /href="https:\/\/github\.com\/openai\/codex"/);
  assert.match(html, /href="https:\/\/github\.com\/openai\/codex\/releases\/tag\/rust-v0\.172\.0"/);
  assert.doesNotMatch(html, /版本暂不可用/);
  assert.doesNotMatch(html, /连接端 CLI 已安装/);
});

test('renders one-click Codex upgrade button when canUpgrade is true and hides it when false', () => {
  const switchHtml = render({
    executionEngine: 'codex',
    connectionId: 'cc_bridge',
    codexStatus: {
      currentVersion: '0.172.0',
      installedVersion: '0.172.0',
      runningVersion: '0.171.0',
      runtimeStatus: 'running',
      activationState: 'waiting_for_idle',
      activationMessage: '等待当前任务空闲后切换',
      latestVersion: '0.172.0',
      updateAvailable: false,
      releaseUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.172.0',
      canUpgrade: true,
    },
  });
  assert.match(switchHtml, /data-pi-element="codex-cli-upgrade-button"/);
  assert.match(switchHtml, /切换至 v0\.172\.0/);

  const downloadHtml = render({
    executionEngine: 'codex',
    connectionId: 'cc_bridge',
    codexStatus: {
      currentVersion: '0.172.0',
      installedVersion: '0.172.0',
      runningVersion: '0.172.0',
      runtimeStatus: 'running',
      activationState: 'current',
      activationMessage: '已安装版本与运行中版本一致',
      latestVersion: '0.173.0',
      updateAvailable: true,
      releaseUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.173.0',
      canUpgrade: true,
    },
  });
  assert.match(downloadHtml, /data-pi-element="codex-cli-upgrade-button"/);
  assert.match(downloadHtml, /升级到 v0\.173\.0/);

  const readonlyHtml = render({
    executionEngine: 'codex',
    connectionId: 'cc_bridge',
    codexStatus: {
      currentVersion: '0.171.0',
      installedVersion: '0.171.0',
      runningVersion: '0.171.0',
      runtimeStatus: 'running',
      activationState: 'current',
      activationMessage: '当前 CLI 版本已生效',
      latestVersion: '0.172.0',
      updateAvailable: true,
      releaseUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.172.0',
      canUpgrade: false,
    },
  });
  assert.doesNotMatch(readonlyHtml, /codex-cli-upgrade-button/);
});

test('Antigravity (acp) shows agy CLI version without Pi/Durable and aligns versions vertically bottom-right', () => {
  const html = render({
    executionEngine: 'acp',
    acpStatus: { installed: true, version: '1.5.30', enabled: true },
  });
  assert.match(html, /data-pi-element="version-info-col"[^>]*flex-direction:column;align-items:flex-end/);
  assert.match(html, /data-pi-element="web-version-row"/);
  assert.match(html, /data-pi-element="agy-cli-version-row"/);
  assert.match(html, /agy .*v1\.5\.30/);
  assert.doesNotMatch(html, /data-pi-element="pi-version"/);
  assert.doesNotMatch(html, /data-pi-element="durable-version"/);
  assert.doesNotMatch(html, /codex-cli-version/);

  const missingHtml = render({
    executionEngine: 'acp',
    acpStatus: { installed: false, version: null, enabled: true },
  });
  assert.match(missingHtml, /agy .*未安装/);

  const loadingHtml = render({ executionEngine: 'acp' });
  assert.match(loadingHtml, /agy .*正在读取/);
});


test('missing Codex or agy CLI surfaces one-click install button cleanly', () => {
  const codexMissingHtml = render({
    executionEngine: 'codex',
    connectionId: 'cc_bridge',
    codexStatus: {
      currentVersion: null,
      installedVersion: null,
      runningVersion: null,
      runtimeStatus: 'stopped',
      activationState: 'manual',
      activationMessage: '运行状态暂不可用',
      canUpgrade: true,
      latestVersion: '0.177.4',
      updateAvailable: true,
      releaseUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.177.4',
    },
  });
  assert.match(codexMissingHtml, /连接端 CLI .*未安装/);
  assert.match(codexMissingHtml, /data-pi-element="codex-cli-install-button"/);
  assert.match(codexMissingHtml, /一键安装/);

  const acpMissingHtml = render({
    executionEngine: 'acp',
    acpStatus: {
      installed: false,
      binaryPath: '/root/.pi/agent/bin/agy',
      installedVersion: null,
      latestVersion: '1.5.30',
      updateAvailable: false,
      releaseUrl: 'https://antigravity.google/docs/get-started',
      platformSupported: true,
      platform: 'linux_amd64',
      canManage: true,
    },
  });
  assert.match(acpMissingHtml, /agy .*未安装/);
  assert.match(acpMissingHtml, /data-pi-element="agy-cli-install-button"/);
  assert.match(acpMissingHtml, /一键安装/);
});

test('version info column marks only the pending version row as a multi-line bordered pill and restores plain rows after upgrade', () => {
  const pending = render({
    durableVersion: '1.7.0',
    durableReleaseStatus: {
      installedVersion: '1.7.0',
      latestVersion: '1.8.0',
      updateAvailable: true,
      releaseUrl: 'https://www.npmjs.com/package/@earendil-works/pi-durable/v/1.8.0',
    },
  });
  // 只有有更新的 durable 行带胶囊边框，整个版本列不再整体包边框
  assert.doesNotMatch(pending, /data-pi-element="version-info-col"[^>]*data-pi-version-pill/);
  assert.match(pending, /data-pi-element="durable-version-row"[^>]*data-pi-version-pill="true"/);
  assert.match(pending, /data-pi-element="durable-version-row"[^>]*border-radius:14px/);
  assert.match(pending, /data-pi-element="durable-version-row"[^>]*padding:6px 10px/);
  assert.match(pending, /data-pi-element="durable-version-row"[^>]*flex-direction:column/);
  assert.match(pending, /data-pi-version-updates="true"[^>]*flex-direction:row/);
  // 无更新的 web / pi 行保持普通横排文本行
  assert.match(pending, /data-pi-element="web-version-row"[^>]*flex-direction:row/);
  assert.match(pending, /data-pi-element="pi-version-row"[^>]*flex-direction:row/);
  assert.doesNotMatch(pending, /data-pi-element="web-version-row"[^>]*data-pi-version-pill/);
  assert.doesNotMatch(pending, /data-pi-element="pi-version-row"[^>]*data-pi-version-pill/);

  const upgraded = render({
    durableVersion: '1.8.0',
    durableReleaseStatus: {
      installedVersion: '1.8.0',
      latestVersion: '1.8.0',
      updateAvailable: false,
      releaseUrl: 'https://www.npmjs.com/package/@earendil-works/pi-durable/v/1.8.0',
    },
  });
  assert.doesNotMatch(upgraded, /data-pi-version-pill/);
  assert.match(upgraded, /data-pi-element="version-info-col"[^>]*gap:3px/);
  assert.match(upgraded, /data-pi-element="durable-version-row"[^>]*flex-direction:row/);
  assert.doesNotMatch(upgraded, /data-pi-element="durable-latest-release"/);

  const running = render({
    durableVersion: '1.7.0',
    durableReleaseStatus: {
      installedVersion: '1.7.0',
      latestVersion: '1.8.0',
      updateAvailable: true,
      releaseUrl: 'https://www.npmjs.com/package/@earendil-works/pi-durable/v/1.8.0',
      upgradeProgress: {
        target: 'durable',
        state: 'downloading',
        message: '正在下载依赖',
        targetVersion: '1.8.0',
        startedAt: 1000,
        updatedAt: 2000,
        percent: 40,
        completedUnits: 12,
        totalUnits: 30,
        speed: '3.2 包/秒',
        detail: '@earendil-works/pi-durable',
        logs: [],
        error: null,
        result: null,
      },
    },
  });
  assert.match(running, /data-pi-element="durable-version-row"[^>]*data-pi-version-pill="true"/);
  assert.match(running, /下载中 40% · 3\.2 包\/秒/);

  const completed = render({
    durableVersion: '1.8.0',
    durableReleaseStatus: {
      installedVersion: '1.8.0',
      latestVersion: '1.8.0',
      updateAvailable: false,
      upgradeProgress: {
        target: 'durable',
        state: 'completed',
        message: '已升级至 v1.8.0',
        targetVersion: '1.8.0',
        startedAt: 1000,
        updatedAt: 2000,
        percent: 100,
        completedUnits: 30,
        totalUnits: 30,
        speed: null,
        detail: null,
        logs: [],
        error: null,
        result: null,
      },
    },
  });
  assert.doesNotMatch(completed, /data-pi-version-pill/);
});

test('web version becomes a one-click upgrade trigger when GitHub has a newer installable release', () => {
  const updatable = render({
    appVersion: '1.53.23',
    updateData: {
      currentVersion: '1.53.23',
      latestVersion: '1.53.24',
      updateAvailable: true,
      releaseUrl: 'https://github.com/koxircom/agent-web-plus/releases/tag/v1.53.24',
      canUpgrade: true,
      canManage: true,
    },
  });
  assert.match(updatable, /<button[^>]*data-pi-element="web-version"[^>]*data-pi-upgrade-trigger="true"/);
  assert.match(updatable, /data-pi-element="web-upgrade-button"/);
  assert.match(updatable, /升级到 v1\.53\.24/);
  assert.doesNotMatch(updatable, /<a[^>]*data-pi-element="web-version"/);

  const blocked = render({
    appVersion: '1.53.23',
    updateData: {
      currentVersion: '1.53.23',
      latestVersion: '1.53.24',
      updateAvailable: true,
      releaseUrl: 'https://github.com/koxircom/agent-web-plus/releases/tag/v1.53.24',
      canUpgrade: false,
      canManage: true,
      upgradeBlockedReason: '应用安装目录无写入权限，无法自动更新',
    },
  });
  assert.match(blocked, /<a[^>]*data-pi-element="web-version"/);
  assert.doesNotMatch(blocked, /data-pi-upgrade-trigger/);

  const noUpdate = render({
    appVersion: '1.53.23',
    updateData: {
      currentVersion: '1.53.23',
      latestVersion: '1.53.23',
      updateAvailable: false,
      releaseUrl: '',
      canUpgrade: true,
      canManage: true,
    },
  });
  assert.match(noUpdate, /<a[^>]*data-pi-element="web-version"/);
});
