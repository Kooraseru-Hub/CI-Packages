# Benchmark infrastructure

Shared, consumer-agnostic Node 24 primitives. Workload scripts, fixture builders,
trial schemas and publication targets belong to the consuming project. The
package does not schedule jobs, publish assets, or choose a destination.

- session.cjs: accepted-source authorization, explicit private-dedicated
  confirmation, private root verification before saved-only uploads, per-run
  upload/task budgets, serial execution, polling and deadline bounds. Only
  versions created in the same session can be executed. A failed session is
  not reusable. These checks are not a sandbox for untrusted JavaScript/Luau.
- cloud-request.cjs: shared quota pacing (15 s default, configurable down to
  12.5 s), bounded Retry-After/backoff for explicit 429 responses, no retry of
  ambiguous writes or 409 conflicts; no redirect following.
- task-logs.cjs: bounded pagination/size and workflow-command-safe diagnostics.
  Do not publish raw logs from externally supplied experiences.
- cache.cjs: content-addressed verified measurement storage, copied from the
  generic Networker cache contract. Explicit declared output allowlist, source
  object identity, destination and methodology, digest verification, no
  overwrite. Run node packages/benchmark/cache.cjs load|save from consumer root
  on accepted source with the storage package configured. Preserve the current
  identity format; Registry's historical source-tree-only cache uses a different
  format and must be migrated explicitly rather than interpreted as equivalent.
- heatmap.cjs: Registry's palette, median, transparent SVG and text primitives.
  Consumers own the axes, grouping and shared scales; never invent samples.

## Integration

Use checkout of CI-Packages at a full commit SHA into build/ci-packages, as
existing consumers do. In trusted credential-bearing benchmark entry points:

    const { open } = require(process.cwd() + "/build/ci-packages/packages/benchmark/session.cjs");
    const session = await open({ destination: { universeId, placeId }, maxTasks: 40 });
    const version = await session.upload(fixtureBytes);
    const lines = await session.runTask(version, trustedWorkloadScript);

Set CI_DEFAULT_BRANCH and ROBLOX_TEST_CONFIRM=private-dedicated in the protected
job. Give the API key only to the measurement step. Keep preparation, parsing,
rendering and publication outside credential-bearing steps where feasible.
Serialize workflows per benchmark destination; process-local pacing cannot
coordinate multiple independent runners or repositories sharing an owner quota.

## Migration and performance

Networker: replace request/upload/poll functions with session.cjs and switch
cache and heatmap primitives to this package. Registry: replace direct fetch,
saved upload and polling with the same session; preserve its existing
provisioned private destination and publication format. Include the pinned
shared package revision and benchmark workload/build inputs in the next cache
methodology. Treat this as an explicit one-time cache migration; do not silently
reuse a measurement under a changed identity.

Batch only workloads whose isolation semantics permit it. Networker cold-import
trials need fresh execution sessions (or independently verified equivalent
isolation); do not batch those simply to cut API calls. Keep per-task duration
under the Roblox engine limit. Do not alter sample precision or validation to
obtain better performance numbers.

## External submissions (design only, disabled)

Roblox currently documents Luau Execution task creation, polling and logs as
API-key/HttpService endpoints, not OAuth 2.0. See
https://create.roblox.com/docs/cloud/reference/features/luau-execution and
https://create.roblox.com/docs/cloud/auth/oauth2-reference.
A listed permission scope is not proof that a third-party app can authorize it.
No public submission endpoint, OAuth credential ingestion, or external execution
mode is enabled here.

If supported in the future, use an independently hosted confidential broker
with authorization code + PKCE/state, resource binding verified against Roblox,
explicit one-time consent and expiration, per-user rate/task quotas and
revocation. Keep credentials in memory only; never pass them through workflow
dispatch inputs, repository secrets, artifacts, logs, cache or public CI.
Return results privately to the requester and discard transient job data.
Do not use organization credentials to act on a submitter's place. Prefer
execution against an existing version with in-memory fixture injection if
supported, never upload over a user's existing place or call SavePlaceAsync.
Roblox-side task/log retention is outside our control; do not promise deletion.
Until then, a local runner using the creator's own restricted short-lived API
key is the safer alternative (not implemented by this trusted CI entry point).
