"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {openBinary}=require("./binary.cjs");
const {encode}=require("../roblox/model.cjs");
const bytes=encode({name:"Probe",source:"return 42",children:new Map()});
const base="universes/1",root=base+"/places/2",parent=root+"/versions/3";
const input=base+"/luau-execution-session-task-binary-inputs/123e4567-e89b-12d3-a456-426655440000";
const task=parent+"/luau-execution-sessions/session/tasks/task";
const uri="https://storage.example.org/object?signature=secret";
const env={GITHUB_ACTIONS:"true",GITHUB_EVENT_NAME:"push",CI_DEFAULT_BRANCH:"source",GITHUB_REF:"refs/heads/source",GITHUB_SHA:"a".repeat(40),ROBLOX_TEST_CONFIRM:"private-dedicated",ROBLOX_TEST_API_KEY:"fixture-key"};
function fixture({privacy="PRIVATE",inputPatch={},uploadStatus=200,uploadError=false,taskState="COMPLETE",taskLog="RESULT 42",options={}}={}) {
    const calls=[];let clock=0;
    const fetchImpl=async(url,init)=>{
        const u=new URL(url);calls.push({url,init});
        if(u.hostname==="storage.example.org"){
            assert.equal(init.headers["x-api-key"],undefined);
            assert.equal(init.credentials,"omit");assert.equal(init.redirect,"error");
            assert.deepEqual(init.body,bytes);
            if(uploadError)throw Error(uri);
            return new Response(null,{status:uploadStatus});
        }
        assert.equal(u.hostname,"apis.roblox.com");
        assert.equal(init.headers["x-api-key"],"fixture-key");
        const p=u.pathname;
        if(p==="/cloud/v2/"+base)return Response.json({path:base,visibility:privacy,rootPlace:root});
        if(p==="/cloud/v2/"+root)return Response.json({path:root,root:true});
        if(p==="/cloud/v2/"+input.slice(0,input.lastIndexOf("/"))){
            assert.deepEqual(JSON.parse(init.body),{size:bytes.length});
            return Response.json({path:input,size:bytes.length,uploadUri:uri,...inputPatch});
        }
        if(p==="/cloud/v2/"+parent+"/luau-execution-session-tasks"){
            assert.deepEqual(JSON.parse(init.body),{script:"return 42",binaryInput:input});
            return Response.json({path:task,state:"PENDING"});
        }
        if(p==="/cloud/v2/"+task)return Response.json({state:taskState});
        if(p==="/cloud/v2/"+task+"/logs")return Response.json({luauExecutionSessionTaskLogs:[{messages:[taskLog]}]});
        throw Error("Unexpected endpoint");
    };
    return {calls,opts:{env,destination:{universeId:"1",placeId:"2"},version:"3",fetchImpl,now:()=>clock,wait:async ms=>{clock+=ms;},...options}};
}
test("binary-only session uploads bytes without credentials and executes pinned version",async()=>{
    const f=fixture(),s=await openBinary(f.opts);
    assert.equal(s.upload,undefined);
    assert.deepEqual(await s.runTask(bytes,"return 42"),["RESULT 42"]);
    assert.equal(s.statistics().tasks,1);
    assert.deepEqual(f.calls.filter(x=>x.init.method!=="GET").map(x=>x.init.method),["POST","PUT","POST"]);
    assert.ok(f.calls.every(x=>!x.url.includes("/universes/v1/")));
});
test("rejects public places, unapproved PRs, and mismatched binary receipts before upload",async()=>{
    const a=fixture({privacy:"PUBLIC"});await assert.rejects(openBinary(a.opts),/private root/);
    assert.ok(a.calls.every(x=>x.init.method==="GET"));
    const b=fixture({options:{env:{...env,GITHUB_EVENT_NAME:"pull_request"}}});await assert.rejects(openBinary(b.opts),/reviewed/);assert.equal(b.calls.length,0);
    const c=fixture({inputPatch:{path:input.replace("universes/1","universes/9")}});const s=await openBinary(c.opts);
    await assert.rejects(s.runTask(bytes,"return 42"),/receipt/);
    assert.ok(c.calls.every(x=>x.init.method!=="PUT"));
});
test("failed signed upload is not retried, does not leak URI and poisons session",async()=>{
    for(const patch of [{uploadError:true},{uploadStatus:403}]){
        const f=fixture(patch),s=await openBinary(f.opts);
        await assert.rejects(s.runTask(bytes,"return 42"),e=>/Signed binary upload/.test(e.message)&&!e.message.includes(uri));
        assert.equal(f.calls.filter(x=>x.init.method==="PUT").length,1);
        await assert.rejects(s.runTask(bytes,"return 42"),/failed/);
    }
});
test("invalid URL, non-model bytes and task budgets fail closed",async()=>{
    const f=fixture({inputPatch:{uploadUri:"http://storage.example.org/x?signature=secret"}}),s=await openBinary(f.opts);
    await assert.rejects(s.runTask(bytes,"return 42"),/signed binary upload URL/);
    const g=fixture(),t=await openBinary(g.opts);
    await assert.rejects(t.runTask(Buffer.from("text"),"return 42"),/Invalid binary model/);
    const h=fixture({options:{maxTasks:1}}),u=await openBinary(h.opts);
    await u.runTask(bytes,"return 42");await assert.rejects(u.runTask(bytes,"return 42"),/budget/);
});
test("reviewed PR smoke permits only same-repository, one-task execution",async()=>{
    const smokeEnv={...env,GITHUB_EVENT_NAME:"pull_request",GITHUB_REPOSITORY:"owner/repo",BENCHMARK_HEAD_REPOSITORY:"owner/repo",BENCHMARK_BASE_BRANCH:"source",BENCHMARK_REVIEWED_SMOKE:"true"};
    const f=fixture({options:{env:smokeEnv,smoke:true,maxTasks:1}});assert.deepEqual(await (await openBinary(f.opts)).runTask(bytes,"return 42"),["RESULT 42"]);
    const g=fixture({options:{env:{...smokeEnv,BENCHMARK_HEAD_REPOSITORY:"fork/repo"},smoke:true,maxTasks:1}});await assert.rejects(openBinary(g.opts),/reviewed/);
    await assert.rejects(openBinary({...f.opts,maxTasks:2}),/configuration/);
});

