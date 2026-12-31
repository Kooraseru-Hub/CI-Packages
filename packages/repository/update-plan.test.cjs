"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {execFileSync}=require("node:child_process");
const {config,managed,plan,prepare,trusted,autoMergeEligible}=require("./update-plan.cjs");
const a="a".repeat(40),b="b".repeat(40),c="c".repeat(40);
test("updates bind to upstream and consumer revisions and preserve authored files",()=>{
 const cfg={schema:1,upstream:"owner/template",revision:a,managed:[".github/**","schemas/**"]};
 assert.equal(config(cfg,"owner/template"),cfg);
 assert.throws(()=>config({...cfg,revision:null},"owner/template"),/baseline/);
 assert.throws(()=>config({...cfg,managed:["source/**"]},"owner/template"),/ownership/);
 assert.equal(managed(".github/workflows/publish.yml",cfg.managed),true);
 assert.equal(managed(".github/workflows/actions.lock",cfg.managed),false);
 assert.equal(managed("source/Library.luau",cfg.managed),false);
 assert.equal(managed(".github/../source",cfg.managed),false);
 assert.equal(plan({previous:a,next:b,consumer:c,files:[]}).branch,"updates/upstream-bbbbbbbbbbbb-cccccccc");
});
test("real Git three-way update preserves consumer changes, regenerates lock and refuses conflicts",t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),"consumer-update-"));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const git=(args,input)=>execFileSync("git",args,{cwd:directory,encoding:"utf8",input,stdio:["pipe","pipe","pipe"]});
 const write=(p,v)=>{const f=path.join(directory,p);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,v)};
 const commit=()=>{git(["add","-A"]);git(["-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-m","fixture"]);return git(["rev-parse","HEAD"]).trim()};
 git(["init","-q"]);write(".github/workflows/publish.yml","old\n");write("source/main.luau","upstream\n");const old=commit();
 write(".github/workflows/publish.yml","new\n");write("source/main.luau","upstream revised\n");const next=commit();
 git(["checkout","--detach",old]);write("config/template.json",JSON.stringify({schema:1,upstream:"owner/template",revision:old,managed:[".github/**"]}));write("source/main.luau","consumer\n");const consumer=commit();
 let regen=0;const regenerate=()=>{regen++;write(".github/workflows/actions.lock","generated\n")};
 const result=prepare({directory,upstream:"owner/template",next,consumer,git,regenerate});
 assert.equal(result.outcome,"prepared");assert.equal(regen,1);
 assert.equal(fs.readFileSync(path.join(directory,"source/main.luau"),"utf8"),"consumer\n");
 assert.equal(fs.readFileSync(path.join(directory,".github/workflows/publish.yml"),"utf8"),"new\n");
 assert.equal(JSON.parse(fs.readFileSync(path.join(directory,"config/template.json"))).revision,next);
 git(["reset","--hard",consumer]);write(".github/workflows/publish.yml","consumer custom\n");const conflict=commit();
 assert.throws(()=>prepare({directory,upstream:"owner/template",next,consumer:conflict,git,regenerate}),/conflict/);
 assert.equal(regen,1);
});
test("auto-merge is unavailable unless strict protected checks cannot be bypassed",()=>{
 const settings={requiredChecks:["CI Required"],strict:true,bypassActors:[],autoMerge:true,branchProtected:true};
 assert.equal(autoMergeEligible(settings),true);
 for(const override of [{requiredChecks:[]},{strict:false},{bypassActors:[1]},{autoMerge:false},{branchProtected:false},{}]){
  if(!Object.keys(override).length)continue;assert.equal(autoMergeEligible({...settings,...override}),false);
 }
 assert.throws(()=>trusted({GITHUB_EVENT_NAME:"pull_request"}),/accepted upstream/);
});

test("only the explicitly enrolled shared Studio runner is managed",()=>{
 const runner="tests/studio/benchmark/Runner.luau";
 const cfg={schema:1,upstream:"owner/scaffold",revision:a,managed:[runner]};
 assert.equal(config(cfg,"owner/scaffold"),cfg);
 assert.equal(managed(runner,cfg.managed),true);
 assert.equal(managed(runner+".bak",cfg.managed),false);
 assert.equal(managed("tests/studio/transport/Driver.luau",cfg.managed),false);
 assert.throws(()=>config({...cfg,managed:["tests/studio/**"]},"owner/scaffold"),/ownership/);
});

test("a relocated identity updates without applying protected configuration or shim patches", t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),"consumer-owner-"));
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 const git=(args,input)=>execFileSync("git",args,{cwd:directory,encoding:"utf8",input,stdio:["pipe","pipe","pipe"]});
 const write=(p,v)=>{const f=path.join(directory,p);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,v)};
 const commit=()=>{git(["add","-A"]);git(["-c","user.name=Fixture","-c","user.email=fixture@example.invalid","-c","commit.gpgsign=false","commit","-m","fixture"]);return git(["rev-parse","HEAD"]).trim()};
 const identity=".github/config/template.json", report=".github/config/reports/execution.md";
 const shim=".vscode/config/luau/luau-lsp/lune/fs.luau", workflow=".github/workflows/build.yml";
 git(["init","-q"]);write(report,"old");write(shim,"old");write(workflow,"old");const old=commit();
 write(report,"upstream");write(shim,"upstream");write(workflow,"new");write(identity,"ignored upstream identity");const next=commit();
 git(["checkout","--detach",old]);
 write(identity,JSON.stringify({schema:1,upstream:"owner/template",revision:old,managed:[".github/**",".vscode/**"]}));
 write(report,"consumer");write(shim,"consumer");const consumer=commit();
 const result=prepare({directory,upstream:"owner/template",next,consumer,git,regenerate:()=>write(".github/workflows/actions.lock","generated")});
 assert.deepEqual(result.files,[workflow]);
 assert.deepEqual(result.staged,[identity,".github/workflows/actions.lock",workflow]);
 for(const name of [report,shim])assert.equal(fs.readFileSync(path.join(directory,name),"utf8"),"consumer");
 assert.equal(JSON.parse(fs.readFileSync(path.join(directory,identity))).revision,next);
 git(["reset","--hard",consumer]);
 assert.throws(()=>prepare({directory,upstream:"owner/template",next,consumer,git,regenerate:()=>write(report,"unexpected")}),/escaped the managed file set/);
});
