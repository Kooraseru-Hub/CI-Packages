# Native compilation primitives

Node.js 24, no credentials and no external dependencies. GitHub Actions owns
cache transfer, scheduling and trust boundaries. These functions do not skip
compilation, execute consumer code, or publish anything.

- `cachePlan(root, specification, policy)`: derives a deterministic cache
  fingerprint from declared input file bytes and target policy. Optional
  cache declarations return empty outputs. Only disposable build directories
  and explicitly approved Cargo dependency caches are accepted.
- `workers(logical, bytes, perWorkerGiB, reserveGiB)`: conservative shared
  CPU/memory budget for one compiler invocation.
- `cacheState(exact, matched)`: distinguishes a cache miss, a prefix restore
  and an exact restore. Cache presence is not proof of successful compilation.

The caller must scope cache keys by runner image, architecture, fingerprint
and revision and continue running the compiler/checks on every restore.
Do not cache credentials, publication artifacts or user data.

Run `node --test packages/native/*.test.cjs` from this repository.
