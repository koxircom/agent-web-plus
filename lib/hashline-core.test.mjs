import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const mod = jiti("./hashline-core.ts");

function createMemoryIO(initialFiles = {}) {
  const files = new Map(Object.entries(initialFiles).map(([k, v]) => [path.resolve(k), v]));
  return {
    files,
    io: {
      resolvePath: (p) => path.resolve(p),
      readFile: async (p) => files.get(path.resolve(p)) ?? null,
      writeFile: async (p, c) => { files.set(path.resolve(p), c); },
      deleteFile: async (p) => { files.delete(path.resolve(p)); },
      moveFile: async (s, d) => {
        const val = files.get(path.resolve(s));
        if (val !== undefined) {
          files.delete(path.resolve(s));
          files.set(path.resolve(d), val);
        }
      },
    },
  };
}

test("applyHashlinePatch supports PUT, CUT+@reg, MV, NEW, and rejects stale line hashes", async () => {
  const original = "alpha\nbeta\ngamma\ndelta\n";
  const tag = mod.computeFileSnapshotTag(original);
  const h2 = mod.computeLineHash("beta");
  const h3 = mod.computeLineHash("gamma");
  const formatted = mod.formatHashlineReadOutput("demo.txt", original);
  assert.ok(formatted.includes(`[demo.txt#${tag}]`));
  assert.ok(formatted.includes(`2#${h2}:beta`));

  const mem = createMemoryIO({ "demo.txt": original });
  const patch = [
    "*** Begin Patch",
    `[demo.txt#${tag}]`,
    `CUT 2#${h2}.=2#${h2} @moved`,
    `PUT >3#${h3} @moved`,
    "MV moved.txt",
    "[fresh.txt#NEW]",
    "PUT >$:",
    "+hello",
    "*** End Patch",
  ].join("\n");

  const res = await mod.applyHashlinePatch(patch, mem.io);
  assert.equal(mem.files.has(path.resolve("demo.txt")), false);
  assert.equal(mem.files.get(path.resolve("moved.txt")), "alpha\ngamma\nbeta\ndelta\n");
  assert.equal(mem.files.get(path.resolve("fresh.txt")), "hello\n");
  assert.equal(res.movedFiles.length, 1);

  // Conflict check with mismatched hex hash
  const staleHash = h3 === "FF" ? "EE" : "FF";
  const movedTag = mod.computeFileSnapshotTag("alpha\ngamma\nbeta\ndelta\n");
  const stalePatch = [
    "*** Begin Patch",
    `[moved.txt#${movedTag}]`,
    `PUT 2#${staleHash}.=2#${staleHash}:`,
    "+nope",
    "*** End Patch",
  ].join("\n");
  await assert.rejects(() => mod.applyHashlinePatch(stalePatch, mem.io), mod.HashlineConflictError);
});