test("accepted-source diagnostics retain redacted failure logs and still fail the task",async t=>{
    const log=t.mock.method(console,"error",()=>{});
    const taskLog="load failed for fixture-key";
    const withDiagnostics=fixture({taskState:"FAILED",taskLog,options:{reportDiagnostics:true}});
    await assert.rejects((await openBinary(withDiagnostics.opts)).runTask(bytes,"return 42"),/task failed/);
    assert.deepEqual(log.mock.calls.map(call=>call.arguments),[["Roblox log: load failed for [redacted]"]]);

    log.mock.resetCalls();
    const withoutDiagnostics=fixture({taskState:"FAILED",taskLog});
    await assert.rejects((await openBinary(withoutDiagnostics.opts)).runTask(bytes,"return 42"),/task failed/);
    assert.equal(log.mock.callCount(),0);
    assert.ok(withoutDiagnostics.calls.every(call=>!call.url.endsWith("/logs")));
});

const pair={pr:"95",base:"a".repeat(40),head:"b".repeat(40)};
const reviewedEnv={...env, GITHUB_EVENT_NAME:"workflow_run", GITHUB_REPOSITORY:"owner/repo",
    BENCHMARK_REVIEWED_PR:"true",BENCHMARK_HEAD_REPOSITORY:"owner/repo",BENCHMARK_BASE_BRANCH:"source",
    BENCHMARK_PR:pair.pr,BENCHMARK_BASE:pair.base,BENCHMARK_HEAD:pair.head,
    ROBLOX_TEST_API_KEY:undefined,ROBLOX_PR_BENCHMARK_KEY:"fixture-key"};
