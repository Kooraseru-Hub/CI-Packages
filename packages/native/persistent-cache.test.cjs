"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const fss = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { storage } = require("../storage/storage.cjs");
const pc = require("./persistent-cache.cjs");

function memoryTransport(maxObjectBytes = 64 * 1024) {
  const objects = new Map();
  return {
    objects,
    store: storage({
      async put(file, k) {
        const data = await fs.readFile(file);
        objects.set(k, { data, modified: new Date().toISOString() });
      },
      async get(k, dest) {
        const entry = objects.get(k);
        if (!entry) throw Error("missing " + k);
        await fs.writeFile(dest, entry.data);
      },
      async stat(k) {
        const entry = objects.get(k);
        return entry ? { IsDir: false, Size: entry.data.length } : null;
      },
      async list(prefix) {
        const head = prefix ? prefix + "/" : "";
        const out = [];
        for (const [k, v] of objects) {
          if (!prefix || k.startsWith(head)) {
            out.push({ Path: prefix ? k.slice(head.length) : k, Size: v.data.length, ModTime: v.modified });
          }
        }
        return out;
      },
    }, { maxObjectBytes, retentionDays: 365 }),
  };
}

test("persistent cache saves, chunks, skips unchanged, restores, and rejects corrupt chunks", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pc-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cacheDir = path.join(root, "build/temp/cargo");
  await fs.mkdir(cacheDir, { recursive: true });
  await fs.writeFile(path.join(cacheDir, "dep.rlib"), Buffer.alloc(9000, 0x42));
  await fs.writeFile(path.join(cacheDir, "meta.rmeta"), Buffer.from("metadata-payload"));

  const { store, objects } = memoryTransport(64 * 1024);
  const paths = ["build/temp/cargo"];

  // Save with default chunk size when archive fits within maxObjectBytes -> single immutable object.
  const single = await pc.saveCache({
    root, store, target: "linux-x64", compatKey: "single1", paths,
    maxObjectBytes: 64 * 1024, compression: "gzip",
  });
  assert.equal(single.ok, true);
  assert.equal(single.outcome, "saved");
  assert.equal(single.chunks, 1);

  // Save with tiny chunk size to exercise multi-chunk upload/join.
  const first = await pc.saveCache({
    root, store, target: "linux-x64", compatKey: "abc123", paths,
    maxObjectBytes: 64 * 1024, chunkBytes: 256, compression: "gzip",
  });
  assert.equal(first.ok, true);
  assert.equal(first.outcome, "saved");
  assert.ok(first.chunks >= 1);
  assert.ok(first.contentSha256);
  const countAfterFirst = objects.size;

  // Saving unchanged data again skips upload completely.
  const second = await pc.saveCache({
    root, store, target: "linux-x64", compatKey: "abc123", paths,
    maxObjectBytes: 64 * 1024, chunkBytes: 256, compression: "gzip",
    previousDigest: first.contentSha256,
  });
  assert.equal(second.outcome, "unchanged");
  assert.equal(second.transferBytes, 0);
  assert.equal(objects.size, countAfterFirst);

  // Also skips when previousDigest is omitted but remote already has that manifest.
  const third = await pc.saveCache({
    root, store, target: "linux-x64", compatKey: "abc123", paths,
    maxObjectBytes: 64 * 1024, chunkBytes: 256, compression: "gzip",
  });
  assert.equal(third.outcome, "unchanged");
  assert.equal(third.transferBytes, 0);

  // Restore into a clean directory.
  await fs.rm(cacheDir, { recursive: true, force: true });
  const restored = await pc.restoreCache({ root, store, target: "linux-x64", compatKey: "abc123", paths });
  assert.equal(restored.ok, true);
  assert.equal(restored.outcome, "exact");
  assert.equal(restored.contentSha256, first.contentSha256);
  assert.equal(fss.readFileSync(path.join(cacheDir, "meta.rmeta"), "utf8"), "metadata-payload");
  assert.equal(fss.statSync(path.join(cacheDir, "dep.rlib")).size, 9000);

  // Miss on unknown compatKey.
  const miss = await pc.restoreCache({ root, store, target: "linux-x64", compatKey: "missing-key", paths });
  assert.equal(miss.ok, true);
  assert.equal(miss.outcome, "miss");

  // Corrupt chunk fails integrity check without breaking caller.
  for (const [k, v] of objects) {
    if (k.includes("/abc123/") && k.endsWith(".bin")) {
      v.data = Buffer.from("corrupted");
      break;
    }
  }
  await assert.rejects(() => pc.restoreCache({ root, store, target: "linux-x64", compatKey: "abc123", paths }), /integrity/);
});

test("archive entry validator rejects traversal, absolute paths, and symlinks", () => {
  assert.throws(() => pc.validateTarEntry("lrwxrwxrwx 0/0 0 2026-01-01 00:00 build/temp/cargo/link -> /etc/passwd", ["build/temp/cargo"]), /non-regular/);
  assert.throws(() => pc.validateTarEntry("-rw-r--r-- 0/0 10 2026-01-01 00:00 /etc/passwd", ["build/temp/cargo"]), /Unsafe/);
  assert.throws(() => pc.validateTarEntry("-rw-r--r-- 0/0 10 2026-01-01 00:00 build/temp/cargo/../../secret", ["build/temp/cargo"]), /escapes/);
  assert.throws(() => pc.validateTarEntry("-rw-r--r-- 0/0 10 2026-01-01 00:00 source/main.rs", ["build/temp/cargo"]), /outside declared/);
  pc.validateTarEntry("-rw-r--r-- 0/0 10 2026-01-01 00:00 build/temp/cargo/dep.rlib", ["build/temp/cargo"]);
  pc.validateTarEntry("drwxr-xr-x 0/0 0 2026-01-01 00:00 build/temp/cargo/", ["build/temp/cargo"]);
});

test("assertSafeCachePath rejects unsafe paths", () => {
  assert.throws(() => pc.assertSafeCachePath("/tmp/x"));
  assert.throws(() => pc.assertSafeCachePath("build/temp/../secret"));
  assert.throws(() => pc.assertSafeCachePath("source/main.rs"));
  assert.equal(pc.assertSafeCachePath("build/temp/cargo"), "build/temp/cargo");
  assert.equal(pc.assertSafeCachePath("~/.cargo/registry/cache"), "~/.cargo/registry/cache");
});

test("runCli skips gracefully without credentials", async () => {
  const result = await pc.runCli(["restore", "linux-x64", "abc123", "build/temp/cargo"], {});
  assert.equal(result.ok, true);
  assert.equal(result.outcome, "skipped");
});
