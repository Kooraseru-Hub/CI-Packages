"use strict";
const test=require("node:test"), assert=require("node:assert/strict"), fs=require("node:fs"), os=require("node:os"), path=require("node:path");
const {execFileSync}=require("node:child_process");
const {snapshot,preserve,safePath}=require("./state.cjs");
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"ci-state-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const git=(...args)=>execFileSync("git",args,{cwd:dir,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
  git("init","-q");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");
  fs.mkdirSync(path.join(dir,"state","roblox"),{recursive:true});
  fs.writeFileSync(path.join(dir,"state","roblox","testing.json"),'{"placeId":"42"}');
  fs.writeFileSync(path.join(dir,"README.md"),"generated");
  git("add",".");git("commit","-qm","fixture");
  return {dir,git,ref:git("rev-parse","HEAD")};
}
test("snapshot is pinned, isolated and excludes generated output",t=>{
  const {dir,git,ref}=fixture(t); const out=path.join(dir,"snapshot");
  fs.writeFileSync(path.join(dir,"state","roblox","testing.json"),'{"placeId":"99"}');
  git("commit","-qam","next");
  assert.equal(snapshot({cwd:dir,ref,output:out}),1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out,"roblox","testing.json"))).placeId,"42");
  assert.equal(fs.existsSync(path.join(out,"README.md")),false);
  assert.throws(()=>snapshot({cwd:dir,ref,output:out}),/already exists/);
});
test("preserve retains unrelated namespaces without overwriting staged changes",t=>{
  const {dir,ref}=fixture(t); const out=path.join(dir,"snapshot"), dst=path.join(dir,"staged");
  snapshot({cwd:dir,ref,output:out});
  fs.mkdirSync(path.join(dst,"roblox"),{recursive:true});
  fs.writeFileSync(path.join(dst,"roblox","testing.json"),"new");
  fs.mkdirSync(path.join(out,"devforum"));fs.writeFileSync(path.join(out,"devforum","topic.json"),"prior");
  preserve(out,dst);
  assert.equal(fs.readFileSync(path.join(dst,"roblox","testing.json"),"utf8"),"new");
  assert.equal(fs.readFileSync(path.join(dst,"devforum","topic.json"),"utf8"),"prior");
});
test("reject traversal and symbolic links in state snapshots",t=>{
  const {dir,git}=fixture(t);
  assert.throws(()=>safePath("../outside"),/Invalid/);
  assert.throws(()=>safePath("foo/.git/config"),/Invalid/);
  fs.symlinkSync("../README.md",path.join(dir,"state","link"));
  git("add","state/link");git("commit","-qm","unsafe");
  assert.throws(()=>snapshot({cwd:dir,ref:git("rev-parse","HEAD"),output:path.join(dir,"out")}),/Unsafe/);
});

test("legacy state is readable, but simultaneous roots are rejected",t=>{
  const {dir,git}=fixture(t);
  git("mv","state",".ci-state");git("commit","-qm","legacy");
  assert.equal(snapshot({cwd:dir,ref:git("rev-parse","HEAD"),output:path.join(dir,"legacy-snapshot")}),1);
  fs.mkdirSync(path.join(dir,"state"));fs.writeFileSync(path.join(dir,"state","other.json"),"{}");
  git("add","state");git("commit","-qm","conflicting");
  assert.throws(()=>snapshot({cwd:dir,ref:git("rev-parse","HEAD"),output:path.join(dir,"conflict")}),/Conflicting state roots/);
});
