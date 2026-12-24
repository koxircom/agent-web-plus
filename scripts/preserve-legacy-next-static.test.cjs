const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { prepare, verify, prepareMany, verifyMany } = require('./preserve-legacy-next-static.cjs');

const taskTempRoot = path.resolve(__dirname, '..', 'tmp');

function withTaskTempDir(run) {
  fs.mkdirSync(taskTempRoot, { recursive: true });
  const root = fs.mkdtempSync(path.join(taskTempRoot, `preserve-legacy-static-${process.pid}-`));
  try {
    run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function writeFile(root, relativePath, content, mode = 0o644) {
  const target = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  fs.chmodSync(target, mode);
  return target;
}

function setDirectoryMode(root, relativePath, mode) {
  const target = path.join(root, relativePath);
  fs.mkdirSync(target, { recursive: true });
  fs.chmodSync(target, mode);
  return target;
}

function snapshotTree(root) {
  const entries = [];

  function visit(directory, relativeDirectory = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      const absolutePath = path.join(directory, entry.name);
      const stats = fs.lstatSync(absolutePath);
      const item = {
        path: relativePath,
        mode: stats.mode & 0o7777,
        uid: stats.uid,
        gid: stats.gid,
      };

      if (stats.isSymbolicLink()) {
        item.type = 'symlink';
        item.target = fs.readlinkSync(absolutePath);
      } else if (stats.isDirectory()) {
        item.type = 'directory';
        entries.push(item);
        visit(absolutePath, relativePath);
        continue;
      } else if (stats.isFile()) {
        item.type = 'file';
        item.content = fs.readFileSync(absolutePath).toString('base64');
      } else {
        item.type = 'other';
      }

      entries.push(item);
    }
  }

  visit(root);
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

function createPair(root) {
  const oldStaticDir = path.join(root, 'old-static');
  const candidateStaticDir = path.join(root, 'candidate-static');
  fs.mkdirSync(oldStaticDir);
  fs.mkdirSync(candidateStaticDir);
  return { oldStaticDir, candidateStaticDir };
}

function prepareFixture(oldStaticDir, candidateStaticDir) {
  const manifest = prepare(oldStaticDir, candidateStaticDir);
  assert.doesNotThrow(() => JSON.stringify(manifest), 'manifest must be JSON serializable');
  const jsonManifest = JSON.parse(JSON.stringify(manifest));
  assert.equal(verify(oldStaticDir, candidateStaticDir, jsonManifest), true);
  return jsonManifest;
}

test('prepare merges only missing old static files and preserves bytes and metadata', () => {
  withTaskTempDir((root) => {
    const { oldStaticDir, candidateStaticDir } = createPair(root);
    writeFile(candidateStaticDir, 'chunks/runtime.js', 'candidate build bytes', 0o604);
    writeFile(candidateStaticDir, 'chunks/shared.js', 'same bytes', 0o640);
    writeFile(oldStaticDir, 'chunks/shared.js', 'same bytes', 0o640);
    setDirectoryMode(oldStaticDir, 'legacy/nested', 0o711);
    setDirectoryMode(oldStaticDir, 'legacy', 0o750);
    writeFile(oldStaticDir, 'legacy/nested/old.js', 'legacy bytes\n', 0o640);

    const originalCandidate = snapshotTree(candidateStaticDir);
    const manifest = prepare(oldStaticDir, candidateStaticDir);

    assert.equal(JSON.stringify(manifest), JSON.stringify(JSON.parse(JSON.stringify(manifest))));
    assert.deepEqual(snapshotTree(candidateStaticDir).filter((entry) => entry.path.startsWith('chunks/')),
      originalCandidate.filter((entry) => entry.path.startsWith('chunks/')));

    const copiedFile = path.join(candidateStaticDir, 'legacy/nested/old.js');
    assert.equal(fs.readFileSync(copiedFile, 'utf8'), 'legacy bytes\n');
    const oldFileStats = fs.statSync(path.join(oldStaticDir, 'legacy/nested/old.js'));
    const copiedFileStats = fs.statSync(copiedFile);
    assert.equal(copiedFileStats.mode & 0o7777, oldFileStats.mode & 0o7777);
    assert.equal(copiedFileStats.uid, oldFileStats.uid);
    assert.equal(copiedFileStats.gid, oldFileStats.gid);

    for (const relativePath of ['legacy', 'legacy/nested']) {
      const sourceStats = fs.statSync(path.join(oldStaticDir, relativePath));
      const copiedStats = fs.statSync(path.join(candidateStaticDir, relativePath));
      assert.equal(copiedStats.mode & 0o7777, sourceStats.mode & 0o7777, `${relativePath} mode`);
      assert.equal(copiedStats.uid, sourceStats.uid, `${relativePath} owner`);
      assert.equal(copiedStats.gid, sourceStats.gid, `${relativePath} group`);
    }

    const jsonManifest = JSON.parse(JSON.stringify(manifest));
    assert.equal(verify(oldStaticDir, candidateStaticDir, jsonManifest), true);
  });
});

for (const collision of ['different-content', 'old-file-candidate-directory', 'old-directory-candidate-file']) {
  test(`prepare rejects ${collision} before writing any missing file`, () => {
    withTaskTempDir((root) => {
      const { oldStaticDir, candidateStaticDir } = createPair(root);
      writeFile(oldStaticDir, 'aaa-would-copy.js', 'copy must not happen');

      if (collision === 'different-content') {
        writeFile(oldStaticDir, 'zzz-collision.js', 'old bytes');
        writeFile(candidateStaticDir, 'zzz-collision.js', 'candidate bytes');
      } else if (collision === 'old-file-candidate-directory') {
        writeFile(oldStaticDir, 'zzz-collision.js', 'old file');
        setDirectoryMode(candidateStaticDir, 'zzz-collision.js', 0o755);
      } else {
        setDirectoryMode(oldStaticDir, 'zzz-collision.js', 0o755);
        writeFile(oldStaticDir, 'zzz-collision.js/child.js', 'old child');
        writeFile(candidateStaticDir, 'zzz-collision.js', 'candidate file');
      }

      const before = snapshotTree(candidateStaticDir);
      assert.throws(() => prepare(oldStaticDir, candidateStaticDir));
      assert.deepEqual(snapshotTree(candidateStaticDir), before, 'collision rejection must leave candidate untouched');
      assert.equal(fs.existsSync(path.join(candidateStaticDir, 'aaa-would-copy.js')), false);
    });
  });
}

for (const linkedTree of ['old', 'candidate']) {
  test(`prepare rejects symbolic links in the ${linkedTree} tree before copying`, () => {
    withTaskTempDir((root) => {
      const { oldStaticDir, candidateStaticDir } = createPair(root);
      writeFile(oldStaticDir, 'would-copy.js', 'copy must not happen');
      const linkedRoot = linkedTree === 'old' ? oldStaticDir : candidateStaticDir;
      const target = path.join(linkedRoot, 'target.js');
      fs.writeFileSync(target, 'target');
      fs.symlinkSync(target, path.join(linkedRoot, 'linked.js'));

      const before = snapshotTree(candidateStaticDir);
      assert.throws(() => prepare(oldStaticDir, candidateStaticDir));
      assert.deepEqual(snapshotTree(candidateStaticDir), before);
    });
  });
}

test('prepare rejects equal and nested static directories without changing the candidate', () => {
  withTaskTempDir((root) => {
    const sameDir = path.join(root, 'same-static');
    writeFile(sameDir, 'existing.js', 'existing');
    const before = snapshotTree(sameDir);
    assert.throws(() => prepare(sameDir, sameDir));
    assert.deepEqual(snapshotTree(sameDir), before);
  });

  withTaskTempDir((root) => {
    const oldStaticDir = path.join(root, 'old-static');
    const candidateStaticDir = path.join(oldStaticDir, 'candidate-static');
    writeFile(oldStaticDir, 'old.js', 'old');
    writeFile(candidateStaticDir, 'build.js', 'build');
    const before = snapshotTree(candidateStaticDir);
    assert.throws(() => prepare(oldStaticDir, candidateStaticDir));
    assert.deepEqual(snapshotTree(candidateStaticDir), before);
  });

  withTaskTempDir((root) => {
    const candidateStaticDir = path.join(root, 'candidate-static');
    const oldStaticDir = path.join(candidateStaticDir, 'old-static');
    writeFile(candidateStaticDir, 'build.js', 'build');
    writeFile(oldStaticDir, 'old.js', 'old');
    const before = snapshotTree(candidateStaticDir);
    assert.throws(() => prepare(oldStaticDir, candidateStaticDir));
    assert.deepEqual(snapshotTree(candidateStaticDir), before);
  });
});

const verifyMutations = [
  ['candidate build file changed', ({ candidateStaticDir }) => {
    fs.writeFileSync(path.join(candidateStaticDir, 'build.js'), 'tampered build');
  }],
  ['legacy file missing', ({ candidateStaticDir }) => {
    fs.rmSync(path.join(candidateStaticDir, 'old.js'));
  }],
  ['legacy file rewritten', ({ candidateStaticDir }) => {
    fs.writeFileSync(path.join(candidateStaticDir, 'old.js'), 'rewritten legacy');
  }],
  ['extra candidate file', ({ candidateStaticDir }) => {
    writeFile(candidateStaticDir, 'unexpected.js', 'unexpected');
  }],
  ['old source content changed', ({ oldStaticDir }) => {
    fs.writeFileSync(path.join(oldStaticDir, 'old.js'), 'changed source');
  }],
  ['old source tree gained a file', ({ oldStaticDir }) => {
    writeFile(oldStaticDir, 'new-after-prepare.js', 'late old file');
  }],
];

for (const [name, mutate] of verifyMutations) {
  test(`verify rejects ${name}`, () => {
    withTaskTempDir((root) => {
      const pair = createPair(root);
      writeFile(pair.candidateStaticDir, 'build.js', 'original build');
      writeFile(pair.oldStaticDir, 'old.js', 'original legacy');
      const manifest = prepareFixture(pair.oldStaticDir, pair.candidateStaticDir);
      mutate(pair);
      assert.throws(() => verify(pair.oldStaticDir, pair.candidateStaticDir, manifest));
    });
  });
}

test('prepareMany merges the union of two old versions and verifyMany accepts its JSON manifest', () => {
  withTaskTempDir((root) => {
    const candidateStaticDir = path.join(root, 'candidate-static');
    const oldStaticDirs = [path.join(root, 'old-v1'), path.join(root, 'old-v2')];
    fs.mkdirSync(candidateStaticDir);
    oldStaticDirs.forEach((dir) => fs.mkdirSync(dir));
    writeFile(candidateStaticDir, 'build.js', 'candidate build');
    writeFile(candidateStaticDir, 'shared/common.js', 'identical shared bytes');
    writeFile(oldStaticDirs[0], 'v1/legacy.js', 'version one');
    writeFile(oldStaticDirs[0], 'shared/common.js', 'identical shared bytes');
    writeFile(oldStaticDirs[1], 'v2/legacy.js', 'version two');
    writeFile(oldStaticDirs[1], 'shared/common.js', 'identical shared bytes');

    const originalBuild = snapshotTree(candidateStaticDir);
    const manifest = prepareMany(oldStaticDirs, candidateStaticDir);
    const jsonManifest = JSON.parse(JSON.stringify(manifest));

    assert.deepEqual(snapshotTree(candidateStaticDir).filter((entry) => entry.path === 'build.js' || entry.path === 'shared/common.js'),
      originalBuild.filter((entry) => entry.path === 'build.js' || entry.path === 'shared/common.js'));
    assert.equal(fs.readFileSync(path.join(candidateStaticDir, 'v1/legacy.js'), 'utf8'), 'version one');
    assert.equal(fs.readFileSync(path.join(candidateStaticDir, 'v2/legacy.js'), 'utf8'), 'version two');
    assert.equal(verifyMany(oldStaticDirs, candidateStaticDir, jsonManifest), true);
  });
});

test('prepareMany rejects conflicting files between old versions before writing', () => {
  withTaskTempDir((root) => {
    const candidateStaticDir = path.join(root, 'candidate-static');
    const oldStaticDirs = [path.join(root, 'old-v1'), path.join(root, 'old-v2')];
    fs.mkdirSync(candidateStaticDir);
    oldStaticDirs.forEach((dir) => fs.mkdirSync(dir));
    writeFile(candidateStaticDir, 'build.js', 'candidate build');
    writeFile(oldStaticDirs[0], 'aaa-would-copy.js', 'must not be copied');
    writeFile(oldStaticDirs[0], 'shared/conflict.js', 'version one bytes');
    writeFile(oldStaticDirs[1], 'shared/conflict.js', 'version two bytes');

    const before = snapshotTree(candidateStaticDir);
    assert.throws(() => prepareMany(oldStaticDirs, candidateStaticDir));
    assert.deepEqual(snapshotTree(candidateStaticDir), before);
    assert.equal(fs.existsSync(path.join(candidateStaticDir, 'aaa-would-copy.js')), false);
  });
});

test('verifyMany rejects a changed old version after preparation', () => {
  withTaskTempDir((root) => {
    const candidateStaticDir = path.join(root, 'candidate-static');
    const oldStaticDirs = [path.join(root, 'old-v1'), path.join(root, 'old-v2')];
    fs.mkdirSync(candidateStaticDir);
    oldStaticDirs.forEach((dir) => fs.mkdirSync(dir));
    writeFile(candidateStaticDir, 'build.js', 'candidate build');
    writeFile(oldStaticDirs[0], 'v1/legacy.js', 'version one');
    writeFile(oldStaticDirs[1], 'v2/legacy.js', 'version two');

    const manifest = JSON.parse(JSON.stringify(prepareMany(oldStaticDirs, candidateStaticDir)));
    fs.writeFileSync(path.join(oldStaticDirs[1], 'v2/legacy.js'), 'changed version two');
    assert.throws(() => verifyMany(oldStaticDirs, candidateStaticDir, manifest));
  });
});
