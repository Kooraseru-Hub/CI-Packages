"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {plan,results,execute,summary}=require("./caller.cjs");
const env={GITHUB_ACTIONS:"true",GITHUB_EVENT_NAME:"workflow_dispatch",GITHUB_RUN_ATTEMPT:"1",CI_DEFAULT_BRANCH:"main",GITHUB_REF:"refs/heads/main",GITHUB_SHA:"a".repeat(40),ROBLOX_TEST_CONFIRM:"private-dedicated",BENCHMARK_CALLER_PRIVATE:"true",BENCHMARK_VERSION:"3",BENCHMARK_UNIVERSE:"1",BENCHMARK_PLACE:"2"};
function fixture(t) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"caller-benchmark-"));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.writeFileSync(path.join(root,"benchmark-plan.json"),JSON.stringify({version:1,tasks:[{name:"sample",script:"sample.luau"}]}));
 fs.writeFileSync(path.join(root,"sample.luau"),"return true");
 return root;
}
test("caller uses only an existing version and emits structured private results",async t=>{
 const root=fixture(t);
 const data=await execute({env,root,openSession:async opts=>{
  assert.equal(opts.existingVersion,"3");assert.equal(opts.maxTasks,1);
  return {runTask:async(v,script)=>{assert.equal(v,"3");assert.equal(script,"return true");return ["untrusted raw log","BENCHMARK_RESULT {\"metric\":\"encode\",\"value\":12,\"unit\":\"ns/op\"}"]}};
 }});
 assert.deepEqual(data,[{task:"sample",metric:"encode",value:12,unit:"ns/op"}]);
 assert.doesNotMatch(summary(data),/untrusted raw log/);
});
test("public repositories, repeat attempts and untrusted events fail before opening a session",async t=>{
 const root=fixture(t);
 for(const patch of [{BENCHMARK_CALLER_PRIVATE:"false"},{GITHUB_RUN_ATTEMPT:"2"},{GITHUB_EVENT_NAME:"pull_request"}])
  await assert.rejects(execute({env:{...env,...patch},root,openSession:async()=>assert.fail("opened session")}),/manual dispatch/);
});
test("plan rejects traversal and symlinks, and output rejects injection",t=>{
 const root=fixture(t);assert.equal(plan(root).length,1);
 fs.writeFileSync(path.join(root,"benchmark-plan.json"),JSON.stringify({version:1,tasks:[{name:"sample",script:"../sample.luau"}]}));
 assert.throws(()=>plan(root),/path/);
 fs.writeFileSync(path.join(root,"benchmark-plan.json"),JSON.stringify({version:1,tasks:[{name:"sample",script:"alias.luau"}]}));
 fs.symlinkSync("sample.luau",path.join(root,"alias.luau"));
 assert.throws(()=>plan(root),/Symbolic/);
 assert.throws(()=>results(['BENCHMARK_RESULT {"metric":"<bad>","value":1,"unit":"ns"}']),/Invalid/);
 assert.throws(()=>results(["some logs"]),/Missing/);
});
