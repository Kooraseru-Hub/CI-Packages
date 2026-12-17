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
No public submission endpoint or OAuth credential ingestion is enabled here.
The separate caller-owned reusable workflow below uses the caller's own API key.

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
## Caller-owned reusable workflow (initial implementation)

Users run the public reusable workflow from their own PRIVATE GitHub repository,
on a manual dispatch of its default branch. They create a scoped expiring
Roblox API key in their own GitHub Actions secrets, never in a dispatch input.
They manually install reviewed fixtures in a dedicated private root place and
provide its existing saved version. This mode cannot upload saved versions.
Each dispatch runs once; rerunning the same workflow attempt is rejected.
A new dispatch is explicit authorization for a new run.

The caller's repository contains benchmark-plan.json:

    {"version":1,"tasks":[{"name":"probe","script":"benchmark/probe.luau"}]}

Each reviewed Luau script prints one or more structured numeric observations,
e.g. print('BENCHMARK_RESULT {"metric":"encode","value":12,"unit":"ns/op"}').
Only validated metric identifiers, finite values and known units enter the
private caller's GitHub job summary; arbitrary remote log text is not printed.
This is not an untrusted-script sandbox: the caller must review their own
Luau and use a disposable experience with no production data or services.

Example caller workflow (replace PINNED_COMMIT with the reviewed full SHA):

    name: Benchmark
    on:
      workflow_dispatch:
    jobs:
      measure:
        uses: Kooraseru-Hub/CI-Packages/.github/workflows/benchmark.yml@PINNED_COMMIT
        with:
          universe-id: "123"
          place-id: "456"
          version-id: "1"
          confirm-private-destination: true
        secrets:
          roblox-api-key: ${{ secrets.ROBLOX_API_KEY }}

No organization secret, central job, cache, artifact upload, repository write
or third-party credential store is involved. GitHub retains its own caller-side
job summary and workflow records; Roblox retains execution records according
to its policy. The key remains in the caller's GitHub secret store until they
remove it; the workflow does not have permission to delete it. Automatic
masking is defense in depth, not a substitute for never printing credentials.
The caller must revoke/delete their key when finished.

The next step for turnkey Networker/Registry comparisons is packaging their
reviewed fixtures and adapting their result protocols, not accepting arbitrary
keys in our repository. Roblox's documented binary input feature can provide
RBXM fixtures in memory through SerializationService:DeserializeInstancesAsync
without saved-place uploads (see Roblox/open-cloud-execution-binary-payloads-example).
A binary-only session is implemented below. Live execution and consumer migration remain unverified.

## Local PR execution (feasibility gate)

For pre-merge benchmarks, use a local place file and Studio's documented RunScript CLI rather than publishing a saved place or Creator Store asset. The local runner uses no Roblox or storage credentials and requires an explicit completion marker. Its measurements must identify the Studio build and runner and must not be mixed with Open Cloud samples. No claim of universal moderation immunity is made; the objective is to eliminate asset/place submission from this testing path.

The Local Studio benchmark feasibility workflow exercises a signed Roblox installer on an ephemeral GitHub-hosted Windows runner, followed by a small unpublished local-place benchmark. Login-free Studio execution on this host is not assumed to work until the smoke job succeeds. Do not fall back to account cookies, public PR secrets, or saved uploads when the smoke test fails. Persistent self-hosted machines are not appropriate for arbitrary public PR code. Consumer migration and result publication are gated on a successful live probe.

## Binary-only backend (experimental)

Use `openBinary` from binary.cjs with a dedicated private root place and an existing, explicitly pinned saved version. Call `session.runTask(rbxmBytes, trustedScript)` once per isolated task. It creates a temporary input, sends bytes to the returned HTTPS URL without the Roblox credential, and binds the resource to the task. There is no saved-place upload method. The input submission deadline is at most 14 minutes, conservatively below the documented 15-minute validity window. Roblox retains execution records; no moderation exemption or guaranteed deletion is claimed.

