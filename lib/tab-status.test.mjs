import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
const j = createJiti(import.meta.url, { tsconfigPaths: true });
const { deriveNativeTabStatus } = await j.import('./tab-status.ts');
const rows = [
  { id: 'a-running', cwd: '/workspace/A', projectRoot: '/workspace/A', projectKey: '/workspace/A' },
  { id: 'a-waiting', cwd: '/workspace/A', projectRoot: '/workspace/A', projectKey: '/workspace/A' },
  { id: 'b-running', cwd: '/workspace/B', projectRoot: '/workspace/B', projectKey: '/workspace/B' },
];
function packet() {
  return { engine: 'pi', unreadKnown: true, unreadSessionIds: [], catalog: structuredClone(rows), payload: {
    runningSessionIds: ['a-running', 'b-running'],
    statusSnapshot: { version: 1, epoch: 'epoch-1', revision: 7, executions: [
      { sessionId: 'a-running', state: 'running' }, { sessionId: 'a-waiting', state: 'ended' },
      { sessionId: 'b-running', state: 'running' },
    ] },
    interactionState: { version: 1, sessions: [
      { sessionId: 'a-waiting', pendingRequests: [{ id: 'ask-1', method: 'input' }] },
    ] },
    completionReview: { version: 1, available: true, sessions: [] },
  } };
}
const read = (p, cwd='/workspace/A', selected='a-running') => deriveNativeTabStatus(p, 'pi', cwd, selected);

test('running and pending reply remain independent and scoped to the exact project', () => {
  assert.deepEqual(read(packet()), { healthy: true, running: 1, attention: 1, completionReviewKnown: true, completed: 0 });
  assert.deepEqual(read(packet(), '/workspace/B', 'b-running'), { healthy: true, running: 1, attention: 0, completionReviewKnown: true, completed: 0 });
  assert.deepEqual(read(packet(), '/workspace/B', 'a-running'), { healthy: false }, 'mismatched navigation must not report another project');
  assert.deepEqual(read(packet(), '/workspace/a', null), { healthy: false }, 'Unix case changes must not alias');
});
test('missing catalog, unknown execution, inconsistent stamp and malformed requests fail closed', () => {
  let p = packet(); p.catalog = p.catalog.filter(s => s.id !== 'b-running'); assert.deepEqual(read(p), { healthy: false });
  p = packet(); p.payload.runningSessionIds.push('unknown'); assert.deepEqual(read(p), { healthy: false });
  p = packet(); p.payload.statusSnapshot.executions[0].state = 'ended'; assert.deepEqual(read(p), { healthy: false });
  p = packet(); delete p.payload.interactionState; assert.deepEqual(read(p), { healthy: false });
  p = packet(); p.payload.interactionState.sessions[0].pendingRequests[0].method = 'surprise'; assert.deepEqual(read(p), { healthy: false });
  p = packet(); p.catalog.push(p.catalog[0]); assert.deepEqual(read(p), { healthy: false });
  assert.deepEqual(read(null), { healthy: false });
  assert.deepEqual(deriveNativeTabStatus(packet(), 'codex', '/workspace/A', null), { healthy: false });
});
test('a Codex unknown in another known project does not erase this project status', () => {
 const p=packet();p.engine='codex';p.payload.runningSessionIds=['a-running'];p.payload.statusSnapshot.executions.find(e=>e.sessionId==='b-running').state='unknown';
 assert.deepEqual(deriveNativeTabStatus(p,'codex','/workspace/A','a-running'),{healthy:true,running:1,attention:1,completionReviewKnown:true,completed:0});
 p.payload.statusSnapshot.executions.find(e=>e.sessionId==='a-waiting').state='unknown';
 assert.deepEqual(deriveNativeTabStatus(p,'codex','/workspace/A','a-running'),{healthy:true,running:1,attention:1,completionReviewKnown:true,completed:0}, 'unknown sibling cannot hide confirmed activity');
 p.payload.runningSessionIds=[];p.payload.statusSnapshot.executions.find(e=>e.sessionId==='a-running').state='idle';p.payload.interactionState.sessions=[];
 assert.deepEqual(deriveNativeTabStatus(p,'codex','/workspace/A','a-running'),{healthy:false}, 'unknown sibling must not be reported idle');
 p.unreadSessionIds=['a-running'];
 assert.deepEqual(deriveNativeTabStatus(p,'codex','/workspace/A','a-running'),{healthy:true,running:0,attention:0,completionReviewKnown:true,completed:1}, 'confirmed unread result remains visible');
});

