"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {render,collect}=require("./report.cjs");
const ctx={repository:"example/project",runId:"123",attempt:"2",sha:"a".repeat(40)};
test("reports failed, blocked and intentional skips separately with actionable links",()=>{
 const out=render({build:{result:"success"},deploy:{result:"failure"},next:{result:"skipped"},draft:{result:"skipped"}},{jobs:{deploy:{failure:"Review the declaration",links:[{label:"Dashboard",url:"https://example.com/dashboard"}]},next:{dependsOn:["deploy"]},draft:{skip:"Manual only"}}},{...ctx,jobs:[{id:9,name:"deploy",conclusion:"failure",steps:[{name:"Activate | <bad>",conclusion:"failure"}]}]});
 assert.match(out,/<strong>Failed<\/strong>/);
 assert.match(out,/Prerequisite did not complete: deploy/);
 assert.match(out,/Manual only/);
 assert.match(out,/Review the declaration/);
 assert.match(out,/actions\/runs\/123\/job\/9/);
 assert.match(out,/https:\/\/example.com\/dashboard/);
 assert.match(out,/Detailed job and step results/);
 assert.doesNotMatch(out,/<bad>/);
});
test("success and cancelled results cannot be confused; raw outputs never rendered",()=>{
 assert.match(render({a:{result:"success",outputs:{secret:"private"}}},{},ctx),/<strong>Completed<\/strong>/);
 assert.match(render({a:{result:"cancelled"}},{},ctx),/<strong>Cancelled<\/strong>/);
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

test("restores centered ShieldCN buttons and one integrated review section",()=>{
 const report={version:1,blocking:0,diagnostics:[{source:"luau/naming",severity:"warning",file:"example.luau",line:3,message:"<script>bad</script>"},{source:"fixture",severity:"error",fixture:true}]};
 const out=render({validate:{result:"success"}},{title:"CI Execution"},{...ctx,runnerOS:"Linux",artifactCount:2,quality:{"code-review-findings":{version:1,blocking:0,diagnostics:[]},"rules-audit-findings":report}});
 assert.match(out,/<h1 align="center">CI Execution<\/h1>/);
 assert.match(out,/shieldcn\.dev\/badge\//);
 assert.match(out,/6DBE93/);
 assert.match(out,/Open this run and its artifacts/);
 assert.match(out,/## Review/);
 assert.match(out,/<summary>Code review<\/summary>/);
 assert.match(out,/<summary>Rules audit<\/summary>/);
 assert.match(out,/luau\/naming/);
 assert.doesNotMatch(out,/<script>|fixture/);
 assert.equal((out.match(/<h1 /g)||[]).length,1);
});

test("loads restored configurable presentation and original templates",()=>{
 const {loadPresentation,fill}=require("./presentation.cjs");
 const style=loadPresentation();
 assert.equal(style.palette.success,"6DBE93");
 assert.equal(style.header.status_background,"24292F");
 assert.equal(style.buttons.artifacts.logo,"githubactions");
 assert.match(style.templates["execution/root.md"],/\{\{stage_title\}\}/);
 assert.equal(fill("{{value}}",{value:"{{literal}}"}),"{{literal}}");
 assert.throws(()=>fill("{{missing}}",{}),/Unknown/);
});

test("consumer can override a single layout without copying internal fragments",t=>{
 const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
 const {loadPresentation}=require("./presentation.cjs");
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"report-style-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,"responses.toml"),'[palette]\nsuccess = "123456"\n');
 fs.writeFileSync(path.join(dir,"execution.md"),"{{stage_title}}\n{{children}}");
 const style=loadPresentation(dir);
 assert.equal(style.palette.success,"123456");
 assert.equal(style.palette.failure,"D95D66");
 assert.equal(style.templates["execution/root.md"],"{{stage_title}}\n{{children}}");
 assert.match(style.templates["shared/components/root.md"],/Components/);
});

test("failure buttons are inline, unique and point to each actual failing job",()=>{
 const out=render({roblox:{result:"failure"}},{jobs:{roblox:{links:[{label:"First",url:"https://example.com/"},{label:"Duplicate",url:"https://example.com/"}]}}},{...ctx,jobs:[{id:9,name:"roblox / experience",conclusion:"failure",steps:[{name:"verify metadata",conclusion:"failure"}]},{id:10,name:"roblox / model",conclusion:"failure",steps:[{name:"verify revision",conclusion:"failure"}]}]});
 assert.match(out,/Failed steps:.*verify metadata.*verify revision/);
 assert.doesNotMatch(out,/Duplicate/);
 assert.match(out,/<\/a> <a href=/);
});

test("an unexplained skipped job never renders a green completed report",()=>{
 const out=render({build:{result:"success"},publish:{result:"skipped"}},{},ctx);
 assert.match(out,/<strong>Incomplete<\/strong>/);
 assert.match(out,/Unexpected skip/);
 assert.doesNotMatch(out,/<strong>Completed<\/strong>/);
 assert.match(render({build:{result:"success"},publish:{result:"skipped"}},{jobs:{publish:{skip:"Unselected manual target"}}},ctx),/<strong>Completed<\/strong>/);
});
