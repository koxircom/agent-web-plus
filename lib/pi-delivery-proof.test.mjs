import assert from 'node:assert/strict';
import test from 'node:test';
import { createJiti } from 'jiti';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { verifyPiPersistedOriginal } = await jiti.import('./pi-delivery-proof.ts');

const sid = 'pi:synthetic-session';
const rid = 'synthetic-request';
const path = '/synthetic/pi-session.jsonl';
const original = {
  message: 'hello',
  images: [
    { data: 'eA==', mimeType: 'image/png' },
    { data: 'eQ==', mimeType: 'image/jpeg' },
  ],
  streamingBehavior: 'followUp',
};
const entry = {
  id: 'entry',
  type: 'message',
  message: {
    role: 'user',
    content: [
      { type: 'text', text: 'hello' },
      { type: 'image', data: 'eA==', mimeType: 'image/png' },
      { type: 'image', data: 'eQ==', mimeType: 'image/jpeg' },
    ],
  },
};

function fixture(overrides = {}) {
  const state = {
    matches: true,
    mapping: { [rid]: 'entry' },
    path,
    fingerprint: 'stable-fingerprint',
    entries: [structuredClone(entry)],
    branch: [structuredClone(entry)],
    runtime: null,
    ...overrides,
  };
  const source = {
    matches: () => state.matches,
    mapping: () => structuredClone(state.mapping),
    resolve: async () => state.path,
    fingerprint: () => state.fingerprint,
    read: () => ({ entries: structuredClone(state.entries), branch: structuredClone(state.branch) }),
    runtime: () => state.runtime && {
      token: state.runtime.token,
      branch: structuredClone(state.runtime.branch),
    },
  };
  return { state, source };
}

test('accepts exact committed Pi original persisted on the active branch', async () => {
  const { source } = fixture();
  assert.equal(await verifyPiPersistedOriginal(sid, rid, original, source), true);
});

test('rejects non-Pi sessions and an uncommitted original', async () => {
  const { source } = fixture();
  assert.equal(await verifyPiPersistedOriginal('codex:synthetic-session', rid, original, source), false);

  const uncommitted = fixture({ matches: false });
  assert.equal(await verifyPiPersistedOriginal(sid, rid, original, uncommitted.source), false);
  assert.equal(await verifyPiPersistedOriginal(sid, rid, {...original,images:[{data:'eA=='}]}, source), false);
  assert.equal(await verifyPiPersistedOriginal(sid, rid, {...original,images:'invalid'}, source), false);
});

test('requires the persisted user text and ordered image contents to match exactly', async t => {
  const cases = [
    ['different text', message => { message.content[0].text = 'other'; }],
    ['different image data', message => { message.content[1].data = 'different'; }],
    ['different image MIME type', message => { message.content[1].mimeType = 'image/jpeg'; }],
    ['images in a different order', message => { [message.content[1], message.content[2]] = [message.content[2], message.content[1]]; }],
  ];
  for (const [name, alter] of cases) {
    await t.test(name, async () => {
      const changed = structuredClone(entry);
      alter(changed.message);
      const { source } = fixture({ entries: [changed], branch: [changed] });
      assert.equal(await verifyPiPersistedOriginal(sid, rid, original, source), false);
    });
  }
});

test('requires a unique request-to-entry mapping and one matching native entry', async t => {
  const duplicateEntry = structuredClone(entry);
  for (const [name, overrides] of [
    ['missing mapping', { mapping: {} }],
    ['two requests mapped to the same entry', { mapping: { [rid]: 'entry', other: 'entry' } }],
    ['duplicate matching native entries', { entries: [structuredClone(entry), duplicateEntry] }],
    ['entry absent from active persisted branch', { branch: [] }],
  ]) {
    await t.test(name, async () => {
      const { source } = fixture(overrides);
      assert.equal(await verifyPiPersistedOriginal(sid, rid, original, source), false);
    });
  }
});

