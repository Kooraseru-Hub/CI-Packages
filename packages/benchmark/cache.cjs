"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const MAX = 32 * 1024 * 1024;
const sha = /^[a-f0-9]{40}$/;
const segment = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const validPath = value => typeof value === "string" && value.split("/").every(part => /^[A-Za-z0-9._-]+$/.test(part) && part !== "." && part !== "..");
const hash = value => createHash("sha256").update(value).digest("hex");

function inputs(commit, config, { cwd = process.cwd(), resolve = file =>
    execFileSync("git", ["rev-parse", commit + ":" + file], { cwd, encoding: "utf8" }).trim() } = {}) {
    if (!sha.test(commit) || !/^[a-z][a-z0-9-]*$/.test(config.suite) ||
        !/^[a-z][a-z0-9-]*$/.test(config.case) ||
        !Number.isSafeInteger(config.methodology) || config.methodology < 1 ||
        ![config.destination?.universeId, config.destination?.placeId].every(x => typeof x === "string" && /^[1-9]\d{0,19}$/.test(x)) ||
        !Array.isArray(config.paths) || !config.paths.length || !config.paths.every(validPath) ||
        !Array.isArray(config.outputs) || !config.outputs.includes("measurement.json") ||
        !config.outputs.every(x => typeof x === "string" && segment.test(x)) ||
        new Set(config.outputs).size !== config.outputs.length) throw Error("Invalid benchmark cache configuration");
    const paths = [...new Set([...config.paths, "config/benchmarks.json"])].sort();
    const trees = paths.map(file => {
        const object = resolve(file);
        if (!sha.test(object)) throw Error("Invalid benchmark input object");
        return [file, object];
    });
    const identity = { trees, methodology: config.methodology, destination: config.destination,
        suite: config.suite, case: config.case, outputs: [...config.outputs].sort() };
    return { ...identity, key: hash(JSON.stringify(identity)) };
}

function validateMeasurement(measurement, current, identify) {
    if (!measurement || !sha.test(measurement.commit) || measurement.runtime !== "Roblox Open Cloud" ||
        typeof measurement.version !== "string" || !/^[1-9]\d*$/.test(measurement.version) ||
        typeof measurement.started !== "string" || !Number.isFinite(Date.parse(measurement.started)) ||
        measurement.benchmarkUniverseId !== current.destination.universeId ||
        measurement.benchmarkPlaceId !== current.destination.placeId ||
        identify(measurement.commit).key !== current.key) throw Error("Measurement does not match benchmark inputs");
}
function trusted(env) {
    return env.GITHUB_ACTIONS === "true" && env.ACT !== "true" &&
        ["push", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME) &&
        Boolean(env.STORAGE_DEFAULT_BRANCH) && env.GITHUB_REF === "refs/heads/" + env.STORAGE_DEFAULT_BRANCH &&
        sha.test(env.GITHUB_SHA || "");
}
async function temporary(fn) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "benchmark-cache-"));
    try { return await fn(path.join(dir, "measurement.json")); }
    finally { await fs.rm(dir, { recursive:true, force:true }); }
}
function prefix(current) {
    if (!/^[a-f0-9]{64}$/.test(current.key)) throw Error("Invalid cache key");
    return "benchmarks/cache/" + current.key;
}
async function save(store, current, directory, identify) {
    const files = {};
    let total = 0;
    for (const name of current.outputs) {
        const file = path.join(directory, name), stat = await fs.lstat(file);
        if (!stat.isFile() || stat.size < 1 || stat.size > MAX) throw Error("Invalid benchmark output: " + name);
        const bytes = await fs.readFile(file);
        total += bytes.length;
        if (total > MAX) throw Error("Benchmark bundle too large");
        files[name] = bytes.toString("base64");
    }
    validateMeasurement(JSON.parse(Buffer.from(files["measurement.json"], "base64")), current, identify);
    if ((await store.list(prefix(current))).length) throw Error("Benchmark cache already exists");
    return temporary(async file => {
        const bytes = Buffer.from(JSON.stringify({ identity:current, files }) + "\n");
        if (bytes.length > MAX) throw Error("Benchmark bundle too large");
        await fs.writeFile(file, bytes);
        return store.put(prefix(current), file);
    });
}
async function load(store, current, directory, identify) {
    const entries = await store.list(prefix(current));
    if (!entries.length) return false;
    if (entries.length !== 1) throw Error("Conflicting benchmark cache entries");
    const item = entries[0];
    const match = new RegExp("^" + prefix(current) + "/([a-f0-9]{64})/measurement\\.json$").exec(item.key);
    if (!match || !Number.isSafeInteger(item.bytes) || item.bytes < 1 || item.bytes > MAX) throw Error("Invalid benchmark cache entry");
    return temporary(async file => {
        await store.get(item.key, file, match[1]);
        const bytes = await fs.readFile(file);
        if (bytes.length !== item.bytes || bytes.length > MAX || hash(bytes) !== match[1]) throw Error("Invalid benchmark bundle");
        const bundle = JSON.parse(bytes);
        if (JSON.stringify(bundle.identity) !== JSON.stringify(current) ||
            Object.keys(bundle.files).sort().join(",") !== current.outputs.join(",")) throw Error("Invalid benchmark bundle");
        const decoded = {};
        for (const name of current.outputs) {
            const raw = bundle.files[name];
            if (typeof raw !== "string") throw Error("Invalid benchmark bytes");
            const value = Buffer.from(raw, "base64");
            if (!value.length || value.toString("base64") !== raw) throw Error("Invalid benchmark bytes");
            decoded[name] = value;
        }
        validateMeasurement(JSON.parse(decoded["measurement.json"]), current, identify);
        await fs.mkdir(directory, { recursive:true });
        for (const name of current.outputs) await fs.writeFile(path.join(directory,name),decoded[name],{flag:"wx"});
        return true;
    });
}
async function main() {
    const env = process.env, mode = process.argv[2];
    if (!trusted(env)) throw Error("Trusted default-branch benchmark event required");
    const config = JSON.parse(await fs.readFile("config/benchmarks.json","utf8"));
    const identify = commit => inputs(commit,config);
    const current = identify(env.GITHUB_SHA);
    const directory = path.join("build/artifacts/benchmarks/cloud",config.suite);
    const storage = require("../storage/storage.cjs");
    const snapshot = await storage.load(env.GITHUB_REPOSITORY);
    await storage.withDrive(snapshot,env.GITHUB_REPOSITORY,async store => {
        if (mode === "load") {
            const status = await load(store,current,directory,identify) ? "cached" : "measure";
            console.log("Benchmark decision: " + status + " (" + current.key + ")");
            await fs.appendFile(env.GITHUB_OUTPUT,"status=" + status + "\n");
        } else if (mode === "save") {
            const measurement = JSON.parse(await fs.readFile(path.join(directory,"measurement.json"),"utf8"));
            if (measurement.commit !== env.GITHUB_SHA) throw Error("Measurement commit mismatch");
            const receipt = await save(store,current,directory,identify);
            console.log("Verified benchmark cache: " + receipt.key);
        } else throw Error("Expected load or save");
    },env);
}
module.exports = { inputs, trusted, validateMeasurement, save, load };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