test('Codex registered project includes its managed-worktree sessions before selection', () => {
 const p=packet();p.engine='codex';p.catalog=[
  {id:'work-root',cwd:'/home/user/Work',projectRoot:'/home/user/Work',projectKey:'codex:/home/user/Work',codexWorkspaceKey:'registered-work'},
  {id:'work-tree',cwd:'/home/user/.codex/worktrees/x/repo',projectRoot:'/home/user/.codex/worktrees/x/repo',projectKey:'codex:/home/user/.codex/worktrees/x/repo',codexWorkspaceKey:'registered-work'},
  {id:'odoo',cwd:'/home/user/odoo',projectRoot:'/home/user/odoo',projectKey:'codex:/home/user/odoo',codexWorkspaceKey:'registered-odoo'},
 ];
 p.codexSelection={cwd:'/home/user/Work',key:'registered-work'};
 p.payload.runningSessionIds=['work-tree'];p.payload.statusSnapshot.executions=[{sessionId:'work-root',state:'unknown'},{sessionId:'work-tree',state:'running'},{sessionId:'odoo',state:'unknown'}];p.payload.interactionState.sessions=[];
 assert.deepEqual(deriveNativeTabStatus(p,'codex','/home/user/Work',null),{healthy:true,running:1,attention:0,completionReviewKnown:true,completed:0});
 assert.deepEqual(deriveNativeTabStatus(p,'codex','/home/user/odoo',null),{healthy:false},'stale project selection cannot be reused');
 assert.deepEqual(deriveNativeTabStatus(p,'codex','/home/user/Work','odoo'),{healthy:false},'a selected session from another project cannot be attributed here');
 p.unreadSessionIds=['work-tree'];assert.equal(deriveNativeTabStatus(p,'codex','/home/user/Work',null).completed,1);
 p.codexSelection.key=null;assert.deepEqual(deriveNativeTabStatus(p,'codex','/home/user/Work',null),{healthy:false},'an unresolved registered project is not guessed');
});