The smoke builds a small binary ModuleScript using the existing model writer, deserializes it via SerializationService in the engine, requires it, checks its result and retains only a numeric receipt. It does not call SavePlaceAsync or create a place version. A successful mock run does not establish live compatibility.

Before labeling a same-repository PR `benchmark-live`, configure the GitHub environment `benchmark-binary-smoke` with required reviewers (review each exact revision; disallow self-approval where practical), a dedicated short-lived `ROBLOX_BENCHMARK_SMOKE_KEY` environment secret limited to reading and executing in a disposable private root place, and environment variables `BENCHMARK_UNIVERSE`, `BENCHMARK_PLACE`, `BENCHMARK_VERSION`. Do not reuse the broad organization publishing key. Do not grant place publishing, asset publishing, data-store or production permissions. The workflow cannot enforce the environment's reviewer configuration; that is a prerequisite. No fork execution is supported. For normal PR benchmarks, isolate the credential-bearing executor from PR-controlled code; this one-task reviewed smoke is not general PR authorization. The Studio probe is manual-only after observing the unauthenticated login barrier.

## Reviewer-submitted Studio results

See [the submission validation contract](STUDIO-SUBMISSIONS.md). This is independent of the caller-owned Open Cloud workflow.

## Reviewed pre-merge binary sessions

A benchmark can itself be introduced or modified in a PR. Consumers may use
the explicit `openBinary({reviewedPr: {pr, base, head}, destination, version,
maxTasks: 16})` mode from trusted, accepted-source executor code after exact-pair
admission and approval. This mode accepts the actual workflow_run or
workflow_dispatch event, never a fabricated event name. All IDs in reviewedPr
are strings. The accepted workflow must supply matching BENCHMARK_PR,
BENCHMARK_BASE, BENCHMARK_HEAD, BENCHMARK_HEAD_REPOSITORY,
BENCHMARK_BASE_BRANCH and BENCHMARK_REVIEWED_PR=true only after verifying the
current same-repository pair and effective role/review policy. The base must
match the accepted workflow SHA and default-branch ref.

For an explicitly dispatched candidate benchmark, reuse the existing
ROBLOX_TEST_API_KEY binding from the organization's approved credential, the
existing protected test environment, and accepted repository configuration
for the dedicated private root place and pinned version. No additional
repository secret or destination variables are required. Require Write+
dispatcher and rerun actors, successful exact-head CI, a same-repository
candidate, no outstanding eligible changes request, and repeat admission
immediately before execution. The API key stays in the accepted host's HTTP
client, never in the model, workload, signed-upload request or returned logs.
The existing credential must be suitable for the dedicated benchmark place;
prefer least privilege. The caller must ensure that the place contains no
production data, live game logic or privileged service configuration.

The legacy isolated ROBLOX_PR_BENCHMARK_KEY binding remains supported for
consumers needing independent protected-environment review or reviewed
automatic execution. Both bindings together are rejected. Automatic callers
cannot use the shared test credential in candidate mode. Do not execute
candidate Node, shell, workflow or configuration code on the credential-bearing
host. Prepare candidate Luau/fixture bytes without credentials, then treat
them as data in the accepted-source executor. This transport is not a sandbox
for Roblox Luau and these environment bindings do not prove authorization.
Candidate code must be intentionally authorized for execution by a maintainer
under the consumer policy.

Candidate result logs are untrusted: parse and bound structured records with
accepted-source parsers; never forward arbitrary logs or enable diagnostics.
This mode has a 16-task ceiling, no saved-place upload method, and preserves
signed-upload credential separation, privacy rechecks, deadlines and quota
pacing. Candidate-only workloads should be identified separately from paired
base/head measurements; never fabricate a baseline for a new metric. The
consumer owns fixture construction, result schema, scheduling and publication.

Rollout: land these primitives first, then wire Template admission and
Roblox-Scaffold's reviewed pre-merge workflow, then migrate Networker. Live
engine verification is still required; mocked transport tests do not
establish sandboxing or engine compatibility.
