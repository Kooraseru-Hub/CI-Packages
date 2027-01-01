"use strict";

// Disposable, content-addressed persistent compilation cache layered on top of
// packages/storage/storage.cjs. Strictly separate from publication state in
// packages/storage/journal.cjs. Every remote object is immutable.

const fs = require("node:fs/promises");
const fss = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash, randomBytes } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const zlib = require("node:zlib");
const storageModule = require("../storage/storage.cjs");
const nativeCache = require("./cache.cjs");

const SCHEMA_VERSION = 1;
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA_RE = /^[a-f0-9]{64}$/;

function assertId(value, label) {
  if (typeof value !== "string" || !SAFE_ID_RE.test(value) || value === "." || value === "..")
    throw Error("Invalid cache " + label + ": " + value);
  return value;
}

// Reuse the exact path allowlist and safety checks from packages/native/cache.cjs.
function assertSafeCachePath(p) {
  if (typeof p !== "string" || !p) throw Error("Unsafe cache path: " + p);
  if (nativeCache.HOME.has(p)) return p;
  if (nativeCache.safe(p) && p.startsWith("build/temp/")) return p;
  throw Error("Cache path rejected by native cache allowlist: " + p);
}

function buildCompatKey({ runnerEnvironment, runnerImage, architecture, buildProfile, cacheKey }) {
  const parts = [runnerEnvironment, runnerImage, architecture, buildProfile, cacheKey];
  for (const part of parts) assertId(part, "compatibility component");
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function cachePrefix(target, compatKey) {
  return storageModule.key("cache/native/" + assertId(target, "target") + "/" + assertId(compatKey, "compatKey"));
}

function chunkSizeFor(maxObjectBytes, requested) {
  if (Number.isSafeInteger(requested) && requested > 0 && requested <= maxObjectBytes)
    return requested;
  // Store the entire archive as a single immutable object whenever it fits within maxObjectBytes.
  return maxObjectBytes;
}

function hasZstd() {
  try {
    execFileSync("zstd", ["--version"], { stdio: "ignore", timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

function validateTarEntry(line, allowedPrefixes) {
  if (!line) return;
  const type = line[0];
  if (type !== "-" && type !== "d") {
    throw Error("Rejected non-regular archive entry type '" + type + "': " + line);
  }
  const match = line.match(/\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\s+(.*)$/);
  if (!match) throw Error("Unrecognized tar listing line: " + line);
  const raw = match[1].trim();
  if (!raw || raw.startsWith("/") || raw.includes(" -> ") || raw.includes(" link to "))
    throw Error("Unsafe archive entry path: " + raw);
  const normalized = raw.replace(/^\.\//, "").replace(/\/+$/, "");
  if (!normalized || normalized === ".") return;
  const parts = normalized.split("/");
  if (parts.some(s => !s || s === "." || s === ".."))
    throw Error("Archive entry escapes target: " + raw);
  if (allowedPrefixes && allowedPrefixes.length > 0) {
    const allowed = allowedPrefixes.some(prefix => {
      const clean = prefix.replace(/^~\//, ".cargo-home/").replace(/\/+$/, "");
      return normalized === clean || normalized.startsWith(clean + "/");
    });
    if (!allowed) throw Error("Archive entry outside declared cache paths: " + raw);
  }
}

function validateArchive(archiveFile, compression, allowedPrefixes) {
  const flag = compression === "zstd" ? "--zstd" : "-z";
  const output = execFileSync("tar", [flag, "-tvf", archiveFile], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 300000,
  });
  for (const line of output.split(/\r?\n/)) {
    validateTarEntry(line, allowedPrefixes);
  }
}

// Preserves original file modification times so Cargo, CMake, and Ninja retain
// incremental compilation behavior after restoration.
function createArchive(root, declaredPaths, outputFile, compression) {
  const existing = [];
  for (const rel of declaredPaths) {
    assertSafeCachePath(rel);
    const full = rel.startsWith("~/")
      ? path.join(os.homedir(), rel.slice(2))
      : path.join(root, rel);
    if (fss.existsSync(full)) existing.push(rel);
  }
  if (!existing.length) return { created: false, paths: [], bytes: 0 };
  const tarArgs = ["-cf", "-", "--hard-dereference", "--numeric-owner", "--sort=name"];
  for (const rel of existing) {
    if (rel.startsWith("~/")) {
      const base = path.join(os.homedir(), ".cargo");
      const sub = rel.slice("~/.cargo/".length);
      tarArgs.push("-C", base, "--transform", "s|^|.cargo-home/|", sub);
    } else {
      tarArgs.push("-C", root, rel);
    }
  }
  if (compression === "zstd") {
    const args = ["--zstd", "-cf", outputFile, ...tarArgs.slice(2)];
    execFileSync("tar", args, { stdio: ["ignore", "ignore", "pipe"], timeout: 600000 });
  } else {
    const raw = execFileSync("tar", tarArgs, { maxBuffer: 512 * 1024 * 1024, timeout: 600000 });
    fss.writeFileSync(outputFile, zlib.gzipSync(raw, { level: 6 }));
  }
  return { created: true, paths: existing, bytes: fss.statSync(outputFile).size };
}

// Validate and extract into a private staging directory, then swap atomically
// with rollback so failed extraction never leaves partial or corrupt directories.
function extractArchive(root, archiveFile, compression, allowedPrefixes) {
  validateArchive(archiveFile, compression, allowedPrefixes);
  const flag = compression === "zstd" ? "--zstd" : "-z";
  const stage = fss.mkdtempSync(path.join(os.tmpdir(), "ci-cache-extract-"));
  const swapped = [];
  try {
    execFileSync(
      "tar",
      [flag, "-xf", archiveFile, "-C", stage, "--no-same-owner", "--no-same-permissions"],
      { stdio: ["ignore", "ignore", "pipe"], timeout: 600000 }
    );
    const nonce = randomBytes(8).toString("hex");
    for (const rel of allowedPrefixes) {
      assertSafeCachePath(rel);
      const isHome = rel.startsWith("~/");
      const staged = isHome
        ? path.join(stage, ".cargo-home", rel.slice("~/.cargo/".length))
        : path.join(stage, rel);
      if (!fss.existsSync(staged)) continue;
      const dest = isHome ? path.join(os.homedir(), rel.slice(2)) : path.join(root, rel);
      const parent = path.dirname(dest);
      fss.mkdirSync(parent, { recursive: true });
      const prepared = path.join(parent, "." + path.basename(dest) + ".new-" + nonce);
      const previous = path.join(parent, "." + path.basename(dest) + ".prev-" + nonce);
      fss.cpSync(staged, prepared, { recursive: true, dereference: false, preserveTimestamps: true });
      const hadPrevious = fss.existsSync(dest);
      if (hadPrevious) fss.renameSync(dest, previous);
      try {
        fss.renameSync(prepared, dest);
        swapped.push({ dest, previous: hadPrevious ? previous : null });
      } catch (err) {
        if (hadPrevious && fss.existsSync(previous)) fss.renameSync(previous, dest);
        fss.rmSync(prepared, { recursive: true, force: true });
        throw err;
      }
    }
    for (const entry of swapped) {
      if (entry.previous && fss.existsSync(entry.previous)) {
        fss.rmSync(entry.previous, { recursive: true, force: true });
      }
    }
  } catch (err) {
    for (const entry of swapped.reverse()) {
      fss.rmSync(entry.dest, { recursive: true, force: true });
      if (entry.previous && fss.existsSync(entry.previous)) {
        fss.renameSync(entry.previous, entry.dest);
      }
    }
    throw err;
  } finally {
    fss.rmSync(stage, { recursive: true, force: true });
  }
}

async function splitFile(archiveFile, chunkDir, maxChunkBytes) {
  const chunks = [];
  const handle = await fs.open(archiveFile, "r");
  try {
    const stat = await handle.stat();
    const total = stat.size;
    let offset = 0;
    let index = 0;
    while (offset < total) {
      const length = Math.min(maxChunkBytes, total - offset);
      const name = "chunk-" + String(index).padStart(4, "0") + ".bin";
      const dest = path.join(chunkDir, name);
      const hash = createHash("sha256");
      const out = await fs.open(dest, "w");
      try {
        const buf = Buffer.allocUnsafe(Math.min(4 * 1024 * 1024, length));
        let remaining = length;
        while (remaining > 0) {
          const toRead = Math.min(buf.length, remaining);
          const { bytesRead } = await handle.read(buf, 0, toRead, offset);
          if (bytesRead === 0) break;
          hash.update(buf.subarray(0, bytesRead));
          await out.write(buf, 0, bytesRead);
          offset += bytesRead;
          remaining -= bytesRead;
        }
      } finally {
        await out.close();
      }
      chunks.push({ index, name, bytes: length, sha256: hash.digest("hex") });
      index += 1;
    }
  } finally {
    await handle.close();
  }
  return chunks;
}

async function joinChunks(chunkFiles, destination) {
  const out = await fs.open(destination, "w");
  try {
    for (const file of chunkFiles) {
      const src = fss.createReadStream(file);
      for await (const chunk of src) {
        await out.write(chunk);
      }
    }
  } finally {
    await out.close();
  }
}

function listManifests(entries) {
  return entries
    .filter(item => item.key.endsWith("/manifest.json"))
    .sort((a, b) => {
      const ta = Date.parse(a.modified || "") || 0;
      const tb = Date.parse(b.modified || "") || 0;
      if (tb !== ta) return tb - ta;
      return b.key.localeCompare(a.key);
    });
}

async function saveCache({
  root, store, target, compatKey, paths, maxObjectBytes, chunkBytes,
  previousDigest, compression, skipIfRemoteExists = false,
}) {
  const started = performance.now();
  const codec = compression || (hasZstd() ? "zstd" : "gzip");
  const prefix = cachePrefix(target, compatKey);
  const existingEntries = await store.list(prefix);
  if (skipIfRemoteExists && listManifests(existingEntries).length > 0) {
    return {
      ok: true,
      outcome: "skipped-remote-exists",
      compressElapsedMs: 0,
      saveElapsedMs: Math.round(performance.now() - started),
      archiveBytes: 0,
      transferBytes: 0,
      chunks: 0,
    };
  }
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ci-native-cache-save-"));
  try {
    const archiveFile = path.join(tmp, codec === "zstd" ? "cache.tar.zst" : "cache.tar.gz");
    const compressStart = performance.now();
    const archived = createArchive(root, paths, archiveFile, codec);
    const compressElapsedMs = Math.round(performance.now() - compressStart);
    if (!archived.created) {
      return { ok: true, outcome: "empty", compressElapsedMs, saveElapsedMs: Math.round(performance.now() - started), archiveBytes: 0, transferBytes: 0, chunks: 0 };
    }
    const info = await storageModule.digest(archiveFile);
    if (previousDigest && previousDigest === info.sha256) {
      return { ok: true, outcome: "unchanged", contentSha256: info.sha256, compressElapsedMs, saveElapsedMs: Math.round(performance.now() - started), archiveBytes: info.bytes, transferBytes: 0, chunks: 0 };
    }
    if (existingEntries.some(e => e.key.includes("/" + info.sha256 + "/") && e.key.endsWith("/manifest.json"))) {
      return { ok: true, outcome: "unchanged", contentSha256: info.sha256, compressElapsedMs, saveElapsedMs: Math.round(performance.now() - started), archiveBytes: info.bytes, transferBytes: 0, chunks: 0 };
    }

    const chunkDir = path.join(tmp, "chunks");
    await fs.mkdir(chunkDir, { recursive: true });
    const chunks = await splitFile(archiveFile, chunkDir, chunkSizeFor(maxObjectBytes, chunkBytes));
    let transferBytes = 0;
    const uploadedChunks = [];
    const manifestPrefix = storageModule.key(prefix + "/" + info.sha256);
    for (const chunk of chunks) {
      const receipt = await store.put(manifestPrefix, path.join(chunkDir, chunk.name));
      transferBytes += receipt.bytes;
      uploadedChunks.push({ index: chunk.index, name: chunk.name, bytes: receipt.bytes, sha256: receipt.sha256, key: receipt.key });
    }
    const manifest = {
      schemaVersion: SCHEMA_VERSION,
      target,
      compatKey,
      compression: codec,
      paths: archived.paths,
      archiveBytes: info.bytes,
      contentSha256: info.sha256,
      createdAt: new Date().toISOString(),
      chunks: uploadedChunks,
    };
    const manifestFile = path.join(tmp, "manifest.json");
    await fs.writeFile(manifestFile, JSON.stringify(manifest, null, 2) + "\n");
    const manifestReceipt = await store.put(manifestPrefix, manifestFile);
    transferBytes += manifestReceipt.bytes;
    return {
      ok: true,
      outcome: "saved",
      manifestKey: manifestReceipt.key,
      contentSha256: info.sha256,
      compression: codec,
      compressElapsedMs,
      saveElapsedMs: Math.round(performance.now() - started),
      archiveBytes: info.bytes,
      transferBytes,
      chunks: uploadedChunks.length,
    };
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

async function tryRestoreManifest({ root, store, target, compatKey, paths, candidate, tmp }) {
  const expectedManifestSha = candidate.key.split("/").at(-2);
  if (!SHA_RE.test(expectedManifestSha || "")) throw Error("Invalid manifest key digest");
  const attemptDir = await fs.mkdtemp(path.join(tmp, "attempt-"));
  const manifestFile = path.join(attemptDir, "manifest.json");
  const manifestReceipt = await store.get(candidate.key, manifestFile, expectedManifestSha);
  const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8"));
  if (
    manifest.schemaVersion !== SCHEMA_VERSION || manifest.target !== target || manifest.compatKey !== compatKey ||
    !SHA_RE.test(manifest.contentSha256 || "") || !Array.isArray(manifest.chunks) || !manifest.chunks.length ||
    !["zstd", "gzip"].includes(manifest.compression)
  ) {
    throw Error("Incompatible or malformed cache manifest");
  }
  let transferBytes = manifestReceipt.bytes;
  const chunkFiles = [];
  const sortedChunks = [...manifest.chunks].sort((a, b) => a.index - b.index);
  for (let i = 0; i < sortedChunks.length; i += 1) {
    const chunk = sortedChunks[i];
    if (chunk.index !== i || !SHA_RE.test(chunk.sha256 || "") || typeof chunk.key !== "string") {
      throw Error("Invalid chunk metadata");
    }
    const chunkFile = path.join(attemptDir, "chunk-" + String(i).padStart(4, "0") + ".bin");
    const receipt = await store.get(chunk.key, chunkFile, chunk.sha256);
    transferBytes += receipt.bytes;
    chunkFiles.push(chunkFile);
  }
  const archiveFile = path.join(attemptDir, manifest.compression === "zstd" ? "cache.tar.zst" : "cache.tar.gz");
  await joinChunks(chunkFiles, archiveFile);
  const verifyStart = performance.now();
  const joined = await storageModule.digest(archiveFile);
  if (joined.sha256 !== manifest.contentSha256 || joined.bytes !== manifest.archiveBytes) {
    throw Error("Joined archive failed digest verification");
  }
  extractArchive(root, archiveFile, manifest.compression, paths);
  return {
    manifestKey: candidate.key,
    contentSha256: manifest.contentSha256,
    compression: manifest.compression,
    verifyElapsedMs: Math.round(performance.now() - verifyStart),
    archiveBytes: joined.bytes,
    transferBytes,
    chunks: sortedChunks.length,
  };
}

// Tries compatible snapshots newest-to-oldest, falling back to an older
// verified snapshot if the newest one is corrupted or incomplete.
async function restoreCache({ root, store, target, compatKey, paths }) {
  const started = performance.now();
  const prefix = cachePrefix(target, compatKey);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ci-native-cache-restore-"));
  const failures = [];
  try {
    const entries = await store.list(prefix);
    const candidates = listManifests(entries);
    if (!candidates.length) {
      return { ok: true, outcome: "miss", restoreElapsedMs: Math.round(performance.now() - started), archiveBytes: 0, transferBytes: 0, chunks: 0 };
    }
    for (let i = 0; i < candidates.length; i += 1) {
      try {
        const restored = await tryRestoreManifest({ root, store, target, compatKey, paths, candidate: candidates[i], tmp });
        return {
          ok: true,
          outcome: i === 0 ? "exact" : "fallback",
          ...restored,
          skippedCorrupt: failures.length,
          restoreElapsedMs: Math.round(performance.now() - started),
        };
      } catch (error) {
        failures.push({ key: candidates[i].key, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    return {
      ok: false,
      outcome: "corrupt",
      reason: failures[0]?.reason || "No valid cache snapshot found",
      failures,
      restoreElapsedMs: Math.round(performance.now() - started),
    };
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

async function checkRemote({ store, target, compatKey }) {
  const started = performance.now();
  const prefix = cachePrefix(target, compatKey);
  const entries = await store.list(prefix);
  const manifests = listManifests(entries);
  return {
    ok: true,
    outcome: manifests.length > 0 ? "exists" : "missing",
    count: manifests.length,
    checkElapsedMs: Math.round(performance.now() - started),
  };
}

async function runCli(args = process.argv.slice(2), env = process.env) {
  const [operation, arg1, arg2, arg3] = args;
  const root = process.cwd();
  if (operation === "extract") {
    if (!arg1 || !arg2 || !arg3) throw Error("Usage: persistent-cache.cjs extract <archive> <zstd|gzip> <path1,path2,...>");
    const paths = arg3.split(",").map(s => s.trim()).filter(Boolean);
    for (const p of paths) assertSafeCachePath(p);
    extractArchive(root, arg1, arg2, paths);
    return emit({ ok: true, outcome: "extracted", paths }, env);
  }
  const [target, compatKey, pathsArg] = [arg1, arg2, arg3];
  if (!["restore", "save", "check"].includes(operation) || !target || !compatKey || !pathsArg) {
    throw Error("Usage: persistent-cache.cjs <restore|save|check> <target> <compatKey> <path1,path2,...> | extract <archive> <zstd|gzip> <path1,path2,...>");
  }
  const paths = pathsArg.split(",").map(s => s.trim()).filter(Boolean);
  for (const p of paths) assertSafeCachePath(p);
  const repo = env.GITHUB_REPOSITORY;

  if (!env.RCLONE_OAUTH || !env.RCLONE_CLIENT_SECRET || !env.RCLONE_CLIENT_ID) {
    return emit({ ok: true, outcome: "skipped", reason: "Persistent storage credentials not supplied" }, env);
  }
  if (env.GITHUB_ACTIONS === "true" && (env.GITHUB_EVENT_NAME !== "push" || env.GITHUB_REF !== "refs/heads/" + env.STORAGE_DEFAULT_BRANCH)) {
    return emit({ ok: true, outcome: "skipped", reason: "Persistent cache requires trusted default-branch push" }, env);
  }
  try {
    const snapshot = env.STORAGE_POLICY_FILE
      ? JSON.parse(await fs.readFile(env.STORAGE_POLICY_FILE, "utf8"))
      : await storageModule.load(repo);
    const result = await storageModule.withDrive(snapshot, repo, store => {
      if (operation === "check") {
        return checkRemote({ store, target, compatKey });
      }
      if (operation === "restore") {
        return restoreCache({ root, store, target, compatKey, paths });
      }
      return saveCache({
        root,
        store,
        target,
        compatKey,
        paths,
        maxObjectBytes: snapshot.config.policy.maxObjectBytes,
        previousDigest: env.CI_PERSISTENT_CACHE_CONTENT_SHA256 || "",
        skipIfRemoteExists: env.CI_PERSISTENT_CACHE_SKIP_ON_HIT === "true" && env.CI_NATIVE_CACHE_HIT === "true",
      });
    }, env);
    return emit(result, env);
  } catch (error) {
    return emit({ ok: false, outcome: "error", reason: error instanceof Error ? error.message : String(error) }, env);
  }
}

async function emit(result, env) {
  console.log(JSON.stringify(result));
  if (env.GITHUB_OUTPUT) {
    const lines = [
      "outcome=" + result.outcome,
      "content_sha256=" + (result.contentSha256 || ""),
      "result=" + JSON.stringify(result),
    ];
    await fs.appendFile(env.GITHUB_OUTPUT, lines.join("\n") + "\n");
  }
  return result;
}

module.exports = {
  SCHEMA_VERSION,
  assertSafeCachePath,
  buildCompatKey,
  cachePrefix,
  chunkSizeFor,
  validateTarEntry,
  validateArchive,
  createArchive,
  extractArchive,
  splitFile,
  joinChunks,
  listManifests,
  checkRemote,
  saveCache,
  restoreCache,
  runCli,
};

if (require.main === module) {
  runCli().catch(error => {
    console.log(JSON.stringify({ ok: false, outcome: "error", reason: error.message }));
  });
}
