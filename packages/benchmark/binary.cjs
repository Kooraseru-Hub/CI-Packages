"use strict";
const {setTimeout:sleep}=require("node:timers/promises");
const {createRequest}=require("./cloud-request.cjs");
const {completeTask}=require("./task.cjs");
const {trusted}=require("./session.cjs");
const id=v=>typeof v==="string"&&/^[1-9]\d{0,19}$/.test(v);
const integer=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const MAX=64*1024*1024;
const header=Buffer.from([60,114,111,98,108,111,120,33,137,255,13,10,26,10]);

// This is not a sandbox. The dedicated smoke environment must require reviewer approval.
function trustedSmoke(env) {
    return env.GITHUB_ACTIONS==="true" && env.ACT!=="true" &&
        env.GITHUB_EVENT_NAME==="pull_request" && env.BENCHMARK_REVIEWED_SMOKE==="true" &&
        Boolean(env.GITHUB_REPOSITORY) && env.BENCHMARK_HEAD_REPOSITORY===env.GITHUB_REPOSITORY &&
        Boolean(env.CI_DEFAULT_BRANCH) && env.BENCHMARK_BASE_BRANCH===env.CI_DEFAULT_BRANCH &&
        /^[a-f0-9]{40}$/.test(env.GITHUB_SHA||"") && env.ROBLOX_TEST_CONFIRM==="private-dedicated";
}
// Accepted-source workflows verify the exact pair and actor before entry.
// Manual Write+ admission may use the existing test credential; the legacy
// isolated credential mode also supports reviewed automatic callers.
// These bindings are not proof of authorization or a sandbox for Luau.
function trustedReviewedPr(env,pair) {
    const sha=v=>typeof v==="string"&&/^[a-f0-9]{40}$/.test(v);
    return env.GITHUB_ACTIONS==="true"&&env.ACT!=="true"&&
        ["workflow_run","workflow_dispatch"].includes(env.GITHUB_EVENT_NAME)&&
        /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(env.GITHUB_REPOSITORY||"")&&
        Boolean(env.CI_DEFAULT_BRANCH)&&env.GITHUB_REF==="refs/heads/"+env.CI_DEFAULT_BRANCH&&
        env.BENCHMARK_REVIEWED_PR==="true"&&env.BENCHMARK_HEAD_REPOSITORY===env.GITHUB_REPOSITORY&&
        env.BENCHMARK_BASE_BRANCH===env.CI_DEFAULT_BRANCH&&env.ROBLOX_TEST_CONFIRM==="private-dedicated"&&
        pair&&id(pair.pr)&&sha(pair.base)&&sha(pair.head)&&pair.base!==pair.head&&
        pair.base===env.GITHUB_SHA&&pair.base===env.BENCHMARK_BASE&&pair.head===env.BENCHMARK_HEAD&&
        pair.pr===env.BENCHMARK_PR&&(
            (env.GITHUB_EVENT_NAME==="workflow_dispatch"&&Boolean(env.ROBLOX_TEST_API_KEY)&&!env.ROBLOX_PR_BENCHMARK_KEY)||
            (Boolean(env.ROBLOX_PR_BENCHMARK_KEY)&&!env.ROBLOX_TEST_API_KEY)
        );
}
function validModel(bytes) {
    return Buffer.isBuffer(bytes)&&bytes.length>=32&&bytes.length<=MAX&&bytes.subarray(0,header.length).equals(header);
}
function signedUrl(value) {
    if(typeof value!=="string"||value.length>8192) throw Error("Invalid signed binary upload URL");
    let url;
    try { url=new URL(value); } catch { throw Error("Invalid signed binary upload URL"); }
    if(url.protocol!=="https:"||url.username||url.password||url.port||url.hash||!url.hostname||!url.search)
        throw Error("Invalid signed binary upload URL");
}
async function uploadSigned(fetchImpl,uri,bytes,deadline,now) {
    signedUrl(uri);
    const remaining=deadline-now();
    if(remaining<=0)throw Error("Binary upload deadline exceeded");
    let response;
    // The signed storage request must never receive the Roblox API key.
    try {
        response=await fetchImpl(uri,{method:"PUT",headers:{"content-type":"application/octet-stream"},body:bytes,
            redirect:"error",credentials:"omit",signal:AbortSignal.timeout(Math.min(60000,remaining))});
    } catch { throw Error("Signed binary upload transport failed"); }
    if(!response.ok)throw Error("Signed binary upload rejected (HTTP "+response.status+")");
    if(response.body)await response.body.cancel().catch(()=>{});
}
async function openBinary({env=process.env,destination,version,maxTasks=40,timeoutMs=45*60000,taskTimeoutMs=330000,
    spacingMs=15000,fetchImpl=fetch,wait=sleep,now=Date.now,smoke=false,reviewedPr,reportDiagnostics=false}={}) {
    const candidate=reviewedPr!==undefined;
    if((candidate&&smoke)||!(candidate?trustedReviewedPr(env,reviewedPr):
        (smoke?trustedSmoke(env):trusted(env))&&Boolean(env.ROBLOX_TEST_API_KEY)))
        throw Error("Protected reviewed binary benchmark required");
    if(reportDiagnostics && (candidate || smoke || !["push","workflow_dispatch"].includes(env.GITHUB_EVENT_NAME)))
        throw Error("Binary benchmark diagnostics require accepted source");
    const {universeId,placeId}=destination||{};
    if(!id(universeId)||!id(placeId)||!id(version)||!integer(maxTasks,1,100)||
        !integer(timeoutMs,1000,55*60000)||!integer(taskTimeoutMs,1000,360000)||
        (smoke&&maxTasks!==1)||(candidate&&maxTasks>16)) throw Error("Invalid binary benchmark configuration");
    const start=now(),deadline=start+timeoutMs,key=candidate?(env.ROBLOX_TEST_API_KEY||env.ROBLOX_PR_BENCHMARK_KEY):env.ROBLOX_TEST_API_KEY;
    const request=createRequest({key,fetchImpl,wait,now,spacingMs,deadline,log:()=>{},safeErrors:true});
    const base="universes/"+universeId,root=base+"/places/"+placeId;
    const parent=root+"/versions/"+version,inputBase=base+"/luau-execution-session-task-binary-inputs";
    async function verify() {
        const info=await request("/cloud/v2/"+base),place=await request("/cloud/v2/"+root);
        if(info.path!==base||info.visibility!=="PRIVATE"||info.rootPlace!==root||place.path!==root||place.root!==true)
            throw Error("Benchmark requires a dedicated private root place");
    }
    await verify();
    let tasks=0,busy=false,failed=false;
    async function runTask(bytes,script) {
        if(busy||failed)throw Error("Binary benchmark session busy or failed");
        busy=true;
        try {
            if(!validModel(bytes)||typeof script!=="string"||!script.length||Buffer.byteLength(script)>1024*1024)
                throw Error("Invalid binary model or workload script");
            if(tasks>=maxTasks)throw Error("Binary benchmark task budget exhausted");
            tasks++;
            await verify();
            const inputDeadline=Math.min(deadline,now()+14*60000);
            const input=await request("/cloud/v2/"+inputBase,"POST",JSON.stringify({size:bytes.length}),"application/json",inputDeadline);
            const prefix=inputBase+"/";
            if(typeof input.path!=="string"||!input.path.startsWith(prefix)||
                !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.path.slice(prefix.length))||
                String(input.size)!==String(bytes.length)) throw Error("Invalid binary input receipt");
            await uploadSigned(fetchImpl,input.uploadUri,bytes,inputDeadline,now);
            const task=await request("/cloud/v2/"+parent+"/luau-execution-session-tasks","POST",
                JSON.stringify({script,binaryInput:input.path}),"application/json",inputDeadline);
            return await completeTask({task,parent,request,now,wait,deadline,taskTimeoutMs,key,reportDiagnostics});
        } catch(error) { failed=true;throw error; }
        finally {busy=false;}
    }
    // No saved-place upload function exists in this mode.
    return Object.freeze({runTask,statistics:()=>({tasks}),started:new Date(start).toISOString()});
}
module.exports={openBinary,trustedSmoke,trustedReviewedPr,validModel};
