"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { spawn } = require("node:child_process");

async function run({ executable, place, script, output, marker, timeoutMs = 180000, launch = spawn }) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 3600000 ||
        typeof marker !== "string" || !/^[A-Z][A-Z0-9_]{1,100}$/.test(marker)) throw Error("Invalid Studio benchmark configuration");
    for (const file of [executable, place, script]) {
        if (typeof file !== "string" || !(await fs.stat(file)).isFile()) throw Error("Studio benchmark input must be a file");
    }
    if (!/\.rbxlx?$/i.test(place) || !/\.luau?$/i.test(script)) throw Error("Invalid local fixture or script");
    const log = path.resolve(output);
    await fs.mkdir(path.dirname(log), { recursive: true });
    // Never accept a success marker from a preceding run.
    try { await fs.lstat(log); throw Error("Studio output already exists"); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    await new Promise((resolve, reject) => {
        const child = launch(path.resolve(executable), [
            "--task", "RunScript", "--localPlaceFile", path.resolve(place),
            "--runScriptFile", path.resolve(script), "--outputFile", log, "--quitAfterExecution",
        ], { cwd: path.dirname(path.resolve(executable)), windowsHide: true, stdio: "ignore" });
        const timer = setTimeout(() => { child.kill(); reject(Error("Local Studio execution timed out")); }, timeoutMs);
        child.once("error", error => { clearTimeout(timer); reject(error); });
        child.once("close", (code, signal) => {
            clearTimeout(timer);
            if (code !== 0 || signal) reject(Error(`Local Studio exited unsuccessfully (code=${code}, signal=${signal})`));
            else resolve();
        });
    });
    const stat = await fs.lstat(log);
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw Error("Invalid Studio benchmark log");
    const lines = (await fs.readFile(log, "utf8")).replace(/^\uFEFF/, "").split(/\r?\n/);
    if (lines.filter(line => line.trim() === marker).length !== 1) throw Error("Studio did not report exactly one success marker");
    return lines;
}

module.exports = { run };
if (require.main === module) {
    const [executable, place, script, output, marker] = process.argv.slice(2);
    run({ executable, place, script, output, marker }).then(() => {
        console.log("Local Studio benchmark completed");
    }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
