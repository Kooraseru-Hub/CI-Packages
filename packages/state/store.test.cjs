"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {store}=require("./store.cjs");
const sha="a".repeat(40),next="b".repeat(40);
test("state mutations use compare-and-set and reject concurrent writes",async()=>{
 let current=null;
 const request=async(url,opts)=>{
  const path=new URL(url).pathname;
  if(path.endsWith("/git/ref/heads/main"))return Response.json({ref:"refs/heads/main",object:{type:"commit",sha}});
  if(path.endsWith("/contents/.ci-state"))return new Response(null,{status:404});
  assert.ok(path.endsWith("/contents/state/roblox/assets/model.json"));
  assert.equal(opts.redirect,"error");
  if(opts.method==="GET")return current?Response.json({type:"file",encoding:"base64",...current}):new Response(null,{status:404});
  const body=JSON.parse(opts.body);
  if((current?.sha??undefined)!==body.sha)return new Response(null,{status:409});
  current={sha:current?next:sha,content:body.content};
  return Response.json({content:{type:"file",sha:current.sha}});
 };
 const io=store({repository:"owner/repo",name:"roblox/assets/model.json",token:"test",request});
 await io.verify();
 assert.equal(await io.read(),null);
 const a=await io.write({phase:"pending"},null);
 await assert.rejects(io.write({phase:"pending"},null),/concurrently/);
 const b=await io.write({assetId:"123"},a.sha);
 assert.equal(b.sha,next);
 assert.deepEqual((await io.read()).record,{assetId:"123"});
 await assert.rejects(io.write({assetId:"456"},a.sha),/concurrently/);
});
test("unsafe state paths and pre-migration roots fail closed",async()=>{
 assert.throws(()=>store({repository:"owner/repo",name:"../x.json",token:"test"}),/Invalid state path/);
 const request=async(url)=>url.includes("git/ref")?Response.json({ref:"refs/heads/main",object:{type:"commit",sha}}):Response.json([]);
 const io=store({repository:"owner/repo",name:"roblox/model.json",token:"test",request});
 await assert.rejects(io.verify(),/Legacy state/);
});
