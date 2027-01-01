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
  let seq = 0;
  return {
    objects,
    store: storage({
      async put(file, k) {
        const data = await fs.readFile(file);
        seq += 1;
        const ts = new Date(Date.UTC(2027, 0, 1, 0, 0, seq)).toISOString();
        objects.set(k, { data, modified: ts });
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

test("persistent cache preserves real mtimes, uses single object when small, skips on hit, and falls back when newest snapshot is corrupt", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pc-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cacheDir = path.join(root, "build/temp/cargo");
  await fs.mkdir(cacheDir, { recursive: true });
  const depFile = path.join(cacheDir, "dep.rlib");
  await fs.writeFile(depFile, require("node:crypto").randomBytes(4096));
  const expectedMtime = new Date("2026-11-15T12:34:56.000Z");
  await fs.utimes(depFile, expectedMtime, expectedMtime);
  await fs.writeFile(path.join(cacheDir, "meta.rmeta"), Buffer.from("snapshot-1"));

  const { store, objects } = memoryTransport(64 * 1024);
  const paths = ["build/temp/cargo"];
  const compatKey = pc.buildCompatKey({
    runnerEnvironment: "github-hosted",
    runnerImage: "20261129.29.1",
    architecture: "x86_64",
    buildProfile: "release",
    cacheKey: "abc123",
  });

  // checkRemote distinguishes missing vs existing snapshots without downloading archives.
  assert.equal((await pc.checkRemote({ store, target: "linux-x64", compatKey: "nope" })).outcome, "missing");

  // Fits in maxObjectBytes -> single immutable object.
  const first = await pc.saveCache({
    root, store, target: "linux-x64", compatKey, paths,
    maxObjectBytes: 64 * 1024, compression: "gzip",
  });
  assert.equal(first.ok, true);
  assert.equal(first.outcome, "saved");
  assert.equal(first.chunks, 1);
  assert.equal((await pc.checkRemote({ store, target: "linux-x64", compatKey })).outcome, "exists");

  // Skip compression & upload on GitHub cache hit when remote snapshot exists.
  const skipped = await pc.saveCache({
    root, store, target: "linux-x64", compatKey, paths,
    maxObjectBytes: 64 * 1024, compression: "gzip",
    skipIfRemoteExists: true,
  });
  assert.equal(skipped.outcome, "skipped-remote-exists");
  assert.equal(skipped.compressElapsedMs, 0);
  assert.equal(skipped.transferBytes, 0);

  // Save a second newer snapshot (multi-chunk) and corrupt one of its chunks.
  await fs.writeFile(path.join(cacheDir, "meta.rmeta"), Buffer.from("snapshot-2"));
  const second = await pc.saveCache({
    root, store, target: "linux-x64", compatKey, paths,
    maxObjectBytes: 64 * 1024, chunkBytes: 256, compression: "gzip",
  });
  assert.equal(second.outcome, "saved");
  assert.ok(second.chunks > 1);
  for (const [k, v] of objects) {
    if (k.includes("/" + second.contentSha256 + "/") && k.endsWith(".bin")) {
      v.data = Buffer.from("corrupted-chunk");
      break;
    }
  }

  // Restore should skip the corrupt newest snapshot and fall back to snapshot-1, preserving real mtime.
  await fs.rm(cacheDir, { recursive: true, force: true });
  const restored = await pc.restoreCache({ root, store, target: "linux-x64", compatKey, paths });
  assert.equal(restored.ok, true);
  assert.equal(restored.outcome, "fallback");
  assert.equal(restored.skippedCorrupt, 1);
  assert.equal(fss.readFileSync(path.join(cacheDir, "meta.rmeta"), "utf8"), "snapshot-1");
  const actualMtimeMs = fss.statSync(depFile).mtimeMs;
  assert.ok(Math.abs(actualMtimeMs - expectedMtime.getTime()) < 2000, "mtime was not preserved: " + actualMtimeMs);

  // If ALL snapshots are corrupt, returns ok:false / outcome:'corrupt' without partial files.
  for (const [k, v] of objects) {
    if (k.includes("/" + first.contentSha256 + "/") && k.endsWith(".bin")) {
      v.data = Buffer.from("corrupted-first");
      break;
    }
  }
  await fs.writeFile(path.join(cacheDir, "sentinel.txt"), "existing-good");
  const allCorrupt = await pc.restoreCache({ root, store, target: "linux-x64", compatKey, paths });
  assert.equal(allCorrupt.ok, false);
  assert.equal(allCorrupt.outcome, "corrupt");
  assert.equal(fss.readFileSync(path.join(cacheDir, "sentinel.txt"), "utf8"), "existing-good");
});

test("buildCompatKey changes when runner environment, image, arch, profile, or cacheKey changes", () => {
  const base = {
    runnerEnvironment: "github-hosted",
    runnerImage: "20261129.29.1",
    architecture: "x86_64",
    buildProfile: "release",
    cacheKey: "abc123",
  };
  const h = pc.buildCompatKey(base);
  assert.notEqual(h, pc.buildCompatKey({ ...base, runnerEnvironment: "self-hosted" }));
  assert.notEqual(h, pc.buildCompatKey({ ...base, runnerImage: "20270101.1.0" }));
  assert.notEqual(h, pc.buildCompatKey({ ...base, architecture: "aarch64" }));
  assert.notEqual(h, pc.buildCompatKey({ ...base, buildProfile: "debug" }));
  assert.notEqual(h, pc.buildCompatKey({ ...base, cacheKey: "def456" }));
});

test("archive creation dereferences hardlinks and preserves executable mode", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pc-hardlink-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const depsDir = path.join(root, "build/temp/cargo/release/deps");
  const outDir = path.join(root, "build/temp/cargo/release");
  await fs.mkdir(depsDir, { recursive: true });
  const original = path.join(depsDir, "libdemo-abc123.rlib");
  const hardlink = path.join(outDir, "libdemo.rlib");
  const script = path.join(depsDir, "build-script-build");
  await fs.writeFile(original, "compiled-rlib-bytes");
  await fs.link(original, hardlink);
  await fs.writeFile(script, "#!/bin/sh\necho ok\n", { mode: 0o755 });

  const archive = path.join(root, "cache.tar.gz");
  const created = pc.createArchive(root, ["build/temp/cargo"], archive, "gzip");
  assert.equal(created.created, true);

  // Validator rejects raw hardlinks but accepts the archive created with --hard-dereference.
  assert.throws(
    () => pc.validateTarEntry("hrw-r--r-- 0/0 0 2026-01-01 00:00 build/temp/cargo/release/libdemo.rlib link to build/temp/cargo/release/deps/libdemo-abc123.rlib", ["build/temp/cargo"]),
    /non-regular/
  );
  pc.validateArchive(archive, "gzip", ["build/temp/cargo"]);

  await fs.rm(path.join(root, "build"), { recursive: true, force: true });
  pc.extractArchive(root, archive, "gzip", ["build/temp/cargo"]);
  assert.equal(fss.readFileSync(original, "utf8"), "compiled-rlib-bytes");
  assert.equal(fss.readFileSync(hardlink, "utf8"), "compiled-rlib-bytes");
  assert.equal((fss.statSync(script).mode & 0o100) !== 0, true, "executable bit lost after extract");
});

test("archive entry validator rejects traversal, absolute paths, and symlinks", () => {
  assert.throws(() => pc.validateTarEntry("lrwxrwxrwx 0/0 0 2026-01-01 00:00 build/temp/cargo/link -> /etc/passwd", ["build/temp/cargo"]), /non-regular/);
  assert.throws(() => pc.validateTarEntry("-rw-r--r-- 0/0 10 2026-01-01 00:00 /etc/passwd", ["build/temp/cargo"]), /Unsafe/);
  assert.throws(() => pc.validateTarEntry("-rw-r--r-- 0/0 10 2026-01-01 00:00 build/temp/cargo/../../secret", ["build/temp/cargo"]), /escapes/);
  assert.throws(() => pc.validateTarEntry("-rw-r--r-- 0/0 10 2026-01-01 00:00 source/main.rs", ["build/temp/cargo"]), /outside declared/);
  pc.validateTarEntry("-rw-r--r-- 0/0 10 2026-01-01 00:00 build/temp/cargo/dep.rlib", ["build/temp/cargo"]);
  pc.validateTarEntry("drwxr-xr-x 0/0 0 2026-01-01 00:00 build/temp/cargo/", ["build/temp/cargo"]);
});

test("assertSafeCachePath reuses native/cache.cjs allowlist", () => {
  assert.throws(() => pc.assertSafeCachePath("/tmp/x"));
  assert.throws(() => pc.assertSafeCachePath("build/temp/../secret"));
  assert.throws(() => pc.assertSafeCachePath("source/main.rs"));
  assert.throws(() => pc.assertSafeCachePath("~/.cargo/credentials.toml"));
  assert.equal(pc.assertSafeCachePath("build/temp/cargo"), "build/temp/cargo");
  assert.equal(pc.assertSafeCachePath("~/.cargo/registry/cache"), "~/.cargo/registry/cache");
});

test("runCli skips gracefully without credentials", async () => {
  const result = await pc.runCli(["restore", "linux-x64", "abc123", "build/temp/cargo"], {});
  assert.equal(result.ok, true);
  assert.equal(result.outcome, "skipped");
});
