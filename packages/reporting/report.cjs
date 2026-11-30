"use strict";
const fs=require("node:fs");
const results=new Set(["success","failure","skipped","cancelled"]);
const safe=value=>String(value??"").replace(/[\r\n\t]+/g," ").replace(/[&<>|\[\]\\`*_]/g,c=>"&#"+c.charCodeAt(0)+";");
function link(label,url){
 const u=new URL(url);
 if(u.protocol!=="https:"||u.username||u.password)throw Error("Report links must be HTTPS");
 return "["+safe(label)+"]("+u.href.replace(/\(/g,"%28").replace(/\)/g,"%29")+")";
}
function render(needs,config,{server="https://github.com",repository,runId,attempt,sha,jobs=[]}={}){
 if(!/^[\w.-]+\/[\w.-]+$/.test(repository||"")||!/^\d+$/.test(String(runId))||!/^\d+$/.test(String(attempt))||!/^[a-f0-9]{40}$/.test(sha||""))throw Error("Invalid run identity");
 const base=server+"/"+repository+"/actions/runs/"+runId;
 const counts=Object.fromEntries([...results].map(r=>[r,0]));
 const entries=Object.entries(needs);
 for(const [id,v] of entries){
  if(!/^[\w-]+$/.test(id)||!results.has(v.result))throw Error("Invalid job result");
  counts[v.result]++;
 }
 const outcome=counts.failure?"Failed":counts.cancelled?"Cancelled":counts.success?"Completed":"No jobs executed";
 const symbols={success:"✅ Passed",failure:"❌ Failed",skipped:"⏭️ Skipped",cancelled:"⚪ Cancelled"};
 const lines=["# "+safe(config.title||"Execution report"),"", "**"+outcome+"** · "+link("Run "+runId,base)+" · Attempt "+attempt+" · "+link(sha.slice(0,12),server+"/"+repository+"/commit/"+sha),"","| Passed | Failed | Skipped | Cancelled |","| ---: | ---: | ---: | ---: |","| "+[counts.success,counts.failure,counts.skipped,counts.cancelled].join(" | ")+" |","","## Results","","| Component | Result | Details |","| --- | --- | --- |"];
 const actions=[];
 for(const [id,v] of entries){
  const spec=config.jobs?.[id]||{};
  const related=jobs.filter(j=>j.name===id||j.name.startsWith(id+" / ")||j.name.startsWith(id+" ("));
  const failed=related.filter(j=>j.conclusion==="failure");
  const detail=failed.flatMap(j=>(j.steps||[]).filter(s=>s.conclusion==="failure").map(s=>safe(j.name+": "+s.name)));
  const blocked=(spec.dependsOn||[]).filter(k=>needs[k]&&["failure","cancelled","skipped"].includes(needs[k].result));
  const explanation=v.result==="skipped"?(blocked.length?"Prerequisite did not complete: "+blocked.map(safe).join(", "):safe(spec.skip||"Not selected or job condition false")):detail.join("; ");
  const target=(failed[0]||related[0])?.id;
  lines.push("| "+(Number.isSafeInteger(target)?link(spec.label||id,base+"/job/"+target):safe(spec.label||id))+" | "+symbols[v.result]+" | "+(explanation||"—")+" |");
  if(v.result==="failure"||v.result==="cancelled"){
   actions.push("### "+safe(spec.label||id),"",safe(spec[v.result]||"Inspect the failed job logs, correct the cause, then rerun the appropriate operation."),"");
   for(const a of spec.links||[])actions.push("- "+link(a.label,a.url));
   if(Number.isSafeInteger(target))actions.push("- "+link("Inspect job logs",base+"/job/"+target));
   actions.push("");
  }
 }
 if(actions.length)lines.push("## Next steps","",...actions);
 else lines.push("## Next steps","","No failed or cancelled prerequisites require intervention.","");
 if(jobs.length){
  lines.push("<details><summary>Detailed job and step results</summary>","","| Job | Step | Result |","| --- | --- | --- |");
  for(const j of jobs.filter(j=>j.conclusion&&entries.some(([id])=>j.name===id||j.name.startsWith(id+" / ")||j.name.startsWith(id+" (")))){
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
module.exports={render,collect};
if(require.main===module)(async()=>{
 const e=process.env,needs=JSON.parse(e.REPORT_RESULTS),config=JSON.parse(fs.readFileSync(e.REPORT_CONFIG,"utf8"));
 const context={repository:e.GITHUB_REPOSITORY,runId:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,sha:e.GITHUB_SHA,server:e.GITHUB_SERVER_URL};
 let jobs=[];
 try{jobs=await collect({...context,api:e.GITHUB_API_URL,token:e.GH_TOKEN});}catch{console.warn("Job details unavailable; reporting authoritative needs results only");}
 fs.appendFileSync(e.GITHUB_STEP_SUMMARY,render(needs,config,{...context,jobs}));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
