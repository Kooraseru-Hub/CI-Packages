"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {key,policy,load,configText,cleanEnv,rcloneTransport,storage}=require("./storage.cjs");
const config={provider:"rclone",properties:{backend:"drive",scope:"drive.file",root:"Kooraseru-Hub"},policy:{maxObjectBytes:1024,retentionDays:365,automaticDeletion:false}};
test("strict namespace and policy, no deletion",()=>{
 for(const k of ["../a","/a","a//b","a/../b","a:b","a\\b","a\nb"])assert.throws(()=>key(k));
 assert.equal(key("artifacts/123/1"),"artifacts/123/1");
 assert.throws(()=>policy({...config,policy:{...config.policy,automaticDeletion:true}}));
 assert.throws(()=>policy({...config,properties:{...config.properties,scope:"drive"}}));
 assert.throws(()=>configText({RCLONE_OAUTH:"{}"}));
 assert.equal(cleanEnv({PATH:"p",GH_TOKEN:"secret",RCLONE_OAUTH:"secret"}).GH_TOKEN,undefined);
});
test("trusted immutable policy fetch without credentials",async()=>{
 const revision="a".repeat(40);let called=false;
 const result=await load("owner/repo",{resolveRevision:async()=>revision,request:async(url,opts)=>{called=true;assert.equal(url,"https://raw.githubusercontent.com/owner/.github/"+revision+"/config/storage.json");assert.equal(opts.credentials,"omit");assert.equal(opts.redirect,"error");return {ok:true,json:async()=>config};}});
 assert.ok(called);assert.deepEqual(result,{config,revision});
});
test("real local rclone round trip, content address, duplicate retry, exclusive retrieval and integrity failure",async t=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"storage-test-"));t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
 const file=path.join(tmp,"artifact.txt"),destination=path.join(tmp,"download.txt"),cfg=path.join(tmp,"rclone.conf");
 await fs.writeFile(file,"fixture");await fs.writeFile(cfg,"[local]\ntype = local\n",{mode:0o600});
 const remote=rcloneTransport({configFile:cfg,root:"local:"+path.join(tmp,"remote")});
 const store=storage(remote,config.policy),receipt=await store.put("artifacts/123/1",file);
 assert.match(receipt.key,/^artifacts\/123\/1\/[a-f0-9]{64}\/artifact.txt$/);
 assert.deepEqual(await store.put("artifacts/123/1",file),receipt);
 assert.deepEqual(await store.get(receipt.key,destination,receipt.sha256),receipt);
 assert.equal(await fs.readFile(destination,"utf8"),"fixture");
 await assert.rejects(store.get(receipt.key,destination,receipt.sha256),/EEXIST/);
 assert.equal((await store.list("artifacts/123/1"))[0].key,receipt.key);
 await fs.writeFile(path.join(tmp,"remote",receipt.key),"corrupt");
 await assert.rejects(store.put("artifacts/123/1",file),/integrity/);
 assert.equal(await fs.readFile(path.join(tmp,"remote",receipt.key),"utf8"),"corrupt");
 await assert.rejects(store.get(receipt.key,path.join(tmp,"invalid.txt"),receipt.sha256),/integrity/);
 await fs.writeFile(file,"x".repeat(1025));
 await assert.rejects(store.put("artifacts/123/1",file),/oversized/);
});
