"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {saveDraft,create,syncPublished,stamped} = require("./draft.cjs");
const {digest}=require("./post.cjs");
const plan = {topicId:42,authorId:5,key:"a".repeat(64),raw:"Example\n<!-- ci-release:"+"a".repeat(64)+" -->",expectedPost:null};
function fixture(initial=null) {
  let data=initial, sequence=3;
  const writes=[];
  const request=async (url,options)=>{
    const route=new URL(url).pathname;
    assert.equal(new URL(url).origin,"https://devforum.roblox.com");
    if(route==="/session/current.json") return Response.json({current_user:{id:5}});
    if(route==="/drafts/topic_42.json") return Response.json({draft:data===null?null:JSON.stringify(data),draft_sequence:sequence});
    assert.equal(route,"/drafts.json"); assert.equal(options.method,"POST");
    const body=JSON.parse(options.body);writes.push(body);
    assert.equal(body.sequence,sequence);assert.equal(body.force_save,false);
    data=JSON.parse(body.data);return Response.json({draft_sequence:sequence});
  };
  return {request,writes};
}
test("creates and verifies a private reply draft only",async()=>{
  const {request,writes}=fixture();
  const result=await saveDraft(plan,{key:"key",client:"client",request});
  assert.equal(result.status,"saved");assert.equal(writes.length,1);
  assert.ok(JSON.parse(writes[0].data).reply.startsWith(plan.raw+"\n<!-- ci-draft:"));
});
test("preserves existing manual and managed drafts",async()=>{
  const manual=fixture({action:"reply",reply:"manual"});
  await assert.rejects(saveDraft(plan,{key:"key",client:"client",request:manual.request}),/unrelated/);
  assert.equal(manual.writes.length,0);
  const managed=fixture({action:"reply",reply:plan.raw+"\nmanual changes"});
  assert.equal((await saveDraft(plan,{key:"key",client:"client",request:managed.request})).status,"existing-untracked");
  assert.equal(managed.writes.length,0);
});
test("rejects untrusted events and already published announcements",async()=>{
  await assert.rejects(create("owner/repo","2",{}, {env:{GITHUB_EVENT_NAME:"pull_request"}}),/trusted/);
  await assert.rejects(saveDraft({...plan,expectedPost:{id:9}},{key:"key",client:"client"}),/unpublished/);
});

test("identical managed content makes no write or render; changed content updates same draft",async()=>{
 const f=fixture();let renders=0;const opts={key:"key",client:"client",request:f.request,render:async raw=>{renders++;return raw}};
 await saveDraft(plan,opts);assert.equal((await saveDraft(plan,opts)).status,"unchanged");
 assert.equal(renders,1);assert.equal(f.writes.length,1);
 await saveDraft({...plan,raw:"Changed\n"+plan.raw},opts);assert.equal(renders,2);assert.equal(f.writes.length,2);
 const edited=JSON.parse(f.writes[1].data);edited.reply="manual edit\n"+edited.reply;
 const other=fixture(edited);await assert.rejects(saveDraft(plan,{...opts,request:other.request}),/manually changed/);assert.equal(other.writes.length,0);
});

function posted(initial){
 let raw=initial;const calls=[];
 const request=async(url,options)=>{
  const path=new URL(url).pathname;calls.push(options.method);
  assert.equal(new URL(url).origin,"https://devforum.roblox.com");
  if(path==="/session/current.json")return Response.json({current_user:{id:5}});
  assert.equal(path,"/posts/9.json");
  if(options.method==="PUT"){const body=JSON.parse(options.body);assert.equal(body.post.original_text,raw);raw=body.post.raw;}
  return Response.json({id:9,topic_id:42,post_number:2,user_id:5,can_edit:true,raw,cooked:""});
 };
 return {request,calls,raw:()=>raw};
}
test("published reply reconciles exact changes, never creates a post, and unchanged is read-only",async()=>{
 const first=stamped(plan,plan.raw),f=posted(first),opts={key:"key",client:"client",request:f.request,wait:async()=>{}};
 const desired=raw=>({...plan,raw,firstPostId:7,expectedPost:{id:9,digest:digest(f.raw())}});
 assert.equal((await syncPublished(desired(plan.raw),opts)).status,"unchanged");
 assert.ok(f.calls.every(m=>m==="GET"));
 const changed="New text\n"+plan.raw;
 assert.equal((await syncPublished(desired(changed),opts)).status,"updated");
 assert.equal(f.calls.filter(m=>m==="PUT").length,1);
 assert.equal((await syncPublished(desired(changed),opts)).status,"unchanged");
 assert.equal(f.calls.filter(m=>m==="PUT").length,1);
 assert.ok(f.calls.every(m=>m==="GET"||m==="PUT"));
});
test("untracked or manually edited existing replies are not overwritten",async()=>{
 for(const raw of [plan.raw,"manual edit\n"+stamped(plan,plan.raw)]){
  const f=posted(raw);
  await assert.rejects(syncPublished({...plan,raw:"New\n"+plan.raw,firstPostId:7,expectedPost:{id:9,digest:digest(raw)}},{key:"key",client:"client",request:f.request}),/ACTION_REQUIRED/);
  assert.ok(f.calls.every(m=>m==="GET"));
 }
});