test('rejects unresolved paths and missing or empty file fingerprints', async t => {
  for (const [name, overrides] of [
    ['unresolved path', { path: null }],
    ['missing fingerprint', { fingerprint: null }],
    ['empty fingerprint', { fingerprint: '' }],
  ]) {
    await t.test(name, async () => {
      const { source } = fixture(overrides);
      assert.equal(await verifyPiPersistedOriginal(sid, rid, original, source), false);
    });
  }
});

test('rejects a persisted file whose fingerprint changes during verification', async () => {
  let reads = 0;
  const { source } = fixture();
  source.fingerprint = () => (++reads === 1 ? 'before' : 'after');
  assert.equal(await verifyPiPersistedOriginal(sid, rid, original, source), false);
  assert.ok(reads >= 2, 'the file fingerprint is checked both before and after reading');
});

test('rejects mapping, committed-original, or resolved-path changes during verification', async t => {
  for (const [name, mutate] of [
    ['mapping changes', source => {
      let calls = 0;
      source.mapping = () => (++calls === 1 ? { [rid]: 'entry' } : { [rid]: 'replacement' });
    }],
    ['committed original changes', source => {
      let calls = 0;
      source.matches = () => ++calls === 1;
    }],
    ['resolved path changes', source => {
      let calls = 0;
      source.resolve = async () => (++calls === 1 ? path : '/synthetic/replaced.jsonl');
    }],
  ]) {
    await t.test(name, async () => {
      const { source } = fixture();
      mutate(source);
      assert.equal(await verifyPiPersistedOriginal(sid, rid, original, source), false);
    });
  }
});

test('requires a live runtime branch to contain the persisted entry and its owner token to stay stable', async t => {
  const token = {};
  const live = fixture({ runtime: { token, branch: [structuredClone(entry)] } });
  assert.equal(await verifyPiPersistedOriginal(sid, rid, original, live.source), true);

  const wrongBranch = fixture({ runtime: { token: {}, branch: [] } });
  assert.equal(await verifyPiPersistedOriginal(sid, rid, original, wrongBranch.source), false);

  await t.test('runtime owner changes after the first observation', async () => {
    let calls = 0;
    const { source } = fixture();
    source.runtime = () => ({
      token: ++calls === 1 ? token : {},
      branch: [structuredClone(entry)],
    });
    assert.equal(await verifyPiPersistedOriginal(sid, rid, original, source), false);
  });

  await t.test('runtime disappears during verification', async () => {
    let calls = 0;
    const { source } = fixture();
    source.runtime = () => ++calls === 1 ? { token, branch: [structuredClone(entry)] } : null;
    assert.equal(await verifyPiPersistedOriginal(sid, rid, original, source), false);
  });
});

test('fails closed when any evidence provider throws or rejects', async t => {
  const cases = [
    ['matches', source => { source.matches = () => { throw new Error('synthetic'); }; }],
    ['mapping', source => { source.mapping = () => { throw new Error('synthetic'); }; }],
    ['resolve', source => { source.resolve = async () => { throw new Error('synthetic'); }; }],
    ['fingerprint', source => { source.fingerprint = () => { throw new Error('synthetic'); }; }],
    ['read', source => { source.read = () => { throw new Error('synthetic'); }; }],
    ['runtime', source => { source.runtime = () => { throw new Error('synthetic'); }; }],
  ];
  for (const [name, breakProvider] of cases) {
    await t.test(name, async () => {
      const { source } = fixture();
      breakProvider(source);
      assert.equal(await verifyPiPersistedOriginal(sid, rid, original, source), false);
    });
  }
});

