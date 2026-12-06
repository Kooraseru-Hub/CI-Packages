"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {validateSubmission, hash} = require("./submission.cjs");

function specimen() {
    const placeBytes = Buffer.from("place");
    const manifest = {version:1,schemaVersion:2,fixtureVersion:3,repository:"owner/repo",pr:42,
        base:"a".repeat(40),head:"b".repeat(40),builder:"c".repeat(40),fixture:"d".repeat(64),
        placeSha256:hash(placeBytes),scope:"reliable-rtt",cases:[
            {id:"baseline",trials:2,samples:2,unit:"us"}, {id:"rival",trials:2,samples:2,unit:"us"},
        ]};
    const manifestBytes = Buffer.from(JSON.stringify(manifest));
    const context = {...manifest,run:100,artifact:101,manifestSha256:hash(manifestBytes)};
    const provenance = {actor:"reviewer",permission:"triage",repository:manifest.repository,run:102,attempt:1,
        workflowSha:"e".repeat(40)};
    const raw = {fixture:manifest.fixture,schemaVersion:2,fixtureVersion:3,scope:manifest.scope,
        engine:"0.749.0.7491426",session:"aabbccdd-1234-1234-1234-aabbccddeeff",
        cases:manifest.cases.map(({id})=>({id,trials:[{trial:1,values:[2,3]},{trial:2,values:[4,5]}]}))};
    return {manifestBytes,placeBytes,context,provenance,raw};
}
function submit(spec) {
    return validateSubmission({...spec,rawBytes:Buffer.from(JSON.stringify(spec.raw)),parse:JSON.parse});
}
test("complete submission preserves raw samples and trusted provenance", () => {
    const spec = specimen();
    const result = submit(spec);
    assert.equal(result.complete,true);
    assert.equal(result.executionAttestedBy,"reviewer");
    assert.equal(result.submission.rawSha256,hash(Buffer.from(JSON.stringify(spec.raw))));
    assert.deepEqual(result.cases[1].trials[1].values,[4,5]);
});
test("terminal errors remain diagnostic and cannot count as complete", () => {
    const spec = specimen();
    spec.raw.cases[1].trials = [{trial:1,error:"adapter failed"}];
    const result = submit(spec);
    assert.equal(result.complete,false);
    assert.equal(result.cases[1].status,"failed");
});
test("rejects unauthorized, stale, mismatched or incomplete submissions", () => {
    const mutations = [
        [s=>s.provenance.permission="read",/Unauthorized/],
        [s=>s.provenance.repository="other/repo",/Unauthorized/],
        [s=>s.context.head="f".repeat(40),/context mismatch/],
        [s=>s.context.base="f".repeat(40),/context mismatch/],
        [s=>s.context.builder="f".repeat(40),/context mismatch/],
        [s=>s.context.manifestSha256="f".repeat(64),/Manifest digest/],
        [s=>s.placeBytes=Buffer.from("other place"),/Place digest/],
        [s=>s.raw.fixture="f".repeat(64),/result identity/],
        [s=>s.raw.schemaVersion=1,/result identity/],
        [s=>s.raw.fixtureVersion=1,/result identity/],
        [s=>s.raw.engine="unknown",/result identity/],
        [s=>s.raw.cases.pop(),/case inventory/],
        [s=>s.raw.cases[1].id="baseline",/case inventory/],
        [s=>s.raw.cases[0].trials.pop(),/Incomplete trials/],
        [s=>s.raw.cases[0].trials[1].trial=1,/trial order/],
        [s=>s.raw.cases[0].trials[0].values=[1,0],/raw samples/],
        [s=>s.raw.cases[0].trials[0].values=[1],/raw samples/],
        [s=>s.raw.cases[0].trials[0]={trial:1,error:"failed"},/terminal failure/],
    ];
    for (const [mutate,pattern] of mutations) {
        const spec=specimen();
        mutate(spec);
        assert.throws(()=>submit(spec),pattern);
    }
});
