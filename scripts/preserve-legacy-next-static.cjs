#!/usr/bin/env node
'use strict';

// Copy only immutable assets absent from a staged Next build. A caller must
// stage the new build separately, retain the old deployment, and restart Next
// after preparing the candidate; a running server may cache static routes.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

function contains(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function roots(oldStaticDirs, candidateStaticDir) {
  if (!Array.isArray(oldStaticDirs) || oldStaticDirs.length === 0) throw new Error('At least one old static root is required');
  for (const dir of [...oldStaticDirs, candidateStaticDir]) {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Static roots must be real directories');
  }
  const oldRoots = oldStaticDirs.map((dir) => fs.realpathSync(dir));
  const candidateRoot = fs.realpathSync(candidateStaticDir);
  const all = [...oldRoots, candidateRoot];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    if (contains(all[i], all[j]) || contains(all[j], all[i])) throw new Error('Static roots must be separate');
  }
  return { oldRoots, candidateRoot };
}

function snapshot(root) {
  const result = Object.create(null);
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const target = path.join(dir, entry.name);
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) throw new Error('Static tree contains a symbolic link');
      const metadata = { mode: stat.mode & 0o7777, ...(typeof process.getuid === 'function' ? { uid: stat.uid, gid: stat.gid } : {}) };
      if (stat.isDirectory()) {
        result[relative] = { type: 'dir', ...metadata };
        walk(target, relative);
      } else if (stat.isFile()) {
        result[relative] = { type: 'file', ...metadata, size: stat.size, sha256: createHash('sha256').update(fs.readFileSync(target)).digest('hex') };
      } else throw new Error('Static tree contains a non-regular entry');
    }
  };
  walk(root, '');
  return result;
}

function same(a, b) {
  const ak = Object.keys(a).sort(), bk = Object.keys(b).sort();
  return ak.length === bk.length && ak.every((key, i) => key === bk[i] && JSON.stringify(a[key]) === JSON.stringify(b[key]));
}

function preserveMetadata(target, metadata) {
  if (metadata.uid !== undefined) {
    const current = fs.statSync(target);
    if (current.uid !== metadata.uid || current.gid !== metadata.gid) fs.chownSync(target, metadata.uid, metadata.gid);
  }
  fs.chmodSync(target, metadata.mode);
}

function mergeSnapshots(baseline, oldSnapshots) {
  const expected = Object.assign(Object.create(null), baseline);
  const owners = Object.create(null);
  oldSnapshots.forEach((old, index) => {
    for (const [name, item] of Object.entries(old)) {
      const existing = expected[name];
      if (existing && (item.type !== existing.type || (item.type === 'file' && item.sha256 !== existing.sha256))) {
        throw new Error('Static asset path conflicts with another build');
      }
      if (!existing) { expected[name] = item; owners[name] = index; }
    }
  });
  return { expected, owners };
}

function prepareMany(oldStaticDirs, candidateStaticDir) {
  const { oldRoots, candidateRoot } = roots(oldStaticDirs, candidateStaticDir);
  const old = oldRoots.map(snapshot), baseline = snapshot(candidateRoot);
  const { expected, owners } = mergeSnapshots(baseline, old);
  for (const name of Object.keys(owners)) {
    const item = expected[name];
    if (item.uid !== undefined && typeof process.getuid === 'function' && process.getuid() !== 0
        && (item.uid !== process.getuid() || item.gid !== process.getgid())) throw new Error('Cannot preserve static asset ownership');
  }
  fs.accessSync(candidateRoot, fs.constants.W_OK);
  const additions = Object.keys(owners);
  additions.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  for (const name of additions) {
    const item = expected[name];
    const source = path.join(oldRoots[owners[name]], ...name.split('/'));
    const target = path.join(candidateRoot, ...name.split('/'));
    if (item.type === 'dir') fs.mkdirSync(target, { mode: item.mode });
    else fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    preserveMetadata(target, item);
  }
  const manifest = { version: 1, old, baseline };
  verifyMany(oldRoots, candidateRoot, manifest);
  return manifest;
}

function verifyMany(oldStaticDirs, candidateStaticDir, manifest) {
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.old) || !manifest.baseline
      || typeof manifest.baseline !== 'object') throw new Error('Invalid static asset manifest');
  const { oldRoots, candidateRoot } = roots(oldStaticDirs, candidateStaticDir);
  const old = oldRoots.map(snapshot), candidate = snapshot(candidateRoot);
  if (old.length !== manifest.old.length || old.some((item, index) => !same(item, manifest.old[index]))) throw new Error('Old static assets changed after staging');
  const { expected } = mergeSnapshots(manifest.baseline, manifest.old);
  if (!same(candidate, expected)) throw new Error('Candidate static assets do not match the verified union');
  return true;
}

const prepare = (oldStaticDir, candidateStaticDir) => prepareMany([oldStaticDir], candidateStaticDir);
const verify = (oldStaticDir, candidateStaticDir, manifest) => verifyMany([oldStaticDir], candidateStaticDir, manifest);
module.exports = { prepare, verify, prepareMany, verifyMany };

if (require.main === module) {
  const [action, ...args] = process.argv.slice(2);
  try {
    const many = action === 'prepare-many' || action === 'verify-many';
    if (!['prepare', 'verify', 'prepare-many', 'verify-many'].includes(action) || (many ? args.length < 3 : args.length !== 3)) throw new Error('Usage: prepare|verify OLD_STATIC CANDIDATE_STATIC MANIFEST; prepare-many|verify-many CANDIDATE_STATIC MANIFEST OLD_STATIC...');
    const [candidateDir, manifestPath, oldDirs] = many ? [args[0], args[1], args.slice(2)] : [args[1], args[2], [args[0]]];
    const { oldRoots, candidateRoot } = roots(oldDirs, candidateDir);
    const manifestDir = fs.realpathSync(path.dirname(manifestPath));
    if ([...oldRoots, candidateRoot].some((root) => contains(root, manifestDir))) throw new Error('Manifest must be outside all static trees');
    if (action === 'prepare' || action === 'prepare-many') {
      const fd = fs.openSync(manifestPath, 'wx', 0o600);
      const identity = fs.fstatSync(fd);
      let complete = false;
      try {
        const manifest = prepareMany(oldRoots, candidateRoot);
        fs.writeFileSync(fd, JSON.stringify(manifest));
        fs.fsyncSync(fd);
        complete = true;
        console.log(JSON.stringify({ status: 'prepared', oldBuilds: manifest.old.length, newEntries: Object.keys(manifest.baseline).length }));
      } finally {
        fs.closeSync(fd);
        if (!complete) {
          const current = fs.lstatSync(manifestPath, { throwIfNoEntry: false });
          if (current && current.dev === identity.dev && current.ino === identity.ino) fs.unlinkSync(manifestPath);
        }
      }
    } else {
      verifyMany(oldRoots, candidateRoot, JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
      console.log(JSON.stringify({ status: 'verified' }));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
