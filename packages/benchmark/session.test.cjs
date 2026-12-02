"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {open}=require("./session.cjs");
const env={GITHUB_ACTIONS:"true",GITHUB_EVENT_NAME:"push",CI_DEFAULT_BRANCH:"source",GITHUB_REF:"refs/heads/source",GITHUB_SHA:"a".repeat(40),ROBLOX_TEST_CONFIRM:"private-dedicated",ROBLOX_TEST_API_KEY:"fixture-key"};
const root="universes/1/places/2",task=root+"/versions/3/luau-execution-sessions/session/tasks/task";
function fixture(options={},privacy="PRIVATE"){
 const calls=[];let clock=0;
 const fetchImpl=async(url,init)=>{
  const p=new URL(url).pathname;calls.push([p,init.method]);
  if(p==="/cloud/v2/universes/1")return Response.json({path:"universes/1",visibility:privacy,rootPlace:root});
  if(p==="/cloud/v2/"+root)return Response.json({path:root,root:true});
  if(p.startsWith("/universes/v1/")){assert.match(url,/versionType=Saved$/);return Response.json({versionNumber:3});}
  if(p.endsWith("/luau-execution-session-tasks"))return Response.json({path:task,state:"PENDING"});
  if(p.endsWith("/logs"))return Response.json({luauExecutionSessionTaskLogs:[{messages:["RESULT 1"]}]});
  if(p==="/cloud/v2/"+task)return Response.json({state:"COMPLETE"});
  throw Error("Unexpected endpoint");
 };
 return {calls,opts:{env,destination:{universeId:"1",placeId:"2"},fetchImpl,now:()=>clock,wait:async ms=>{clock+=ms;},...options}};
}
test("accepted-source private fixture executes only its own saved version",async()=>{
 const f=fixture({maxTasks:1}),s=await open(f.opts);
 const v=await s.upload(Buffer.from("fixture"));
 assert.equal(v,"3");assert.deepEqual(await s.runTask(v,"return 1"),["RESULT 1"]);
 assert.deepEqual(s.statistics(),{uploads:1,tasks:1});
 await assert.rejects(s.runTask(v,"return 1"),/budget/);
 assert.equal(f.calls.filter(([p,m])=>m==="POST"&&p.endsWith("luau-execution-session-tasks")).length,1);
});
test("untrusted events and public places fail before writes",async()=>{
 const f=fixture({env:{...env,GITHUB_EVENT_NAME:"pull_request"}});
 await assert.rejects(open(f.opts),/accepted-source/);assert.equal(f.calls.length,0);
 const g=fixture({},"PUBLIC");await assert.rejects(open(g.opts),/private root/);
 assert.ok(g.calls.every(([,m])=>m==="GET"));
});
test("unowned versions and excessive upload attempts fail closed",async()=>{
 const f=fixture(),s=await open(f.opts);
 await assert.rejects(s.runTask("4","return 1"),/unowned/);
 assert.ok(f.calls.every(([,m])=>m==="GET"));
 const g=fixture({maxUploads:1}),u=await open(g.opts);await u.upload(Buffer.from("fixture"));
 await assert.rejects(u.upload(Buffer.from("fixture")),/budget/);
});
test("polling deadline bounds a task and poisons the session",async()=>{
 const f=fixture({taskTimeoutMs:1000}),s=await open(f.opts),v=await s.upload(Buffer.from("fixture"));
 await assert.rejects(s.runTask(v,"return 1"),/deadline/);
 await assert.rejects(s.runTask(v,"return 1"),/failed/);
});

test("caller existing-version mode never exposes saved-place uploads",async()=>{
 const f=fixture({env:{...env,GITHUB_EVENT_NAME:"workflow_dispatch",GITHUB_RUN_ATTEMPT:"1",BENCHMARK_CALLER_PRIVATE:"true"},existingVersion:"3"});
 const s=await open(f.opts);
 assert.equal(s.upload,undefined);
 assert.deepEqual(await s.runTask("3","return 1"),["RESULT 1"]);
 assert.equal(f.calls.filter(([p,m])=>p.startsWith("/universes/v1/")&&m==="POST").length,0);
});
