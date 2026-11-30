"use strict";
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {execFileSync}=require("node:child_process");
// Presentation restored from Template at 18813ba9bb350b7e4a61f78d07b3bf1d99a266f1,
// .github/config/reports/responses.toml and ci/github/reporting/responses.luau.
const palette={success:"6DBE93",failure:"D95D66",warning:"C98B36",neutral:"64748B",info:"5385B1",pending:"8B75B5"};
const attr=value=>String(value??"").replace(/[&<>"']/g,c=>"&#"+c.charCodeAt(0)+";");
const segment=value=>String(value).replace(/_/g,"__").replace(/-/g,"--").replace(/\s+/g,"_");
function badge(label,color,icon,href){
 const url=new URL("https://shieldcn.dev/badge/"+encodeURIComponent(segment(label))+".svg");
 for(const [k,v] of Object.entries({variant:"branded",color:palette[color],size:"default",logoColor:"FFFFFF",labelTextColor:"FFFFFF",...(icon?{logo:icon}:{})}))url.searchParams.set(k,v);
 const image='<img alt="'+attr(label)+'" src="'+attr(url.href)+'">';
 if(!href)return image;
 const u=new URL(href);if(u.protocol!=="https:"||u.username||u.password)throw Error("Report links must be HTTPS");
 return '<a href="'+attr(u.href)+'">'+image+'</a>';
}
function header(label,value,color,icon,iconColor="FFFFFF",iconSize){
 const slug=[label,value].filter(Boolean).map(segment).join("-")+"-"+color;
 const url=new URL("https://shieldcn.dev/badge/"+encodeURIComponent(slug)+".svg");
 for(const [k,v] of Object.entries({variant:"default",size:"default",color,logo:icon,logoColor:iconColor,...(iconSize?{iconSize:String(iconSize)}:{})}))url.searchParams.set(k,v);
 return '<img alt="'+attr([label,value].filter(Boolean).join(" "))+'" src="'+attr(url.href)+'">';
}
function qualitySections(reports,base){
 const lines=["## Review",""];
 for(const [key,label] of [["code-review-findings","Code review"],["rules-audit-findings","Rules audit"]]){
  const report=reports[key];
  lines.push("<details><summary>"+label+"</summary>","");
  if(!report||report.version!==1||!Array.isArray(report.diagnostics)){lines.push("Report unavailable; inspect the validation job and artifacts.","","</details>","");continue;}
  const actual=report.diagnostics.filter(x=>x&&!x.fixture&&["error","warning","information"].includes(x.severity));
  const counts=Object.fromEntries(["error","warning","information"].map(k=>[k,actual.filter(x=>x.severity===k).length]));
  lines.push([badge(counts.error+" errors",counts.error?"failure":"success"),badge(counts.warning+" warnings",counts.warning?"warning":"success"),badge(counts.information+" information","info")].join(" "), "", "Blocking errors: "+(Number.isSafeInteger(report.blocking)?report.blocking:"unknown")+". "+(report.base?"Scope: changed files (including infrastructure errors).":"Scope: whole repository."),"");
  const groups=new Map();
  for(const item of actual){const source=String(item.source||"Unknown").slice(0,120);const count=groups.get(source)||{error:0,warning:0,information:0};count[item.severity]++;groups.set(source,count);}
  if(groups.size){lines.push("| Checker / rule | Errors | Warnings | Information |","| --- | ---: | ---: | ---: |");for(const [source,count] of [...groups].sort(([a],[b])=>a.localeCompare(b)))lines.push("| "+safe(source)+" | "+count.error+" | "+count.warning+" | "+count.information+" |");lines.push("");}
  if(actual.length){lines.push("| Location | Severity | Finding |","| --- | --- | --- |");for(const item of actual.slice(0,100))lines.push("| "+safe(String(item.file||"").slice(0,240)+":"+String(item.line||""))+" | "+safe(item.severity)+" | "+safe(String(item.message||"").slice(0,500))+" |");if(actual.length>100)lines.push("","Additional findings are available in the artifact.");lines.push("");}
  lines.push(badge("Open artifacts","pending","githubactions",base),"","</details>","");
 }
 return lines;
}
const results=new Set(["success","failure","skipped","cancelled"]);
const safe=value=>String(value??"").replace(/[\r\n\t]+/g," ").replace(/[&<>|\[\]\\`*_]/g,c=>"&#"+c.charCodeAt(0)+";");
function link(label,url){
 const u=new URL(url);
 if(u.protocol!=="https:"||u.username||u.password)throw Error("Report links must be HTTPS");
 return "["+safe(label)+"]("+u.href.replace(/\(/g,"%28").replace(/\)/g,"%29")+")";
}
function render(needs,config,{server="https://github.com",repository,runId,attempt,sha,jobs=[],artifactCount="?",artifacts=[],quality,runnerOS="unknown"}={}){
 if(!/^[\w.-]+\/[\w.-]+$/.test(repository||"")||!/^\d+$/.test(String(runId))||!/^\d+$/.test(String(attempt))||!/^[a-f0-9]{40}$/.test(sha||""))throw Error("Invalid run identity");
 const base=server+"/"+repository+"/actions/runs/"+runId;
 const counts=Object.fromEntries([...results].map(r=>[r,0]));
 const entries=Object.entries(needs);
 for(const [id,v] of entries){
  if(!/^[\w-]+$/.test(id)||!results.has(v.result))throw Error("Invalid job result");
  counts[v.result]++;
 }
 const outcome=counts.failure?"Failed":counts.cancelled?"Cancelled":counts.success?"Completed":"No jobs executed";
 const symbols={success:badge("Passed","success"),failure:badge("Failed","failure"),skipped:badge("Skipped","neutral"),cancelled:badge("Cancelled","neutral")};
 const runner={Linux:["ubuntu-latest","C65335","ubuntu"],Windows:["windows-latest","0078D4","windows"],macOS:["macos-latest","62666B","apple"]}[runnerOS]||["runner unknown","6F42C1","lu:Server"];
 const dot=counts.failure?"F85149":counts.cancelled||!counts.success?"8B949E":"3FB950";
 const lines=['<h1 align="center">'+attr(config.title||"CI Execution")+'</h1>',"",'<p align="center">'+[header("",...runner),header("CI",outcome.toLowerCase(),"24292F","ri:FaCircle",dot,10),header("artifacts",artifactCount,"A36F21","lu:Package")].join("&nbsp;&nbsp;")+'</p>',"",'<p align="center"><strong>'+attr(outcome)+'</strong></p>',"",'<table align="center"><thead><tr><th align="center">Repository</th><th align="center">Source commit</th><th align="center">Attempt</th></tr></thead><tbody><tr><td align="center"><a href="'+attr(server+"/"+repository)+'">'+attr(repository)+'</a></td><td align="center"><a href="'+attr(server+"/"+repository+"/commit/"+sha)+'"><code>'+sha.slice(0,12)+'</code></a></td><td align="center">'+attempt+'</td></tr></tbody></table>',"",'<p align="center">'+badge("Open this run and its artifacts","pending","githubactions",base)+'&nbsp;&nbsp;'+badge("Repository","info","github",server+"/"+repository)+'</p>',"","## Components","","| Passed | Failed | Skipped | Cancelled |","| ---: | ---: | ---: | ---: |","| "+[counts.success,counts.failure,counts.skipped,counts.cancelled].join(" | ")+" |","","| Component | Result | Details |","| --- | --- | --- |"];
 const actions=[];
 for(const [id,v] of entries){
  const spec=config.jobs?.[id]||{};
  const names=[id,spec.jobName,spec.label].filter(Boolean);
  const related=jobs.filter(j=>names.some(n=>j.name===n||j.name.startsWith(n+" / ")||j.name.startsWith(n+" (")));
  const failed=related.filter(j=>j.conclusion==="failure");
  const detail=failed.flatMap(j=>(j.steps||[]).filter(s=>s.conclusion==="failure").map(s=>safe(j.name+": "+s.name)));
  const blocked=(spec.dependsOn||[]).filter(k=>needs[k]&&["failure","cancelled","skipped"].includes(needs[k].result));
  const explanation=v.result==="skipped"?(blocked.length?"Prerequisite did not complete: "+blocked.map(safe).join(", "):safe(spec.skip||"Not selected or job condition false")):detail.join("; ");
  const target=(failed[0]||related[0])?.id;
  lines.push("| "+(Number.isSafeInteger(target)?link(spec.label||id,base+"/job/"+target):safe(spec.label||id))+" | "+symbols[v.result]+" | "+(explanation||"—")+" |");
  if(v.result==="failure"||v.result==="cancelled"){
   actions.push("### "+safe(spec.label||id),"",safe(spec[v.result]||"Inspect the failed job logs, correct the cause, then rerun the appropriate operation."),"");
   for(const a of spec.links||[])actions.push(badge(a.label,"info","lu:ExternalLink",a.url));
   if(Number.isSafeInteger(target))actions.push(badge("Inspect job logs","failure","githubactions",base+"/job/"+target));
   actions.push("");
  }
 }
 if(actions.length)lines.push("## What needs attention","",...actions);
 else lines.push("## What needs attention","","No failed or cancelled prerequisites require intervention.","");
 if(quality!==undefined)lines.push(...qualitySections(quality,base));
 if(artifacts.length){lines.push("<details><summary>Artifacts</summary>","","| Artifact | Download |","| --- | --- |");for(const a of artifacts)if(Number.isSafeInteger(a.id)&&!a.expired)lines.push("| "+safe(a.name)+" | "+link("Open artifact",base+"/artifacts/"+a.id)+" |");lines.push("","</details>","");}
 if(jobs.length){
  lines.push("<details><summary>Detailed job and step results</summary>","","| Job | Step | Result |","| --- | --- | --- |");
  for(const j of jobs.filter(j=>j.conclusion&&entries.some(([id])=>[id,config.jobs?.[id]?.jobName,config.jobs?.[id]?.label].filter(Boolean).some(n=>j.name===n||j.name.startsWith(n+" / ")||j.name.startsWith(n+" ("))))){
   for(const s of j.steps||[])if(s.conclusion)lines.push("| "+safe(j.name)+" | "+safe(s.name)+" | "+safe(s.conclusion)+" |");
  }
  lines.push("","</details>","");
 }
 return lines.join("\n")+"\n";
}
async function collect({api,repository,runId,attempt,token,request=fetch}){
 if(!token)return [];
 const jobs=[];
 for(let page=1;page<=20;page++){
  const url=api+"/repos/"+repository+"/actions/runs/"+runId+"/attempts/"+attempt+"/jobs?per_page=100&page="+page;
  const response=await request(url,{headers:{Authorization:"Bearer "+token,Accept:"application/vnd.github+json"},redirect:"error",signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error("Job details unavailable (HTTP "+response.status+")");
  const batch=(await response.json()).jobs;
  if(!Array.isArray(batch))throw Error("Invalid job response");
  jobs.push(...batch);
  if(batch.length<100)return jobs;
 }
 throw Error("Job pagination limit exceeded");
}
async function collectArtifacts({api,repository,runId,token,request=fetch}){
 if(!token)return {count:"?",artifacts:[]};
 const url=api+"/repos/"+repository+"/actions/runs/"+runId+"/artifacts?per_page=100";
 const response=await request(url,{headers:{Authorization:"Bearer "+token,Accept:"application/vnd.github+json"},redirect:"error",signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw Error("Artifacts unavailable");
 const data=await response.json();
 if(!Number.isSafeInteger(data.total_count)||data.total_count<0||!Array.isArray(data.artifacts))throw Error("Invalid artifact inventory");
 return {count:data.total_count,artifacts:data.artifacts};
}
function readQuality(artifacts,{repository,runId,token,download=execFileSync}){
 const out={};
 for(const name of ["code-review-findings","rules-audit-findings"]){
  if(!artifacts.some(a=>a.name===name&&!a.expired&&Number.isSafeInteger(a.size_in_bytes)&&a.size_in_bytes<=4*1024*1024))continue;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"ci-report-"));
  try{
   download("gh",["run","download",String(runId),"--repo",repository,"--name",name,"--dir",dir],{env:{...process.env,GH_TOKEN:token},stdio:"ignore",timeout:30000});
   const file=path.join(dir,"diagnostics.json"),stat=fs.lstatSync(file);
   if(stat.isFile()&&stat.size<=8*1024*1024)out[name]=JSON.parse(fs.readFileSync(file,"utf8"));
  }catch{console.warn("Quality artifact unavailable: "+name);}
  finally{fs.rmSync(dir,{recursive:true,force:true});}
 }
 return out;
}
module.exports={render,collect,collectArtifacts,readQuality};
if(require.main===module)(async()=>{
 const e=process.env,needs=JSON.parse(e.REPORT_RESULTS),config=JSON.parse(fs.readFileSync(e.REPORT_CONFIG,"utf8"));
 const context={repository:e.GITHUB_REPOSITORY,runId:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,sha:e.GITHUB_SHA,server:e.GITHUB_SERVER_URL};
 let jobs=[];
 try{jobs=await collect({...context,api:e.GITHUB_API_URL,token:e.GH_TOKEN});}catch{console.warn("Job details unavailable; reporting authoritative needs results only");}
 let inventory={count:"?",artifacts:[]};
 try{inventory=await collectArtifacts({...context,api:e.GITHUB_API_URL,token:e.GH_TOKEN});}catch{console.warn("Artifact inventory unavailable");}
 const quality=config.quality===true?readQuality(inventory.artifacts,{...context,token:e.GH_TOKEN}):undefined;
 fs.appendFileSync(e.GITHUB_STEP_SUMMARY,render(needs,config,{...context,jobs,artifactCount:inventory.count,artifacts:inventory.artifacts,quality,runnerOS:e.RUNNER_OS}));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
