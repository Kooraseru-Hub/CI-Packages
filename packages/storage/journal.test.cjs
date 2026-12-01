"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {journal,collect,restore,trusted}=require("./journal.cjs"),{storage,rcloneTransport}=require("./storage.cjs");
const encode=v=>Buffer.from(JSON.stringify(v,null,2)+"\n").toString("base64");
test("single writer journal: exact restoration, pending reservation, stale revision and crash recovery",async t=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"state-journal-test-"));t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
 const cfg=path.join(tmp,"rclone.conf");await fs.writeFile(cfg,"[local]\ntype = local\n");
 const store=storage(rcloneTransport({configFile:cfg,root:"local:"+path.join(tmp,"remote")}),{maxObjectBytes:32*1024*1024,retentionDays:365});
 const j=journal(store),migration="a".repeat(40),before="b".repeat(40),after="c".repeat(40);
 const initial={"roblox/identity.json":encode({id:"123"}),"devforum/receipt.json":encode({status:"pending"})};
 assert.equal(await j.latest(),null);
 const first=await j.initialize(initial,migration);
 assert.equal((await j.initialize(initial,migration)).digest,first.digest);
 const destination=path.join(tmp,"restored");await restore(first.value.files,destination);assert.deepEqual(await collect(destination),initial);
 const receipt=j.file("devforum/receipt.json");
 const prior=await receipt.read();assert.equal(prior.record.status,"pending");
 await receipt.write({status:"uploaded"},prior.sha);
 await assert.rejects(receipt.write({status:"pending"},prior.sha),/changed/);
 await assert.rejects(j.update(first.digest,initial),/changed/);
 const current=await j.latest(),next={...current.value.files,"benchmarks/latest.json":encode({version:2})};
 const prepared=await j.prepare(current.digest,before,after,next);
 assert.equal(prepared.value.pending.after,after);
 await assert.rejects(receipt.read(),/recovery/);
 await assert.rejects(j.recover("d".repeat(40)),/unexpectedly/);
 const discarded=await j.recover(before);assert.equal(discarded.value.files["benchmarks/latest.json"],undefined);
 assert.equal((await receipt.read()).record.status,"uploaded");
 const pending=await j.prepare(discarded.digest,before,after,next);
 const applied=await j.recover(after);assert.deepEqual(applied.value.files,next);assert.equal(applied.value.pending,null);
 assert.equal((await j.recover(after)).digest,applied.digest);
 assert.ok(applied.sequence>pending.sequence);
 const files=await store.list("state/live/revisions");
 assert.equal(files.length,applied.sequence);
 // Duplicate and missing sequence are rejected, never resolved by timestamps.
 const fork={...applied.value,files:{...next,"different.json":encode(1)}};
 const {canonical}=require("./journal.cjs");const file=path.join(tmp,"state.json");await fs.writeFile(file,canonical(fork));
 await store.put("state/live/revisions/"+String(applied.sequence).padStart(12,"0"),file);
 await assert.rejects(j.latest(),/Conflicting/);
});
test("unsafe paths and nontrusted execution are rejected",async()=>{
 const {files}=require("./journal.cjs");
 for(const k of ["../x","AUX.json","x/../y","x."])assert.throws(()=>files({[k]:""}));
 assert.throws(()=>files({"a": "","a/b":""}));
 assert.throws(()=>files({"A": "","a":""}));
 assert.throws(()=>trusted({GITHUB_EVENT_NAME:"pull_request"},"owner/repo"));
});

test("journal write reads one fresh head and verifies the new inventory without downloading the same revision again",async t=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"journal-count-"));t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
 const objects=new Map(),counts={list:0,get:0,put:0};
 const {hash}=require("./journal.cjs");
 const store={
  async list(){counts.list++;return [...objects].map(([key,bytes])=>({key,bytes:bytes.length}));},
  async get(key,file,expected){counts.get++;const bytes=objects.get(key);assert.equal(hash(bytes),expected);await fs.writeFile(file,bytes);},
  async put(prefix,file){counts.put++;const bytes=await fs.readFile(file),sha256=hash(bytes),key=prefix+"/"+sha256+"/state.json";objects.set(key,bytes);return {key,sha256};}
 };
 const j=journal(store);await j.initialize({},"a".repeat(40));
 const reset=()=>Object.assign(counts,{list:0,get:0,put:0});
 reset();const receipt=j.file("receipt.json");await receipt.write({status:"pending"},null);
 assert.deepEqual(counts,{list:2,get:1,put:1});
 reset();await assert.rejects(receipt.write({status:"uploaded"},null),/changed/);
 assert.deepEqual(counts,{list:1,get:1,put:0});
 const previous=await receipt.read();reset();await receipt.write({status:"uploaded"},previous.sha);
 assert.deepEqual(counts,{list:2,get:1,put:1});
 const head=await j.latest();assert.equal(head.value.pending,null);
 reset();await j.update(head.digest,head.value.files);assert.deepEqual(counts,{list:1,get:1,put:0});
});