test('real Pi SDK session and durable receipt prove only the exact persisted original', async t => {
  const workspace=process.env.AWP_TEST_WORKSPACE || process.cwd();mkdirSync(join(workspace,'tmp'),{recursive:true});
  const dir=mkdtempSync(join(workspace,'tmp','awp-pi-proof-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {SessionManager}=await import('@earendil-works/pi-coding-agent');
  const {createPromptDeliveryStore}=await jiti.import('./prompt-delivery.ts');
  const {getSessionFileFingerprint}=await jiti.import('./session-reader.ts');
  const session=SessionManager.create(workspace,dir), sessionId=session.getSessionId(), requestId=randomUUID();
  const command={type:'prompt',message:'synthetic exact message',images:[{data:'eA==',mimeType:'image/png'}],streamingBehavior:'followUp'};
  const store=createPromptDeliveryStore(dir);
  await store.run(sessionId,requestId,command,async()=>null);
  const entryId=session.appendMessage({role:'user',content:[{type:'text',text:command.message},{type:'image',...command.images[0]}],timestamp:Date.now()});
  const file=session.getSessionFile();assert.ok(file);
  await store.commit(sessionId,requestId,{sessionFile:file,entryId});
  const source={matches:store.matchesCommittedOriginal,mapping:store.entryIds,resolve:async id=>id===sessionId?file:null,
    fingerprint:getSessionFileFingerprint,read:path=>{const manager=SessionManager.open(path);return {entries:manager.getEntries(),branch:manager.getBranch()}},runtime:()=>null};
  assert.equal(await verifyPiPersistedOriginal(sessionId,requestId,command,source),true);
  assert.equal(await verifyPiPersistedOriginal(sessionId,requestId,{...command,message:'different'},source),false);
  assert.equal(await verifyPiPersistedOriginal(sessionId,requestId,{...command,images:[{data:'eQ==',mimeType:'image/png'}]},source),false);
});

function makeSolidPng(width, height) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, 'ascii');
    data.copy(out, 8);
    let crc = 0xffffffff;
    for (let i = 4; i < 8 + data.length; i++) crc = crcTable[(crc ^ out[i]) & 0xff] ^ (crc >>> 8);
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.alloc(1 + width * 3);
  row[0] = 0;
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = 24;
    row[2 + x * 3] = 96;
    row[3 + x * 3] = 180;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('proves committed Pi original when AgentSession deterministically resizes large images', async t => {
  const { resizeImage, formatDimensionNote } = await import('@earendil-works/pi-coding-agent');
  const pngBytes = makeSolidPng(2124, 1174);
  const rawOriginal = {
    message: '给这些公司发邮件',
    images: [{ data: pngBytes.toString('base64'), mimeType: 'image/png' }],
    streamingBehavior: 'steer',
  };
  const resized = await resizeImage(pngBytes, 'image/png');
  assert.ok(resized && resized.wasResized);
  const note = formatDimensionNote(resized);
  assert.ok(note && note.includes('original 2124x1174, displayed at 2000x1105'));
  const persistedEntry = {
    id: 'entry',
    type: 'message',
    message: {
      role: 'user',
      content: [
        { type: 'text', text: `${rawOriginal.message}\n\n${note}` },
        { type: 'image', data: resized.data, mimeType: resized.mimeType },
      ],
    },
  };
  const { source } = fixture({ entries: [persistedEntry], branch: [persistedEntry] });
  assert.equal(await verifyPiPersistedOriginal(sid, rid, rawOriginal, source), true);

  // Cache hit second call should also verify identically.
  assert.equal(await verifyPiPersistedOriginal(sid, rid, rawOriginal, source), true);

  // Tampered persisted text or tampered resized image bytes still fail closed.
  const tamperedText = structuredClone(persistedEntry);
  tamperedText.message.content[0].text = `other\n\n${note}`;
  assert.equal(await verifyPiPersistedOriginal(sid, rid, rawOriginal, fixture({ entries: [tamperedText], branch: [tamperedText] }).source), false);

  const tamperedImage = structuredClone(persistedEntry);
  tamperedImage.message.content[1].data = Buffer.from('tampered').toString('base64');
  assert.equal(await verifyPiPersistedOriginal(sid, rid, rawOriginal, fixture({ entries: [tamperedImage], branch: [tamperedImage] }).source), false);
});
