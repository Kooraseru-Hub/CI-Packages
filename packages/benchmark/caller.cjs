"use strict";
const fs=require("node:fs"),path=require("node:path");
const {open,trustedCaller}=require("./session.cjs");
const namePattern=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const allowedUnits=new Set(["ns","us","ms","s","bytes","count","ops/s","ns/op","us/op","ms/op","bytes/op"]);
const limit=32;
function readRegular(root,relative,max) {
    if(typeof relative!=="string"||!relative.split("/").every(p=>/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(p))) throw Error("Invalid caller file path");
    let cursor=root;
    for(const part of relative.split("/")) {
        cursor=path.join(cursor,part);
        if(fs.lstatSync(cursor).isSymbolicLink()) throw Error("Symbolic links are not allowed");
    }
    const stat=fs.lstatSync(cursor);
    if(!stat.isFile()||stat.size<1||stat.size>max) throw Error("Invalid caller file size or type");
    return fs.readFileSync(cursor,"utf8");
}
function plan(root) {
    const data=JSON.parse(readRegular(root,"benchmark-plan.json",64*1024));
    if(data?.version!==1||!Array.isArray(data.tasks)||!data.tasks.length||data.tasks.length>limit) throw Error("Invalid benchmark plan");
    const names=new Set();
    return data.tasks.map(task=>{
        if(!task||typeof task.name!=="string"||!namePattern.test(task.name)||names.has(task.name)||
            typeof task.script!=="string"||!task.script.endsWith(".luau")) throw Error("Invalid benchmark task");
        names.add(task.name);
        return {name:task.name,script:readRegular(root,task.script,256*1024)};
    });
}
function results(lines) {
    const out=[],seen=new Set();
    for(const line of lines) {
        if(!line.startsWith("BENCHMARK_RESULT ")) continue;
        const data=JSON.parse(line.slice("BENCHMARK_RESULT ".length));
        if(!data||typeof data.metric!=="string"||!namePattern.test(data.metric)||seen.has(data.metric)||
            typeof data.value!=="number"||!Number.isFinite(data.value)||data.value<0||
            !allowedUnits.has(data.unit)||out.length>=128) throw Error("Invalid benchmark result");
        seen.add(data.metric);
        out.push({metric:data.metric,value:data.value,unit:data.unit});
    }
    if(!out.length) throw Error("Missing benchmark results");
    return out;
}
async function execute({env=process.env,root,openSession=open}={}) {
    if(!trustedCaller(env)) throw Error("Private caller manual dispatch required");
    const tasks=plan(root);
    const version=env.BENCHMARK_VERSION;
    const session=await openSession({env,destination:{universeId:env.BENCHMARK_UNIVERSE,placeId:env.BENCHMARK_PLACE},
        existingVersion:version,maxTasks:tasks.length,timeoutMs:40*60000,taskTimeoutMs:330000});
    const records=[];
    for(const task of tasks) {
        for(const result of results(await session.runTask(version,task.script))) records.push({task:task.name,...result});
    }
    return records;
}
function summary(records) {
    return ["# Benchmark results","","| Task | Metric | Value | Unit |","| --- | --- | ---: | --- |",
        ...records.map(r=>`| ${r.task} | ${r.metric} | ${r.value} | ${r.unit} |`),"",
        "Results belong to this private caller workflow. No CI-Packages cache or artifact was written.",""].join("\n");
}
async function main() {
    const records=await execute({root:path.resolve(process.env.BENCHMARK_CALLER_ROOT)});
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,summary(records));
    console.log("Completed caller-owned benchmark ("+records.length+" metrics)");
}
module.exports={plan,results,execute,summary};
if(require.main===module)main().catch(()=>{
    // Do not print remote response bodies, raw task logs, scripts or credentials.
    console.error("Caller benchmark failed: verify consent, private root place, saved version, API permissions and numeric result format.");
    process.exitCode=1;
});
