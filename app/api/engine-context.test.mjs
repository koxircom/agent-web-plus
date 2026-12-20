import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { createJiti } from 'jiti';
import { resolveExecutionEngine } from '../../lib/execution-engine-context.ts';

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { '@': process.cwd() } });
const { decodeCodexSessionId } = await jiti.import('../../lib/codex-connection-session-id.ts');
class CodexBridgeError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

function extract(file, name) {
  const text = readFileSync(new URL(file, import.meta.url), 'utf8');
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const node = ast.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === name);
  assert(node);
  const src = node.getText(ast)
    .replace('export async function', 'async function')
    .replace('(await import("@/lib/execution-engines/codex-engine")).codexModels', 'codexFixture.models')
    .replace('(await import("@/lib/execution-engines/codex-engine")).codexProjects', 'codexFixture.projects');
  return ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText + '\n' + name;
}

const models = extract('./models/route.ts', 'GET');
const directory = extract('./default-cwd/route.ts', 'POST');

for (const engine of ['pi', 'codex']) {
  for (const fallback of ['pi', 'codex']) {
    test(`${engine} models/default directory stay on the explicit host with default ${fallback}`, async () => {
      const calls = [];
      const context = {
        resolveExecutionEngine,
        decodeCodexSessionId,
        CodexBridgeError,
        URL,
        Error,
        String,
        Response,
        NextResponse: Response,
        readExecutionEngineSettings: async () => ({ defaultEngine: fallback }),
        isNativeCodexPreferred: async () => false,
        codexFixture: { models: async () => ({ engine: 'codex' }), projects: async () => [{ cwd: '/codex-fixture' }] },
        process: { cwd: () => '/pi-fixture' },
        resolve: (v) => v,
        stat: async () => ({ isDirectory: () => true }),
        getAllowedFileRoots: async () => [],
        getAllowedFileRootsForRequest: async () => [],
        isExistingFilePathAllowed: () => true,
        loadModelsWithCache: (_cwd, fn) => fn(),
        loadModels: async () => ({ engine: 'pi' }),
        defaultCwdPath: () => '/pi-fixture',
        resolveRequestWebUser: () => null,
        getMemberWhitelistRoots: () => new Set(),
        mkdirSync: (...args) => calls.push(args),
        allowFileRoot: () => {},
      };
      const get = vm.runInNewContext(models, context);
      const post = vm.runInNewContext(directory, context);
      assert.equal((await (await get(new Request('http://localhost/api/models?engine=' + engine))).json()).engine, engine);
      assert.equal((await (await post(new Request('http://localhost/api/default-cwd?engine=' + engine))).json()).cwd, engine === 'pi' ? '/pi-fixture' : '/codex-fixture');
      assert.equal(calls.length, engine === 'pi' ? 1 : 0);
      for (const sessionId of ['pi-session', 'codex:00000000-0000-4000-8000-000000000001']) {
        assert.equal((await (await get(new Request('http://localhost/api/models?engine=' + engine + '&sessionId=' + sessionId))).json()).engine, sessionId.startsWith('codex:') ? 'codex' : 'pi');
      }
      assert.equal((await get(new Request('http://localhost/api/models?engine=bad'))).status, 400);
      assert.equal((await post(new Request('http://localhost/api/default-cwd?engine=bad'))).status, 400);
    });
  }
}
