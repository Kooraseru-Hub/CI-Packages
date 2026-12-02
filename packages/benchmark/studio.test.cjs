"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { run } = require("./studio.cjs");

async function fixture(fn) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "studio-fixture-"));
    try {
        const place = path.join(dir, "fixture.rbxlx"), script = path.join(dir, "task.luau");
        await fs.writeFile(place, "<roblox/>");
        await fs.writeFile(script, "return true");
        await fn({ executable: process.execPath, place, script, output: path.join(dir, "result.log"), marker: "BENCHMARK_OK" });
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
function launcher(message, code = 0) {
    return (exe, args, options) => {
        assert.equal(args[args.indexOf("--task") + 1], "RunScript");
        assert.ok(args.includes("--localPlaceFile"));
        assert.ok(args.includes("--quitAfterExecution"));
        assert.ok(!args.includes("--placeId") && !args.includes("--universeId"));
        const output = args[args.indexOf("--outputFile") + 1];
        return spawn(exe, ["-e", "require('node:fs').writeFileSync(process.argv[1], process.argv[2]);process.exit(Number(process.argv[3]))", output, message, String(code)], options);
    };
}
test("local execution validates fresh success marker", () => fixture(async opts => {
    assert.ok((await run({ ...opts, launch: launcher("BENCHMARK_OK\n") })).includes("BENCHMARK_OK"));
    await assert.rejects(run({ ...opts, launch: launcher("BENCHMARK_OK\n") }), /already exists/);
}));
test("missing marker or failed child rejects execution", () => fixture(async opts => {
    await assert.rejects(run({ ...opts, launch: launcher("no marker") }), /success marker/);
    await fs.rm(opts.output);
    await assert.rejects(run({ ...opts, launch: launcher("BENCHMARK_OK\n", 1) }), /unsuccessfully/);
}));
test("duplicate markers do not pass", () => fixture(async opts => {
    await assert.rejects(run({ ...opts, launch: launcher("BENCHMARK_OK\nBENCHMARK_OK\n") }), /exactly one/);
}));
