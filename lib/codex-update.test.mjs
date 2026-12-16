import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { isNewerReleaseVersion } from './release-version.ts';

const source = fs.readFileSync(new URL('./codex-update.ts', import.meta.url), 'utf8');
const file = ts.createSourceFile('update.ts', source, ts.ScriptTarget.Latest, true);
const declarations = file.statements
  .filter(n => (ts.isFunctionDeclaration(n) || ts.isVariableStatement(n)) && (!n.declarationList || !n.declarationList.declarations.some(d => d.name.text === 'latest')))
  .map(n => n.getText(file).replace(/^export\s+/, ''))
  .join('\n');
const js = ts.transpileModule(`(function() {\n${declarations}\nreturn getCodexCliReleaseStatus;\n})()`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText.replace(/;\s*$/, '');
const run = (bridge, release, options) => new Function(
  'codexBridgeJson',
  'latest',
  'VERSION',
  'isNewerReleaseVersion',
  `return (${js})`,
)(bridge, release, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, isNewerReleaseVersion)(options);

test('installed and running CLI versions stay distinct; release comparison uses installed version', async () => {
  const result = await run(async path => {
    assert.equal(path, '/api/projects?includeVersion=1');
    return {
      codexCliVersion: '0.163.0',
      codexCliInstalledVersion: '0.163.0',
      codexCliRunningVersion: '0.162.0',
      codexCliRuntimeStatus: 'running',
      codexCliActivationState: 'waiting_for_idle',
      codexCliActivationMessage: '等待当前任务空闲后切换',
    };
  }, async () => ({ latestVersion: '0.163.0', releaseUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.163.0' }));

  assert.equal(result.installedVersion, '0.163.0');
  assert.equal(result.currentVersion, '0.163.0');
  assert.equal(result.runningVersion, '0.162.0');
  assert.equal(result.runtimeStatus, 'running');
  assert.equal(result.activationState, 'waiting_for_idle');
  assert.equal(result.activationMessage, '等待当前任务空闲后切换');
  assert.equal(result.updateAvailable, false);
});

test('unknown runtime version remains null and does not affect installed-version update checks', async () => {
  const result = await run(async () => ({
    codexCliInstalledVersion: '0.163.0',
    codexCliRunningVersion: 'not-a-version',
    codexCliRuntimeStatus: 'unknown',
    codexCliActivationState: 'manual',
    codexCliActivationMessage: '运行状态暂不可用',
  }), async () => ({ latestVersion: '0.164.0', releaseUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.164.0' }));

  assert.equal(result.installedVersion, '0.163.0');
  assert.equal(result.runningVersion, null);
  assert.equal(result.runtimeStatus, 'unknown');
  assert.equal(result.updateAvailable, true);
});

test('same installed and latest versions do not offer an update', async () => {
  const result = await run(async () => ({
    codexCliInstalledVersion: '0.163.0',
    codexCliRuntimeStatus: 'stopped',
  }), async () => ({ latestVersion: '0.163.0', releaseUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.163.0' }));

  assert.equal(result.updateAvailable, false);
});

test('legacy connector falls back to codexCliVersion without fabricating a running version', async () => {
  const result = await run(async () => ({ codexCliVersion: '0.162.1' }), async () => ({
    latestVersion: '0.163.0',
    releaseUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.163.0',
  }));

  assert.equal(result.installedVersion, '0.162.1');
  assert.equal(result.currentVersion, '0.162.1');
  assert.equal(result.runningVersion, null);
  assert.equal(result.runtimeStatus, 'unknown');
  assert.equal(result.activationState, 'manual');
  assert.equal(result.updateAvailable, true);
});

test('release failure preserves the installed CLI version and does not claim it is up to date', async () => {
  const result = await run(async () => ({ codexCliInstalledVersion: '0.162.1' }), async () => ({ latestVersion: null, releaseUrl: null }));

  assert.equal(result.installedVersion, '0.162.1');
  assert.equal(result.currentVersion, '0.162.1');
  assert.equal(result.updateAvailable, false);
  assert(result.updateError);
});

test('gateway failure leaves CLI versions unknown and never offers a blind upgrade', async () => {
  const result = await run(async () => { throw new Error('gateway unavailable'); }, async () => ({
    latestVersion: '0.163.0',
    releaseUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.163.0',
  }));

  assert.equal(result.installedVersion, null);
  assert.equal(result.currentVersion, null);
  assert.equal(result.runningVersion, null);
  assert.equal(result.runtimeStatus, 'unknown');
  assert.equal(result.updateAvailable, false);
  assert(result.versionError);
});

test('localOnly=true reads connector CLI state without calling GitHub release checker', async () => {
  let bridgeCalled = false;
  let githubCalled = false;
  const result = await run(
    async (path) => {
      assert.equal(path, '/api/projects?includeVersion=1');
      bridgeCalled = true;
      return {
        codexCliInstalledVersion: '0.163.0',
        codexCliRunningVersion: '0.163.0',
        codexCliRuntimeStatus: 'running',
        codexCliActivationState: 'current',
        codexCliActivationMessage: '当前 CLI 版本已生效',
      };
    },
    async () => {
      githubCalled = true;
      return { latestVersion: '0.164.0', releaseUrl: 'https://example.com' };
    },
    { localOnly: true },
  );

  assert.equal(bridgeCalled, true);
  assert.equal(githubCalled, false, 'GitHub release checker must not be called when localOnly=true');
  assert.equal(result.installedVersion, '0.163.0');
  assert.equal(result.currentVersion, '0.163.0');
  assert.equal(result.runningVersion, '0.163.0');
  assert.equal(result.runtimeStatus, 'running');
  assert.equal(result.activationState, 'current');
  assert.equal(result.activationMessage, '当前 CLI 版本已生效');
  assert.equal(result.latestVersion, null);
  assert.equal(result.updateAvailable, false);
  assert.equal(result.releaseUrl, '');
  assert.equal(result.updateError, undefined);
  assert.equal(result.versionError, undefined);
});

test('localOnly=true with bridge failure leaves CLI version unknown and does not call GitHub', async () => {
  let githubCalled = false;
  const result = await run(
    async () => { throw new Error('connector down'); },
    async () => {
      githubCalled = true;
      return { latestVersion: '0.164.0', releaseUrl: 'https://example.com' };
    },
    { localOnly: true },
  );

  assert.equal(githubCalled, false);
  assert.equal(result.installedVersion, null);
  assert.equal(result.currentVersion, null);
  assert.equal(result.runningVersion, null);
  assert.equal(result.runtimeStatus, 'unknown');
  assert.equal(result.updateAvailable, false);
  assert.equal(result.versionError, 'Codex CLI 版本暂不可用');
  assert.equal(result.updateError, undefined);
});


for (const localOnly of [true, false]) test(`Windows Desktop reports its management mode without inventing CLI status (${localOnly})`, async () => {
  const result = await run(async () => ({ compatibility: { protocol: 'agent-web-codex-windows-desktop', platform: 'win32' } }), async () => { throw new Error('Must not check CLI updates for Desktop'); }, {localOnly});
  assert.equal(result.runtimeKind, 'windows-desktop');
  assert.equal(result.runtimeStatus, 'unknown');
  assert.equal(result.installedVersion, null);
  assert.equal(result.versionError, undefined);
  assert.equal(result.updateAvailable, false);
});
test('platform alone does not conceal a failed CLI status read', async () => {
  const result = await run(async () => ({ compatibility: { platform: 'win32', protocol: 'other' } }), async () => ({}), {localOnly:true});
  assert.equal(result.runtimeKind, undefined);
  assert.ok(result.versionError);
});

test('explicit connection is forwarded without falling back to legacy', async () => {
  const id = 'cc_11111111-1111-4111-8111-111111111111';
  const result = await run(async (path, body, options) => {
    assert.equal(path, '/api/projects?includeVersion=1');
    assert.equal(body, undefined);
    assert.deepEqual(options, { connectionId: id });
    return { codexCliInstalledVersion: '0.171.0' };
  }, async () => { throw new Error('unexpected release check'); }, { localOnly: true, connectionId: id });
  assert.equal(result.installedVersion, '0.171.0');
});

test('native self-report remains visible even when installed version is unavailable', async () => {
  const result = await run(async () => ({ codexCliInstalledVersion:null, codexCliRunningVersion:'0.171.0',
    codexCliRunningVersionSource:'server-initialize', codexCliRuntimeStatus:'running' }),
  async () => { throw new Error('unexpected release check'); }, {localOnly:true,connectionId:'legacy'});
  assert.equal(result.installedVersion,null);
  assert.equal(result.runningVersion,'0.171.0');
  assert.equal(result.runningVersionSource,'server-initialize');
  assert.ok(result.versionError);
});

test('full check still surfaces updateAvailable against self-reported running version when installed version is unavailable', async () => {
  const result = await run(
    async () => ({
      codexCliInstalledVersion: null,
      codexCliRunningVersion: '0.171.0',
      codexCliRunningVersionSource: 'server-initialize',
      codexCliRuntimeStatus: 'running',
    }),
    async () => ({
      latestVersion: '0.172.0',
      releaseUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.172.0',
    }),
    { connectionId: 'legacy' },
  );
  assert.equal(result.installedVersion, null);
  assert.equal(result.runningVersion, '0.171.0');
  assert.equal(result.updateAvailable, true);
  assert.equal(result.latestVersion, '0.172.0');
});

test('upgrade capability and progress fields propagate when present', async () => {
  const result = await run(async () => ({
    codexCliInstalledVersion: '0.172.0',
    codexCliRunningVersion: '0.171.0',
    codexCliRuntimeStatus: 'running',
    codexCliActivationState: 'waiting_for_idle',
    codexCliActivationMessage: '等待当前任务空闲后切换',
    codexCliCanUpgrade: true,
    codexCliUpgradeState: 'restarting',
    codexCliUpgradeMessage: '正在平滑切换 Codex 运行端至 v0.172.0…',
    codexCliUpgradeTargetVersion: '0.172.0',
  }), async () => ({
    latestVersion: '0.172.0',
    releaseUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.172.0',
  }));

  assert.equal(result.canUpgrade, true);
  assert.equal(result.upgradeState, 'restarting');
  assert.equal(result.upgradeMessage, '正在平滑切换 Codex 运行端至 v0.172.0…');
  assert.equal(result.upgradeTargetVersion, '0.172.0');
});

test('/api/codex-update route exports POST handler validating connectionId and no-store', () => {
  const routeSource = fs.readFileSync(new URL('../app/api/codex-update/route.ts', import.meta.url), 'utf8');
  assert.match(routeSource, /export async function POST\(request: Request\)/);
  assert.match(routeSource, /triggerCodexCliUpgrade/);
  assert.match(routeSource, /"Cache-Control": "no-store"/);
});


test('missing Codex CLI with canUpgrade=true reports updateAvailable=true without false versionError', async () => {
  const result = await run(async () => ({
    codexCliInstalledVersion: null,
    codexCliRunningVersion: null,
    codexCliRuntimeStatus: 'stopped',
    codexCliActivationState: 'manual',
    codexCliCanUpgrade: true,
  }), async () => ({
    latestVersion: '0.177.4',
    releaseUrl: 'https://github.com/openai/codex/releases/tag/rust-v0.177.4',
  }));

  assert.equal(result.installedVersion, null);
  assert.equal(result.canUpgrade, true);
  assert.equal(result.updateAvailable, true);
  assert.equal(result.versionError, undefined);
});
