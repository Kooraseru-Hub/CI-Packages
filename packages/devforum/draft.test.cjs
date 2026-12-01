"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {saveDraft,create} = require("./draft.cjs");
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
