import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

async function loadSubject() {
  return import("./file-upload.ts");
}

test("validates upload names without accepting paths or duplicates", async () => {
  const { validateUploadFileNames } = await loadSubject();

  assert.equal(validateUploadFileNames(["one.txt", "two file.md"]), null);
  assert.match(validateUploadFileNames(["../secret.txt"]), /must not contain a path/);
  assert.match(validateUploadFileNames(["folder\\secret.txt"]), /must not contain a path/);
  assert.match(validateUploadFileNames(["same.txt", "same.txt"]), /Duplicate/);
  assert.match(validateUploadFileNames([]), /No files/);
});

test("finds conflicts and prevents replacing directories", async (t) => {
  const { inspectUploadTargets } = await loadSubject();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-upload-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(root, "file.txt"), "old");
  fs.mkdirSync(path.join(root, "directory"));

  assert.deepEqual(
    inspectUploadTargets(root, ["new.txt", "file.txt", "directory"]),
    {
      conflicts: ["file.txt", "directory"],
      nonReplaceable: ["directory"],
    },
  );
});

test("prevents replacing symbolic links", async (t) => {
  const { inspectUploadTargets } = await loadSubject();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-upload-link-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(root, "file.txt"), "old");
  try {
    fs.symlinkSync("file.txt", path.join(root, "link.txt"));
  } catch (error) {
    if (error?.code === "EPERM") {
      t.skip("Creating symbolic links requires additional privileges on this platform");
      return;
    }
    throw error;
  }

  assert.deepEqual(
    inspectUploadTargets(root, ["link.txt"]),
    {
      conflicts: ["link.txt"],
      nonReplaceable: ["link.txt"],
    },
  );
});

test("parses only supported conflict strategies", async () => {
  const { parseUploadConflictStrategy } = await loadSubject();

  assert.equal(parseUploadConflictStrategy(null), "error");
  assert.equal(parseUploadConflictStrategy("overwrite"), "overwrite");
  assert.equal(parseUploadConflictStrategy("skip"), "skip");
  assert.equal(parseUploadConflictStrategy("rename"), null);
});

test("validates folder upload paths: relative, no dot segments, no .git or NTFS streams (#1867)", async () => {
  const { validateUploadPaths } = await loadSubject();

  assert.equal(validateUploadPaths(["readme.md", "data/a.csv"]), null);
  assert.match(validateUploadPaths(["/abs.txt"]), /must be relative/);
  assert.match(validateUploadPaths(["C:\\win.txt"]), /must be relative/);
  assert.match(validateUploadPaths(["../escape.txt"]), /Invalid file name/);
  assert.match(validateUploadPaths(["data/"]), /Invalid file name/);
  assert.match(validateUploadPaths(["repo/.git/config"]), /\.git/);
  assert.match(validateUploadPaths(["repo/.GIT./config"]), /\.git/);
  assert.match(validateUploadPaths(["repo/.git::$INDEX_ALLOCATION/config"]), /\.git/);
  assert.match(validateUploadPaths(["repo/.git:$I30:$INDEX_ALLOCATION/config"]), /\.git/);
  assert.match(validateUploadPaths(["repo/.git. ::$INDEX_ALLOCATION/config"]), /\.git/);
  assert.match(validateUploadPaths(["repo/.git::$DATA"]), /\.git/);
  assert.match(validateUploadPaths(["GIT~1/hooks/post-commit"]), /\.git/);
  assert.equal(validateUploadPaths(["git~10/a.txt", ".gitignore", ".git x/a.txt"]), null);
  if (process.platform === "win32") {
    assert.match(validateUploadPaths(["wt::$INDEX_ALLOCATION/a.txt"]), /Invalid file name/);
    assert.match(validateUploadPaths(["note.txt:hidden"]), /Invalid file name/);
  }
  assert.match(validateUploadPaths(["data/a.csv", "data/a.csv"]), /Duplicate/);
  assert.match(validateUploadPaths(["data", "data/a.csv"]), /both a file and a folder/);
  assert.match(validateUploadPaths([]), /No files/);
});
