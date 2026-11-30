"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {reconcile}=require("./metadata.cjs");
const config={assetId:"123",type:"Model",name:"Example",metadata:{description:"New",socialLinks:{githubSocialLink:{uri:"https://github.com/example/repo"}}}};
test("rehearsal never calls the network",async()=>assert.equal((await reconcile(config,{request:()=>{throw Error("network")}})).mode,"rehearse"));
test("only changed fields are patched and read back",async()=>{
 let calls=0, state={assetId:123,assetType:"Model",displayName:"Example",description:"Old",githubSocialLink:config.metadata.socialLinks.githubSocialLink};
 const request=async(url,opts)=>{
  calls++;
  if(opts.method==="PATCH"){
   assert.equal(new URL(url).searchParams.get("updateMask"),"description");
   assert.deepEqual(JSON.parse(opts.body.get("request")),{assetId:"123",description:"New"});
   assert.equal(opts.body.has("fileContent"),false);state.description="New";
  }
  return Response.json(state);
 };
 assert.deepEqual(await reconcile(config,{key:"test",confirm:true,request}),{mode:"updated",fields:["description"]});
 assert.equal(calls,3);
 assert.equal((await reconcile(config,{key:"test",confirm:true,request})).mode,"unchanged");
});
test("reject incorrect identity before writing",async()=>{
 await assert.rejects(reconcile(config,{key:"test",confirm:true,request:async()=>Response.json({assetId:456,assetType:"Model"})}),/identity/);
});

test("custom experience is a separate metadata field, not a regular social link",async()=>{
 const desired={...config,tryPlaceId:"42"};
 const state={assetId:123,assetType:"Model",displayName:"Example",description:"New",githubSocialLink:config.metadata.socialLinks.githubSocialLink};
 let patches=0;
 const request=async(url,opts)=>{
  if(opts.method==="PATCH"){
   patches++;
   assert.equal(new URL(url).searchParams.get("updateMask"),"tryAssetSocialLink");
   assert.deepEqual(JSON.parse(opts.body.get("request")),{assetId:"123",tryAssetSocialLink:{uri:"42"}});
   assert.equal(opts.body.has("fileContent"),false);
   state.tryAssetSocialLink={uri:"42"};
  }
  return Response.json(state);
 };
 assert.deepEqual(await reconcile(desired,{key:"test",confirm:true,request}),{mode:"updated",fields:["tryAssetSocialLink"]});
 assert.equal((await reconcile(desired,{key:"test",confirm:true,request})).mode,"unchanged");
 assert.equal(patches,1);
 await assert.rejects(reconcile({...config,tryPlaceId:"invalid"}),/Invalid custom experience/);
});