test("reviewed PR binary mode uses the real workflow event and a separate key",async()=>{
    for(const event of ["workflow_run","workflow_dispatch"]){
        const f=fixture({options:{env:{...reviewedEnv,GITHUB_EVENT_NAME:event},reviewedPr:pair,maxTasks:2}});
        const session=await openBinary(f.opts);
        assert.equal(session.upload,undefined);
        assert.deepEqual(await session.runTask(bytes,"return 42"),["RESULT 42"]);
        assert.ok(f.calls.every(x=>!x.url.includes("/universes/v1/")));
    }
});
test("reviewed PR binary mode rejects ambiguous trust, mismatched revisions and broad keys",async()=>{
    for(const patch of [
        {GITHUB_EVENT_NAME:"pull_request"}, {GITHUB_EVENT_NAME:"push"}, {ACT:"true"},
        {BENCHMARK_REVIEWED_PR:"false"}, {BENCHMARK_HEAD_REPOSITORY:"fork/repo"},
        {BENCHMARK_BASE_BRANCH:"other"}, {GITHUB_REF:"refs/heads/work"},
        {GITHUB_SHA:"c".repeat(40)}, {BENCHMARK_BASE:"c".repeat(40)},
        {BENCHMARK_HEAD:"c".repeat(40)}, {BENCHMARK_PR:"96"},
        {ROBLOX_PR_BENCHMARK_KEY:undefined}, {ROBLOX_TEST_API_KEY:"broad-key"}
    ]){
        const f=fixture({options:{env:{...reviewedEnv,...patch},reviewedPr:pair,maxTasks:2}});
        await assert.rejects(openBinary(f.opts),/reviewed/);
        assert.equal(f.calls.length,0);
    }
    for(const extra of [{reviewedPr:{...pair,head:pair.base}},{smoke:true},{reportDiagnostics:true},{maxTasks:17}]){
        const f=fixture({options:{env:reviewedEnv,reviewedPr:pair,maxTasks:2,...extra}});
        await assert.rejects(openBinary(f.opts));
        assert.equal(f.calls.length,0);
    }
});
test("reviewed PR execution does not forward failing candidate logs",async t=>{
    const log=t.mock.method(console,"error",()=>{});
    const f=fixture({taskState:"FAILED",taskLog:"candidate output",options:{env:reviewedEnv,reviewedPr:pair,maxTasks:1}});
    await assert.rejects((await openBinary(f.opts)).runTask(bytes,"return 42"),/task failed/);
    assert.equal(log.mock.callCount(),0);
    assert.ok(f.calls.every(call=>!call.url.endsWith("/logs")));
});

test("manual candidate mode reuses the configured test credential without inventing a second secret",async()=>{
    const manual={...reviewedEnv,GITHUB_EVENT_NAME:"workflow_dispatch",
        ROBLOX_TEST_API_KEY:"fixture-key",ROBLOX_PR_BENCHMARK_KEY:undefined};
    const f=fixture({options:{env:manual,reviewedPr:pair,maxTasks:2}});
    const session=await openBinary(f.opts);
    assert.equal(session.upload,undefined);
    assert.deepEqual(await session.runTask(bytes,"return 42"),["RESULT 42"]);
    assert.ok(f.calls.every(x=>!x.url.includes("/universes/v1/")));
    for(const patch of [
        {GITHUB_EVENT_NAME:"workflow_run"},
        {GITHUB_EVENT_NAME:"pull_request"},
        {ROBLOX_TEST_API_KEY:undefined},
        {ROBLOX_PR_BENCHMARK_KEY:"ambiguous"},
        {BENCHMARK_REVIEWED_PR:"false"},
        {BENCHMARK_HEAD:"c".repeat(40)}
    ]){
        const rejected=fixture({options:{env:{...manual,...patch},reviewedPr:pair,maxTasks:2}});
        await assert.rejects(openBinary(rejected.opts),/reviewed/);
        assert.equal(rejected.calls.length,0);
    }
    const publicPlace=fixture({privacy:"PUBLIC",options:{env:manual,reviewedPr:pair,maxTasks:2}});
    await assert.rejects(openBinary(publicPlace.opts),/private root/);
    assert.ok(publicPlace.calls.every(x=>x.init.method==="GET"));
    await assert.rejects(openBinary({...f.opts,reportDiagnostics:true}),/diagnostics/);
    await assert.rejects(openBinary({...f.opts,maxTasks:17}),/configuration/);
});
