"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {reconcile}=require("./experience.cjs");
const config={universeId:"12",placeId:"34",visibility:"public",name:"Example"};
function fixture(visibility="PRIVATE",activate=true){
 const universe={path:"universes/12",rootPlace:"universes/12/places/34",visibility,displayName:"Old"};
 const root={path:universe.rootPlace,root:true,displayName:"Old"};
 const calls=[];
 const request=async(url,opts)=>{
  calls.push({url,method:opts.method});
  if(url.endsWith("/activate")){
   assert.equal(opts.method,"POST");
   if(activate)universe.visibility="PUBLIC";
   return new Response(null,{status:504});
  }
  const target=new URL(url);
  if(target.pathname.endsWith("/places/34")){
   if(opts.method==="PATCH"){
    assert.equal(target.searchParams.get("updateMask"),"displayName");
    Object.assign(root,JSON.parse(opts.body));
   }
   return Response.json(root);
  }
  assert.equal(opts.method,"GET","Universe metadata is read-only");
  return Response.json(universe);
 };
 return {universe,calls,request};
}
test("rehearsal makes no requests",async()=>{
 assert.equal((await reconcile(config,{request:()=>{throw Error("network")}})).mode,"rehearse");
});
test("reconcile metadata and read back activation even when POST returns 504",async()=>{
 const f=fixture();
 assert.deepEqual(await reconcile(config,{...f,key:"test",confirm:true,wait:async()=>{}}),{mode:"activated",visibility:"PUBLIC",fields:["displayName"]});
 assert.equal(f.calls.filter(x=>x.method==="POST").length,1);
 assert.equal((await reconcile(config,{...f,key:"test",confirm:true})).mode,"unchanged");
 assert.equal(f.calls.filter(x=>x.method==="POST").length,1);
});
test("wrong root identity is rejected before writes",async()=>{
 const f=fixture();f.universe.rootPlace="universes/12/places/99";
 await assert.rejects(reconcile(config,{...f,key:"test",confirm:true}),/root place/);
 assert.ok(f.calls.every(x=>x.method==="GET"));
});
test("unconfirmed activation fails without retrying mutation",async()=>{
 const f=fixture("PRIVATE",false);
 await assert.rejects(reconcile(config,{...f,key:"test",confirm:true,wait:async()=>{}}),/not public after activation/);
 assert.equal(f.calls.filter(x=>x.method==="POST").length,1);
});

test("inspect and metadata phases do not activate; visibility independently activates",async()=>{
 const f=fixture();const opts={...f,key:"test",confirm:true,wait:async()=>{}};
 assert.equal((await reconcile(config,{...opts,phase:"inspect"})).mode,"inspected");
 assert.ok(f.calls.every(x=>x.method==="GET"));
 assert.equal((await reconcile(config,{...opts,phase:"metadata"})).mode,"updated");
 assert.equal(f.calls.filter(x=>x.method==="POST").length,0);
 assert.equal((await reconcile(config,{...opts,phase:"metadata"})).mode,"unchanged");
 assert.equal(f.calls.filter(x=>x.method==="PATCH").length,1);
 assert.equal((await reconcile(config,{...opts,phase:"visibility"})).mode,"activated");
});
test("reports missing credentials separately from rejected reads and readback mismatch",async()=>{
 await assert.rejects(reconcile(config,{confirm:true}),/CREDENTIAL_MISSING/);
 for(const [status,code] of [[401,"AUTHENTICATION_FAILED"],[403,"ACCESS_DENIED"],[503,"SERVICE_ERROR"]])await assert.rejects(reconcile(config,{confirm:true,key:"test",request:async()=>new Response(null,{status})}),new RegExp(code));
 const f=fixture();const request=async(url,opts)=>opts.method==="PATCH"?Response.json({}):f.request(url,opts);
 await assert.rejects(reconcile(config,{key:"test",confirm:true,request,wait:async()=>{},phase:"metadata"}),/VERIFICATION_FAILED.*displayName/);
});

test("rejects read-only universe fields and unknown place fields before sending",()=>{
 const {patchPlace,verifySpec}=require("./api-contract.cjs");
 assert.throws(()=>patchPlace("/cloud/v2/universes/12",{displayName:"Example"}),/CODE_ERROR/);
 assert.throws(()=>patchPlace("/cloud/v2/universes/12/places/34",{visibility:"PUBLIC"}),/CODE_ERROR/);
 assert.equal(patchPlace("/cloud/v2/universes/12/places/34",{displayName:"Example",description:"Text"}),"/cloud/v2/universes/12/places/34?updateMask=displayName%2Cdescription");
 assert.throws(()=>verifySpec({}),/contract changed/);
});
