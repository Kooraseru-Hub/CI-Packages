# Reviewer-submitted Studio measurements

The submission validator is a consumer-agnostic, dependency-free primitive. It
does not run Studio, authorize a GitHub user, fetch a fixture or publish a result.
A trusted workflow on accepted source must perform those operations.

1. Prepare an immutable fixture artifact for the exact same-repository PR base
   and head, using a trusted builder. Include the place and a manifest with
   version, schemaVersion, fixtureVersion, repository, pr, base, head, builder,
   fixture (SHA-256 identity embedded in the place), placeSha256, scope and
   cases (id, trials, samples, unit). Retain the manifest digest and artifact
   identity from the trusted preparation run. Never trust a submitted manifest.
2. An authorized contributor opens the place locally in authenticated Studio,
   starts a real client/server playtest and submits the structured measurement
   output. No Roblox credentials enter GitHub. Preserve raw observations,
   not only medians. A terminal adapter error can be retained as diagnostic
   evidence but is not a measured case.
3. On accepted source, resolve the current PR and its exact base/head from
   GitHub. Verify the preparation run, artifact identity, builder revision
   and manifest digest; obtain the submitter's current repository permission
   from GitHub. Do not execute submitted code or trust claimed actor names.
   Never interpolate submission text into a shell or workflow command.
4. Call validateSubmission from submission.cjs with the trusted manifestBytes,
   placeBytes, submitted rawBytes, trusted context (repository, pr, base, head,
   builder, schemaVersion, fixtureVersion, scope, run, artifact, manifestSha256)
   and provenance (repository, actor, permission, run, attempt, workflowSha).
   The consumer supplies a pure parser that checks its structured log protocol,
   session consistency and engine version on every record, returning fixture,
   schemaVersion, fixtureVersion, scope, engine, session and cases with raw
   trial values or terminal errors. The validator rejects missing cases and
   incomplete non-failed trials; complete is true only if every case measured.
5. Persist original raw bytes, validated receipt and fixture identity under an
   immutable submission identity. Use the receipt's rawSha256 for deduplication;
   never silently replace evidence. Reports must label these results as
   reviewer-submitted Studio measurements. The validator checks structure,
   attribution and consistency, not whether a person genuinely ran Studio.
   Do not compare with cloud codec results or mix Studio engine versions.

This primitive does not itself enable external submissions. The consumer owns
the authenticated ingestion workflow, artifact retention and report wiring.