test('an ended run or unread-looking metadata never fabricates human acceptance', () => {
  const p = packet(); p.payload.runningSessionIds = []; p.payload.statusSnapshot.executions = [
    { sessionId: 'a-running', state: 'ended', unread: true },
  ]; p.payload.interactionState.sessions = [];
  assert.deepEqual(read(p), { healthy: true, running: 0, attention: 0, completionReviewKnown: true, completed: 0 });
});
test('empty active catalog can report idle only with a complete authoritative empty snapshot', () => {
  const p = packet(); p.catalog = []; p.payload.runningSessionIds = [];
  p.payload.statusSnapshot.executions = []; p.payload.interactionState.sessions = [];
  assert.deepEqual(read(p, '/new/project', null), { healthy: true, running: 0, attention: 0, completionReviewKnown: true, completed: 0 });
  p.payload.runningSessionIds = ['orphan']; p.payload.statusSnapshot.executions = [{ sessionId: 'orphan', state: 'running' }];
  assert.deepEqual(read(p, '/new/project', null), { healthy: false });
});
test('known Windows project keys compare paths without aliasing project identities', () => {
  const p = packet(); p.catalog = [{ id: 'w', cwd: 'C:\\Repo', projectRoot: 'C:\\Repo', projectKey: 'c:/repo' }];
  p.payload.runningSessionIds = ['w']; p.payload.statusSnapshot.executions = [{ sessionId: 'w', state: 'running' }]; p.payload.interactionState.sessions = [];
  assert.deepEqual(read(p, 'c:/REPO', 'w'), { healthy: true, running: 1, attention: 0, completionReviewKnown: true, completed: 0 });
});
test('white dot is exactly the hydrated project unread set, never legacy completion receipts', () => {
 const p=packet();p.payload.completionReview.sessions=[{sessionId:'a-waiting',pendingTurnIds:['old-ledger-turn']}];
 assert.equal(read(p).completed,0,'old pending does not resurrect an already-read dot');
 p.unreadSessionIds=['a-waiting','b-running'];assert.equal(read(p).completed,1);assert.equal(read(p,'/workspace/B','b-running').completed,1);
 p.unreadSessionIds=[];assert.equal(read(p).completed,0);
});
test('unhydrated and malformed read state is unknown, not all-read',()=>{
 for(const ids of [undefined,['a-waiting','a-waiting'],[null]]){const p=packet();p.unreadSessionIds=ids;assert.equal(read(p).completionReviewKnown,false);assert.equal(read(p).completed,undefined);}
 const p=packet();p.unreadKnown=false;assert.equal(read(p).completionReviewKnown,false);
});
test('stale deleted unread ids cannot create a dot in another workspace',()=>{const p=packet();p.unreadSessionIds=['deleted-session'];assert.equal(read(p).completed,0);});
test('a newly discovered running session becomes scoped once its catalogue arrives', () => {
  const p = packet();
  p.catalog = p.catalog.filter(row => row.id !== 'a-running');
  assert.deepEqual(read(p), { healthy: false });
  p.catalog.push(rows[0]);
  assert.deepEqual(read(p), { healthy: true, running: 1, attention: 1, completionReviewKnown: true, completed: 0 });
  assert.equal(read(p, '/workspace/B', 'b-running').running, 1);
});
test('piSelection resolves project status on an empty worktree new-session page', () => {
  const p = packet();
  p.unreadSessionIds = ['a-waiting'];
  p.piSelection = { cwd: '/workspace/A/.worktrees/new-feat', projectRoot: '/workspace/A', key: '/workspace/A' };
  const status = deriveNativeTabStatus(p, 'pi', '/workspace/A/.worktrees/new-feat', null);
  assert.deepEqual(status, { healthy: true, running: 1, attention: 1, completionReviewKnown: true, completed: 1 });
});
test('unlisted uncertain sibling (e.g. archived Codex thread) preserves confirmed project status', () => {
  const p = packet();
  p.engine = 'codex';
  p.payload.statusSnapshot.executions.push({ sessionId: 'archived-codex-unknown', state: 'unknown' });
  p.unreadSessionIds = ['a-waiting'];
  const status = deriveNativeTabStatus(p, 'codex', '/workspace/A', 'a-running');
  assert.deepEqual(status, { healthy: true, running: 1, attention: 1, completionReviewKnown: true, completed: 1 });
  // Without any positive evidence, an unlisted unknown still fails closed.
  p.payload.runningSessionIds = [];
  p.payload.statusSnapshot.executions = [
    { sessionId: 'a-running', state: 'ended' },
    { sessionId: 'a-waiting', state: 'ended' },
    { sessionId: 'archived-codex-unknown', state: 'unknown' },
  ];
  p.payload.interactionState.sessions = [];
  p.unreadSessionIds = [];
  assert.deepEqual(deriveNativeTabStatus(p, 'codex', '/workspace/A', 'a-running'), { healthy: false });
});

test('Antigravity (acp) uses piSelection and acp: session ids for tab status', () => {
  const p = packet();
  p.engine = 'acp';
  p.catalog = [{ id: 'acp:s1', cwd: '/workspace/work', projectRoot: '/workspace/work', projectKey: '/workspace/work' }];
  p.unreadSessionIds = [];
  p.piSelection = { cwd: '/workspace/work/.worktrees/feat', projectRoot: '/workspace/work', key: '/workspace/work' };
  p.payload.runningSessionIds = ['acp:s1'];
  p.payload.statusSnapshot.executions = [{ sessionId: 'acp:s1', state: 'running' }];
  p.payload.interactionState.sessions = [];
  assert.deepEqual(deriveNativeTabStatus(p, 'acp', '/workspace/work/.worktrees/feat', null), {
    healthy: true,
    running: 1,
    attention: 0,
    completionReviewKnown: true,
    completed: 0,
  });
});
