"use strict";
const {setTimeout:sleep}=require("node:timers/promises");
const {createRequest}=require("./cloud-request.cjs");
const {readLogs,diagnosticLines}=require("./task-logs.cjs");
const id=v=>typeof v==="string"&&/^[1-9]\d{0,19}$/.test(v);
const sha=v=>typeof v==="string"&&/^[a-f0-9]{40}$/.test(v);
const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
function trusted(env) {
    return env.GITHUB_ACTIONS==="true" && env.ACT!=="true" &&
        ["push","workflow_dispatch"].includes(env.GITHUB_EVENT_NAME) &&
        Boolean(env.CI_DEFAULT_BRANCH) && env.GITHUB_REF==="refs/heads/"+env.CI_DEFAULT_BRANCH &&
        sha(env.GITHUB_SHA) && env.ROBLOX_TEST_CONFIRM==="private-dedicated";
}
function trustedCaller(env) {
    return trusted(env) && env.GITHUB_EVENT_NAME==="workflow_dispatch" &&
        env.BENCHMARK_CALLER_PRIVATE==="true" && env.GITHUB_RUN_ATTEMPT==="1";
}
// Only trusted consumer-owned fixture and workload code can enter this API.
// No arbitrary external scripts, OAuth grants or production destinations.
async function open({env=process.env,destination,maxTasks=64,maxUploads=2,timeoutMs=45*60000,taskTimeoutMs=330000,spacingMs=15000,fetchImpl=fetch,wait=sleep,now=Date.now,existingVersion}={}) {
    const external=existingVersion!==undefined;
    if(!(external?trustedCaller(env):trusted(env))||!env.ROBLOX_TEST_API_KEY) throw Error("Confirmed accepted-source benchmark required");
    const {universeId,placeId}=destination||{};
    if(external&&!id(existingVersion)) throw Error("Invalid existing version");
    if(!id(universeId)||!id(placeId)||!integer(maxTasks,1,100)||!integer(maxUploads,1,4)||
        !integer(timeoutMs,1000,55*60000)||!integer(taskTimeoutMs,1000,360000)) throw Error("Invalid benchmark session configuration");
    const start=now(), deadline=start+timeoutMs, key=env.ROBLOX_TEST_API_KEY;
    const request=createRequest({key,fetchImpl,wait,now,spacingMs,deadline,...(external?{log:()=>{}}:{})});
    const base="universes/"+universeId, root=base+"/places/"+placeId;
    async function verify() {
        const info=await request("/cloud/v2/"+base), place=await request("/cloud/v2/"+root);
        if(info.path!==base||info.visibility!=="PRIVATE"||info.rootPlace!==root||place.path!==root||place.root!==true)
            throw Error("Benchmark requires a dedicated private root place");
    }
    await verify();
    let uploads=0,tasks=0,busy=false,failed=false;
    const versions=new Set(external?[existingVersion]:[]);
    async function exclusive(fn) {
        if(busy||failed) throw Error("Benchmark session busy or failed");
        busy=true;
        try {return await fn();} catch(error){failed=true;throw error;} finally {busy=false;}
    }
    async function upload(bytes) {
        return exclusive(async()=>{
            if(external) throw Error("Caller-owned mode cannot upload saved versions");
            if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>64*1024*1024) throw Error("Invalid benchmark fixture");
            if(uploads>=maxUploads) throw Error("Benchmark upload budget exhausted");
            // Recheck privacy before each durable write, not just at startup.
            await verify();
            uploads++;
            const value=await request("/universes/v1/"+universeId+"/places/"+placeId+"/versions?versionType=Saved","POST",bytes,"application/xml");
            const version=String(value.versionNumber);
            if(!id(version)) throw Error("Invalid saved place version");
            versions.add(version);
            return version;
        });
    }
    async function runTask(version,script) {
        return exclusive(async()=>{
            if(!versions.has(version)||typeof script!=="string"||!script.length||Buffer.byteLength(script)>1024*1024) throw Error("Invalid benchmark task or unowned fixture version");
            if(tasks>=maxTasks) throw Error("Benchmark task budget exhausted");
            tasks++;
            const parent=root+"/versions/"+version;
            let task=await request("/cloud/v2/"+parent+"/luau-execution-session-tasks","POST",JSON.stringify({script}),"application/json");
            const suffix=typeof task.path==="string"&&task.path.startsWith(parent+"/")?task.path.slice(parent.length):"";
            if(!/^\/luau-execution-sessions\/[\w-]+\/tasks\/[\w-]+$/.test(suffix)) throw Error("Invalid task path");
            const endpoint="/cloud/v2/"+task.path;
            const taskDeadline=Math.min(deadline,now()+taskTimeoutMs);
            while(task.state!=="COMPLETE") {
                if(!["PENDING","PROCESSING","QUEUED"].includes(task.state)) {
                    // Diagnostics are private CI output, not public-submission results.
                    if(!external) {
                        try { for(const line of diagnosticLines(await readLogs(request,endpoint))) console.error(line.replaceAll(key,"[redacted]")); }
                        catch { console.error("Roblox benchmark log retrieval failed"); }
                    }
                    throw Error("Roblox benchmark task failed");
                }
                if(now()+3000>=taskDeadline) throw Error("Roblox benchmark task exceeded polling deadline");
                await wait(3000);
                task=await request(endpoint);
                if(now()>=taskDeadline) throw Error("Roblox benchmark task exceeded polling deadline");
            }
            return readLogs(request,endpoint);
        });
    }
    return Object.freeze({...(external?{}:{upload}),runTask,statistics:()=>({uploads,tasks}),started:new Date(start).toISOString()});
}
module.exports={open,trusted,trustedCaller};
