"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {encode}=require("./model.cjs");
const {publish}=require("./publish.cjs");
const bytes=encode({name:"Library",source:Buffer.from("return {}"),children:new Map()});
const opts={assetId:"123",expectedName:"Library",key:"test",confirm:true,wait:async()=>{}};
const route="/assets/v1/assets/123";
const prior={assetId:"123",assetType:"Model",displayName:"Library",revisionId:"8"};
function fixture({wrong=false,fail=false}={}){
 const calls=[];
 const request=async(url,options)=>{
   const u=new URL(url);assert.equal(u.origin,"https://apis.roblox.com");
   assert.equal(options.redirect,"error");calls.push([u.pathname,options.method]);
   if(u.pathname===route&&options.method==="GET")return Response.json(wrong?{...prior,assetType:"Plugin"}:prior);
   if(u.pathname===route&&options.method==="PATCH"){
     assert.deepEqual(JSON.parse(options.body.get("request")),{assetId:"123"});
     assert.equal(options.body.get("fileContent").type,"model/x-rbxm");
     assert.deepEqual(Buffer.from(await options.body.get("fileContent").arrayBuffer()),bytes);
     return Response.json({path:"operations/op",done:false});
   }
   if(u.pathname==="/assets/v1/operations/op")return Response.json(fail?{path:"operations/op",done:true,error:{code:3}}:
       {path:"operations/op",done:true,response:{...prior,revisionId:"9"}});
   if(u.pathname===route+"/versions/9")return Response.json({path:"assets/123/versions/9",moderationResult:{moderationState:"Approved"}});
   throw Error("Unexpected route");
 };
 return {calls,request};
}
test("rehearsal is offline and validates model bytes",async()=>{
 const result=await publish(bytes,{...opts,confirm:false,request:()=>{throw Error("network")}});
 assert.equal(result.rehearsal,true);
 await assert.rejects(publish(Buffer.alloc(32),{...opts,confirm:false}),/RBXM/);
});
test("patches existing model once and verifies new revision",async()=>{
 const f=fixture(),operations=[];
 const result=await publish(bytes,{...opts,request:f.request,onOperation:p=>operations.push(p)});
 assert.equal(result.revision,"9");assert.equal(result.moderation,"Approved");
 assert.equal(operations[0].operation,"operations/op");
 assert.deepEqual(f.calls,[[route,"GET"],[route,"PATCH"],["/assets/v1/operations/op","GET"],[route+"/versions/9","GET"]]);
});
test("mismatched asset fails closed; rejected operation is not retried",async()=>{
 const wrong=fixture({wrong:true});await assert.rejects(publish(bytes,{...opts,request:wrong.request}),/identity/);
 assert.equal(wrong.calls.length,1);
 const f=fixture({fail:true});await assert.rejects(publish(bytes,{...opts,request:f.request}),/unresolved/);
 assert.equal(f.calls.filter(c=>c[1]==="PATCH").length,1);
});

test("403 diagnostics redact the API key, avoid workflow commands and never retry",async()=>{
 const calls=[];
 const request=async(url,options)=>{
   calls.push(options.method);
   if(options.method==="GET")return Response.json(prior);
   return Response.json({errors:[{code:"PERMISSION_DENIED",message:"asset write required; secret-key\n::error::injected"}]},{status:403});
 };
 await assert.rejects(publish(bytes,{...opts,key:"secret-key",request}),error=>{
   assert.match(error.message,/HTTP 403/);
   assert.match(error.message,/PERMISSION_DENIED/);
   assert.match(error.message,/asset write required/);
   assert.match(error.message,/\[redacted\]/);
   assert.doesNotMatch(error.message,/secret-key|\n|::/);
   return true;
 });
 assert.deepEqual(calls,["GET","PATCH"]);
});
test("non-JSON error retains status and does not retry",async()=>{
 const calls=[];
 await assert.rejects(publish(bytes,{...opts,request:async(url,options)=>{
   calls.push(options.method);
   return options.method==="GET"?Response.json(prior):new Response("gateway error",{status:502});
 }}),/HTTP 502/);
 assert.deepEqual(calls,["GET","PATCH"]);
});
