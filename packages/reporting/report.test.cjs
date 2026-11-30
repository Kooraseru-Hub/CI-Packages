"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {render,collect}=require("./report.cjs");
const ctx={repository:"example/project",runId:"123",attempt:"2",sha:"a".repeat(40)};
test("reports failed, blocked and intentional skips separately with actionable links",()=>{
 const out=render({build:{result:"success"},deploy:{result:"failure"},next:{result:"skipped"},draft:{result:"skipped"}},{jobs:{deploy:{failure:"Review the declaration",links:[{label:"Dashboard",url:"https://example.com/dashboard"}]},next:{dependsOn:["deploy"]},draft:{skip:"Manual only"}}},{...ctx,jobs:[{id:9,name:"deploy",conclusion:"failure",steps:[{name:"Activate | <bad>",conclusion:"failure"}]}]});
 assert.match(out,/\*\*Failed\*\*/);
 assert.match(out,/Prerequisite did not complete: deploy/);
 assert.match(out,/Manual only/);
 assert.match(out,/Review the declaration/);
 assert.match(out,/actions\/runs\/123\/job\/9/);
 assert.match(out,/https:\/\/example.com\/dashboard/);
 assert.match(out,/Detailed job and step results/);
 assert.doesNotMatch(out,/<bad>/);
});
test("success and cancelled results cannot be confused; raw outputs never rendered",()=>{
 assert.match(render({a:{result:"success",outputs:{secret:"private"}}},{},ctx),/\*\*Completed\*\*/);
 assert.match(render({a:{result:"cancelled"}},{},ctx),/\*\*Cancelled\*\*/);
 assert.doesNotMatch(render({a:{result:"success",outputs:{secret:"private"}}},{},ctx),/private/);
 assert.throws(()=>render({a:{result:"failure"}},{jobs:{a:{links:[{label:"bad",url:"javascript:alert(1)"}]}}},ctx),/HTTPS/);
});
test("fetches attempt-scoped job metadata without redirects",async()=>{
 const jobs=await collect({...ctx,api:"https://api.github.com",token:"secret",request:async(url,opts)=>{
  assert.match(url,/attempts\/2\/jobs/);
  assert.equal(opts.redirect,"error");
  assert.equal(opts.headers.Authorization,"Bearer secret");
  return Response.json({jobs:[{id:1}]});
 }});
 assert.deepEqual(jobs,[{id:1}]);
});
