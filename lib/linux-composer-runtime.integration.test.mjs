import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createJiti } from 'jiti';
import { fauxProvider } from '@earendil-works/pi-ai';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { linuxComposerFactory, preferLinuxComposerRuntime, AWP_LINUX_COMPOSER_PATH } = await jiti.import('./linux-composer-runtime.ts');
const { AgentSessionWrapper } = await jiti.import('./rpc-manager.ts');

test('real SDK loads the recognized bundled owner and keeps unknown user extensions', async t => {
  const outputRoot = process.env.AWP_TEST_TMP_ROOT || path.join(process.cwd(), 'tmp');
  await mkdir(outputRoot, { recursive: true });
  const agentDir = await mkdtemp(path.join(outputRoot, 'awp-composer-sdk-'));
  t.after(() => rm(agentDir, { recursive: true }));
  const extensions = path.join(agentDir, 'extensions');
  await mkdir(extensions);
  const canonical = path.join(extensions, 'composer-modes.ts');
  const source = 'export default function(pi) { pi.registerCommand("composer-goal", {description:"legacy fixture", handler: async () => {}}); }';
  await writeFile(canonical, source);
  const digest = createHash('sha256').update(source).digest('hex');
  const settings = SettingsManager.inMemory();
  const makeLoader = knownDigests => new DefaultResourceLoader({
    cwd: process.cwd(), agentDir, settingsManager: settings,
    extensionFactories: linuxComposerFactory('linux'),
    extensionsOverride: base => preferLinuxComposerRuntime(base, agentDir, 'linux', { knownDigests }),
    noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  const unrecognized = makeLoader(new Set());
  await unrecognized.reload();
  assert.ok(unrecognized.getExtensions().extensions.some(extension => extension.path === canonical));
  assert.ok(!unrecognized.getExtensions().extensions.some(extension => extension.path === AWP_LINUX_COMPOSER_PATH));

  const loader = makeLoader(new Set([digest]));
  await loader.reload();
  const loaded = loader.getExtensions();
  assert.deepEqual(loaded.errors, []);
  assert.ok(loaded.extensions.some(extension => extension.path === AWP_LINUX_COMPOSER_PATH));
  assert.ok(!loaded.extensions.some(extension => extension.path === canonical));
  const faux = fauxProvider({ models: [{ id: 'fixture' }] });
  const modelRuntime = await ModelRuntime.create({ authPath: path.join(agentDir, 'auth.json'), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const { session } = await createAgentSession({ cwd: process.cwd(), agentDir, model: faux.getModel('fixture'), modelRuntime,
    sessionManager: SessionManager.inMemory(process.cwd()), settingsManager: settings, resourceLoader: loader });
  const wrapper = new AgentSessionWrapper(session);
  wrapper.beginExtensionBinding();
  await wrapper.waitUntilReady();
  t.after(() => wrapper.destroy());
  const runner = session.extensionRunner;
  await runner.getCommand('composer-mode').handler('goal synthetic objective', runner.createCommandContext());
  const cleared = await wrapper.send({ type: 'composer_goal_action', action: 'delete', expected: { objective: 'synthetic objective' } });
  const status = JSON.parse(cleared.extensionStatuses[0].text);
  assert.equal(status.mode, 'normal');
  assert.equal(status.goal, undefined);
});
