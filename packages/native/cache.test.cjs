"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { cachePlan, workers, cacheState } = require("./cache.cjs");
test("cache keys bind policy and dependency inputs, not unrelated source changes", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "native-cache-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "policy.toml"), "target = 'a'");
  fs.writeFileSync(path.join(root, "Cargo.lock"), "first");
  const spec = { paths: ["build/temp/cargo", "~/.cargo/registry/cache"], inputs: ["**/Cargo.lock"] };
  const first = cachePlan(root, spec, "policy.toml");
  fs.writeFileSync(path.join(root, "main.rs"), "changed");
  assert.deepEqual(cachePlan(root, spec, "policy.toml"), first);
  fs.writeFileSync(path.join(root, "Cargo.lock"), "second");
  assert.notEqual(cachePlan(root, spec, "policy.toml").cache_key, first.cache_key);
  fs.writeFileSync(path.join(root, "policy.toml"), "target = 'b'");
  assert.notEqual(cachePlan(root, spec, "policy.toml").cache_key, first.cache_key);
  assert.throws(() => cachePlan(root, { ...spec, paths: ["~/.ssh"] }, "policy.toml"), /Invalid native cache/);
  assert.throws(() => cachePlan(root, { ...spec, paths: ["build/temp/../secret"] }, "policy.toml"), /Invalid native cache/);
  assert.throws(() => cachePlan(root, { ...spec, inputs: ["missing.lock"] }, "policy.toml"), /matched no files/);
  assert.deepEqual(cachePlan(root, undefined, "policy.toml"), { cache_paths: "", cache_key: "" });
});
test("worker budget is capped by memory and available CPUs", () => {
  assert.equal(workers(16, 8 * 1024 ** 3), 3);
  assert.equal(workers(2, 32 * 1024 ** 3), 2);
  assert.equal(workers(8, 2 * 1024 ** 3), 1);
  assert.throws(() => workers(0, 1), /Invalid/);
});
test("prefix restores are warm, not exact hits", () => {
  assert.deepEqual(cacheState("false", "prior"), { cacheExactHit: false, cacheRestored: true, cacheMatchedKey: "prior" });
  assert.deepEqual(cacheState("", ""), { cacheExactHit: false, cacheRestored: false, cacheMatchedKey: null });
  assert.throws(() => cacheState("true", ""), /without matched/);
});
