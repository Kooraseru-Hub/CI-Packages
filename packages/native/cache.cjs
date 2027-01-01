"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

// Only explicitly approved dependency directories or disposable workspace
// intermediates are cacheable. Never cache home directories, tokens or git config.
const HOME = new Set(["~/.cargo/registry/index", "~/.cargo/registry/cache", "~/.cargo/git/db"]);
const safe = p => typeof p === "string" && p.split("/").every(s => /^[\w.-]+$/.test(s) && s !== "." && s !== "..");
function regular(root, relative) {
  if (!safe(relative)) throw Error("Unsafe native input: " + relative);
  let file = root;
  for (const part of relative.split("/")) {
    file = path.join(file, part);
    if (fs.lstatSync(file).isSymbolicLink()) throw Error("Native input traverses a symlink: " + relative);
  }
  if (!fs.lstatSync(file).isFile()) throw Error("Expected native input file: " + relative);
  return file;
}

function cachePlan(root, specification, policy) {
  if (specification === undefined) return { cache_paths: "", cache_key: "" };
  const { paths, inputs } = specification;
  if (!Array.isArray(paths) || !paths.length || new Set(paths).size !== paths.length ||
      !paths.every(p => HOME.has(p) || (safe(p) && p.startsWith("build/temp/"))) ||
      !Array.isArray(inputs) || !inputs.length || !inputs.every(p => typeof p === "string" &&
        /^[\w./*-]+$/.test(p) && !p.split("/").some(s => s === ".." || s === ".") && !p.startsWith("/")))
    throw Error("Invalid native cache declaration");
  const files = new Set([policy]);
  for (const pattern of inputs) {
    const matches = fs.globSync(pattern, { cwd: root, exclude: ["build/**", "dependencies/managed/**", ".git/**"] });
    if (!matches.length) throw Error("Native cache input matched no files: " + pattern);
    for (const file of matches) files.add(file.split(path.sep).join("/"));
  }
  const hash = createHash("sha256").update(JSON.stringify({ paths, inputs }));
  for (const file of [...files].sort())
    hash.update(file + "\0").update(fs.readFileSync(regular(root, file))).update("\0");
  return { cache_paths: paths.join("\n"), cache_key: hash.digest("hex") };
}

function workers(logical, bytes, perWorkerGiB = 2, reserveGiB = 2) {
  if (!Number.isSafeInteger(logical) || logical < 1 ||
      ![bytes, perWorkerGiB, reserveGiB].every(n => typeof n === "number" && Number.isFinite(n) && n > 0))
    throw Error("Invalid native worker budget");
  return Math.max(1, Math.min(logical, Math.floor((bytes / 1024 ** 3 - reserveGiB) / perWorkerGiB)));
}

function cacheState(exact, matched) {
  if (exact === "true" && !matched) throw Error("Exact cache hit without matched key");
  return { cacheExactHit: exact === "true", cacheRestored: Boolean(matched), cacheMatchedKey: matched || null };
}

module.exports = { cachePlan, workers, cacheState, regular, HOME, safe };
