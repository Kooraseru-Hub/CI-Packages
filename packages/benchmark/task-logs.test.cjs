"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readLogs, diagnosticLines } = require("./task-logs.cjs");

test("cloud diagnostics retain original engine messages across log pages", async () => {
    const request = async endpoint => endpoint.endsWith("?pageToken=next")
        ? { luauExecutionSessionTaskLogs:[{messages:[{message:"module assertion failed"}]}] }
        : { luauExecutionSessionTaskLogs:[{messages:["first"]}],nextPageToken:"next" };
    assert.deepEqual(await readLogs(request,"/task"),["first","module assertion failed"]);
    assert.deepEqual(diagnosticLines(["oops\n::error::remote"]),["Roblox log: oops ::error::remote"]);
    await assert.rejects(readLogs(async()=>({nextPageToken:"repeat"}),"/task"),/pagination/);
});
