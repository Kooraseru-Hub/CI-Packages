# Persistent storage

A consumer-independent Node.js CLI using rclone as the initial transport. Requires Node 24, Git (for live policy resolution) and rclone on PATH. GitHub Actions owns scheduling, trust boundaries, installation, and temporary inter-job artifacts.

The organization owns `config/storage.json` in its public `.github` repository. Resolve one immutable policy revision before injecting credentials:

```sh
node /path/to/packages/storage/storage.cjs resolve > policy.json
export STORAGE_POLICY_FILE=policy.json
node /path/to/packages/storage/storage.cjs put artifacts/123/1 bundle.tar.gz
node /path/to/packages/storage/storage.cjs get <receipt-key> restored.tar.gz <receipt-sha256>
node /path/to/packages/storage/storage.cjs list artifacts
```

Set `GITHUB_REPOSITORY` and supply `RCLONE_CLIENT_ID`, `RCLONE_CLIENT_SECRET`, and `RCLONE_OAUTH` (the rclone token JSON). In Actions also set `STORAGE_DEFAULT_BRANCH` from repository metadata; invoke only from accepted default-branch pushes or explicit default-branch dispatches. The action does not make an untrusted workflow safe simply because this guard exists. Never grant secrets to fork PRs or run PR-controlled scripts in authenticated jobs.

A private temporary configuration is created for each operation and removed in a finally block. OAuth refresh can update that file during the operation. Google refresh tokens normally remain usable across jobs; if Google revokes or rotates the long-lived refresh token, reauthorize and replace the organization secret. No tokens or raw rclone diagnostic output are emitted. Only safe process environment fields are forwarded.

Objects live beneath the configured root and repository, keyed by prefix, SHA-256 and basename. Uploads use immutable copy, then retrieve and verify the actual bytes. Retrieval requires the digest and refuses to overwrite existing local files. Listing reports retention review candidates but never deletes files. Limits are per object, not aggregate storage budgets. No public links, sync, purge, or automatic deletion. The shared OAuth token is not a repository-level isolation boundary.

The `smoke <prefix>` operation writes and verifies a small deterministic probe. It intentionally leaves an immutable probe in the store. CI tests exercise an actual local rclone backend without credentials.


## Authoritative state journal

`journal.cjs` stores immutable, numbered, content-addressed state revisions under `state/live/revisions/`. Every committed revision is verified by retrieval; missing or duplicate sequence numbers and a stale expected digest fail closed. State consists of exact file bytes, not a Git branch. The CLI can initialize from an exported state directory, load it into a fresh directory, commit a replacement, prepare a two-phase public-branch publication, and recover a pending publication by comparing the actual public ref with the recorded before/after revisions. Pending receipt records are preserved even if the public branch update is interrupted. The JSON record adapter exposes verify/read/write for individual records. The implementation assumes **one serialized writer**; it is not a distributed compare-and-swap service. All consumer writer workflows must share a workflow-level concurrency group, must not permit older source revisions to write, and must not mutate the remote outside the journal. PR jobs must use fixtures, not this credentialed adapter. A duplicate generation is a hard error requiring reconciliation, not an invitation to pick the most recently modified file. A complete successful migration must be verified by restoring the initial snapshot before deleting a legacy ref. No automatic deletion.
