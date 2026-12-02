"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createRequest, retryDelay } = require("./cloud-request.cjs");
const task = "/cloud/v2/universes/1/places/2/versions/3/luau-execution-session-tasks";
const upload = "/universes/v1/1/places/2/versions?versionType=Saved";
function fixture(responses) {
    let time = 0;
    const waits = [], calls = [], logs = [];
    const request = createRequest({ key: "secret-key", now: () => time,
        wait: async ms => { waits.push(ms); time += ms; },
        log: value => logs.push(value),
        fetchImpl: async (url, options) => { calls.push({ url, time, method: options.method }); return responses.shift(); } });
    return { request, waits, calls, logs };
}
test("spaces versioned task creation across different saved versions", async () => {
    const f = fixture([Response.json({}), Response.json({})]);
    await f.request(task, "POST");
    await f.request(task.replace("/versions/3/", "/versions/4/"), "POST");
    assert.equal(f.calls[1].time - f.calls[0].time, 15000);
});
test("honors explicit 429 retry-after and redacts the credential", async () => {
    const f = fixture([Response.json({ message: "limit secret-key" }, { status: 429, headers: { "retry-after": "20", "x-ratelimit-remaining": "0" } }), Response.json({ versionNumber: 4 })]);
    assert.equal((await f.request(upload, "POST")).versionNumber, 4);
    assert.deepEqual(f.waits, [21000]);
    assert.match(f.logs[0], /retry-after=20/);
    assert.match(f.logs[0], /x-ratelimit-remaining=0/);
    assert.doesNotMatch(f.logs[0], /secret-key/);
});
test("409 fails with useful detail without retry or overwrite", async () => {
    const f = fixture([Response.json({ code: "Conflict", message: "Place is busy" }, { status: 409 })]);
    await assert.rejects(f.request(upload, "POST"), /HTTP 409; Conflict: Place is busy.*Team Create/);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.waits, []);
});
test("server errors do not retry writes; backoff and reset are bounded", async () => {
    const f = fixture([new Response("gateway", { status: 502 })]);
    await assert.rejects(f.request(upload, "POST"), /HTTP 502/);
    assert.equal(f.calls.length, 1);
    assert.equal(retryDelay(new Headers(), 2, 0), 60000);
    assert.equal(retryDelay(new Headers({ "x-ratelimit-reset": "45" }), 0, 0), 45000);
    const g = fixture([Response.json({}, { status: 429, headers: { "retry-after": "3600" } })]);
    await assert.rejects(g.request(task, "POST"), /HTTP 429/);
    assert.equal(g.calls.length, 1);
});
