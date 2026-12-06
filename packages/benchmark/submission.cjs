"use strict";

const {createHash} = require("node:crypto");

const sha = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const engine = /^\d+\.\d+\.\d+\.\d+$/;
const login = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const repo = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const positive = value => Number.isSafeInteger(value) && value > 0;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const validText = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value);
const allowed = new Set(["triage", "write", "maintain", "admin"]);

// Context and collaborator permissions must come from GitHub, not the submitter.
// The consumer verifies the fixture artifact's trusted workflow and immutable identity.
function validateContext(manifest, context) {
    if (!manifest || manifest.version !== 1 || !positive(manifest.schemaVersion) ||
        !positive(manifest.fixtureVersion) || !repo.test(manifest.repository || "") ||
        !positive(manifest.pr) || !sha.test(manifest.base || "") || !sha.test(manifest.head || "") ||
        !sha.test(manifest.builder || "") || !digest.test(manifest.fixture || "") ||
        !digest.test(manifest.placeSha256 || "") || !validText(manifest.scope) ||
        !Array.isArray(manifest.cases) || !manifest.cases.length ||
        !manifest.cases.every(c => validText(c.id) && positive(c.trials) && c.trials <= 1000 &&
            positive(c.samples) && c.samples <= 100000 && validText(c.unit)) ||
        new Set(manifest.cases.map(c => c.id)).size !== manifest.cases.length)
        throw Error("Invalid trusted fixture manifest");
    for (const field of ["repository", "pr", "base", "head", "builder", "schemaVersion", "fixtureVersion", "scope"])
        if (manifest[field] !== context?.[field]) throw Error("Fixture context mismatch: " + field);
    if (!positive(context.run) || !positive(context.artifact) || !digest.test(context.manifestSha256 || ""))
        throw Error("Missing trusted artifact identity");
}

function validateSubmission({manifestBytes, placeBytes, rawBytes, context, provenance, parse}) {
    if (!Buffer.isBuffer(manifestBytes) || manifestBytes.length > 1024 * 1024 ||
        !Buffer.isBuffer(placeBytes) || !placeBytes.length || !Buffer.isBuffer(rawBytes) ||
        !rawBytes.length || rawBytes.length > 8 * 1024 * 1024 || typeof parse !== "function")
        throw Error("Invalid submission input");
    if (hash(manifestBytes) !== context?.manifestSha256) throw Error("Manifest digest mismatch");
    const manifest = JSON.parse(manifestBytes.toString("utf8"));
    validateContext(manifest, context);
    if (hash(placeBytes) !== manifest.placeSha256) throw Error("Place digest mismatch");
    if (!login.test(provenance?.actor || "") || !allowed.has(provenance.permission) ||
        !positive(provenance.run) || !positive(provenance.attempt) ||
        provenance.repository !== manifest.repository || !sha.test(provenance.workflowSha || ""))
        throw Error("Unauthorized or invalid submission provenance");
    const result = parse(rawBytes.toString("utf8"), manifest);
    if (!result || result.fixture !== manifest.fixture || result.schemaVersion !== manifest.schemaVersion ||
        result.fixtureVersion !== manifest.fixtureVersion || result.scope !== manifest.scope ||
        !engine.test(result.engine || "") ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(result.session || "") ||
        !Array.isArray(result.cases) || result.cases.length !== manifest.cases.length ||
        new Set(result.cases.map(c => c.id)).size !== result.cases.length)
        throw Error("Invalid result identity or incomplete case inventory");
    const cases = manifest.cases.map(spec => {
        const row = result.cases.find(c => c.id === spec.id);
        if (!row || !Array.isArray(row.trials) || !row.trials.length || row.trials.length > spec.trials)
            throw Error("Missing or incomplete case: " + spec.id);
        const trials = row.trials.map((trial, i) => {
            if (trial.trial !== i + 1) throw Error("Invalid trial order: " + spec.id);
            if (trial.error !== undefined) {
                if (typeof trial.error !== "string" || !trial.error.trim() || trial.error.length > 4000 ||
                    i !== row.trials.length - 1 || trial.values !== undefined)
                    throw Error("Invalid terminal failure: " + spec.id);
                return {trial: i + 1, error: trial.error};
            }
            if (!Array.isArray(trial.values) || trial.values.length !== spec.samples ||
                !trial.values.every(n => typeof n === "number" && Number.isFinite(n) && n > 0))
                throw Error("Invalid raw samples: " + spec.id);
            return {trial: i + 1, values: trial.values};
        });
        const failed = trials.at(-1).error !== undefined;
        if (!failed && trials.length !== spec.trials) throw Error("Incomplete trials: " + spec.id);
        return {id: spec.id, unit: spec.unit, status: failed ? "failed" : "measured", trials};
    });
    return {
        version: 1, provenance: "reviewer-submitted-studio", executionAttestedBy: provenance.actor,
        repository: manifest.repository, pr: manifest.pr, base: manifest.base, head: manifest.head,
        builder: manifest.builder, scope: manifest.scope, schemaVersion: manifest.schemaVersion,
        fixtureVersion: manifest.fixtureVersion, fixture: manifest.fixture, engine: result.engine,
        session: result.session, complete: cases.every(c => c.status === "measured"), cases,
        fixtureArtifact: {run: context.run, artifact: context.artifact, manifestSha256: context.manifestSha256,
            placeSha256: manifest.placeSha256},
        submission: {actor: provenance.actor, permission: provenance.permission, run: provenance.run,
            attempt: provenance.attempt, workflowSha: provenance.workflowSha, rawSha256: hash(rawBytes)},
    };
}

module.exports = {validateSubmission, hash};
