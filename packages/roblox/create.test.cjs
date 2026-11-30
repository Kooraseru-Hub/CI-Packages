"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {provision}=require("./create.cjs");
const bytes=Buffer.alloc(32);Buffer.from([60,114,111,98,108,111,120,33,137,255,13,10,26,10,0,0]).copy(bytes);
const config={type:"Model",name:"Example",metadata:{description:"Description"}};
const creator={type:"user",id:"42"};
const operation={path:"operations/fixture",done:true,response:{assetId:123,assetType:"Model",displayName:"Example",moderationResult:{moderationState:"Reviewing"}}};
function fixture(){
 let entry=null,count=0,creates=0,lose=false,interrupt=false;
 const ledger={
  async verify(){},
  async read(){return entry},
  async write(record,expected){
   assert.equal(expected,entry?.sha??null);
   entry={record,sha:(++count).toString(16).padStart(40,"0")};
   if(interrupt&&record.operation&&!record.assetId)throw Error("runner interrupted");
   return entry;
  }
 };
 const request=async(url,opts)=>{
  if(opts.method==="POST"){
   creates++;
   assert.equal(url,"https://apis.roblox.com/assets/v1/assets");
   assert.deepEqual(JSON.parse(opts.body.get("request")),{assetType:"Model",displayName:"Example",description:"Description",creationContext:{creator:{userId:42},expectedPrice:0}});
   assert.equal(opts.body.get("fileContent").name,"model.rbxm");
   if(lose)throw Error("lost response");
   return Response.json(operation);
  }
  if(url.endsWith("/operations/fixture"))return Response.json(operation);
  assert.equal(url,"https://apis.roblox.com/assets/v1/assets/123");
  assert.equal(entry.record.assetId,"123");
  return Response.json(operation.response);
 };
 return {ledger,request,creator,key:"test",confirm:true,wait:async()=>{},get creates(){return creates},get entry(){return entry},lose(){lose=true},interrupt(){interrupt=true}};
}
test("rehearse without network or state",async()=>{
 assert.equal((await provision(bytes,config,{creator,request:()=>{throw Error("network")}})).mode,"rehearse");
});
test("reserve, create once, persist even pending moderation, and reuse identity",async()=>{
 const f=fixture();
 assert.equal((await provision(bytes,config,f)).mode,"created");
 assert.equal(f.entry.record.assetId,"123");
 assert.equal(f.entry.record.moderation,"Reviewing");
 assert.equal((await provision(bytes,config,f)).mode,"existing");
 assert.equal(f.creates,1);
});
test("lost create response is never blindly repeated",async()=>{
 const f=fixture();f.lose();
 await assert.rejects(provision(bytes,config,f),/lost response/);
 await assert.rejects(provision(bytes,config,f),/never resubmit/);
 assert.equal(f.creates,1);
});
test("known interrupted operation resumes without a second create",async()=>{
 const f=fixture();f.interrupt();
 await assert.rejects(provision(bytes,config,f),/runner interrupted/);
 assert.equal((await provision(bytes,config,f)).mode,"created");
 assert.equal(f.creates,1);
});
