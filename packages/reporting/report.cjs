"use strict";
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {execFileSync}=require("node:child_process");
const {configBase,entry,explicitEntry}=require("../repository/config-path.cjs");
const {loadPresentation,fill}=require("./presentation.cjs");
const defaultPresentation=loadPresentation();
const attr=value=>String(value??"").replace(/[&<>"']/g,c=>"&#"+c.charCodeAt(0)+";");
const segment=value=>String(value).replace(/_/g,"__").replace(/-/g,"--").replace(/\s+/g,"_");
function badge(label,color,icon,href,style=defaultPresentation){
 const url=new URL("https://shieldcn.dev/badge/"+encodeURIComponent(segment(label))+".svg");
 for(const [k,v] of Object.entries({variant:icon?style.badges.variant:style.badges.iconless_variant,color:style.palette[color],size:style.badges.size,logoColor:style.badges.logo_color,labelTextColor:style.badges.text_color,...(icon?{logo:icon}:{})}))url.searchParams.set(k,v);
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
function qualitySections(reports,base,style){
 const makeBadge=(...args)=>badge(...[args[0],args[1],args[2],args[3],style]);
 const lines=["## Review",""];
 for(const [key,label] of [["code-review-findings","Code review"],["rules-audit-findings","Rules audit"]]){
  const report=reports[key];
  lines.push("<details><summary>"+label+"</summary>","");
  if(!report||report.version!==1||!Array.isArray(report.diagnostics)){lines.push("Report unavailable; inspect the validation job and artifacts.","","</details>","");continue;}
  const actual=report.diagnostics.filter(x=>x&&!x.fixture&&["error","warning","information"].includes(x.severity));
  const counts=Object.fromEntries(["error","warning","information"].map(k=>[k,actual.filter(x=>x.severity===k).length]));
  lines.push([makeBadge(counts.error+" errors",counts.error?"failure":"success"),makeBadge(counts.warning+" warnings",counts.warning?"warning":"success"),makeBadge(counts.information+" information","info")].join(" "), "", "Blocking errors: "+(Number.isSafeInteger(report.blocking)?report.blocking:"unknown")+". "+(report.base?"Scope: changed files (including infrastructure errors).":"Scope: whole repository."),"");
  const groups=new Map();
  for(const item of actual){const source=String(item.source||"Unknown").slice(0,120);const count=groups.get(source)||{error:0,warning:0,information:0};count[item.severity]++;groups.set(source,count);}
  if(groups.size){lines.push("| Checker / rule | Errors | Warnings | Information |","| --- | ---: | ---: | ---: |");for(const [source,count] of [...groups].sort(([a],[b])=>a.localeCompare(b)))lines.push("| "+safe(source)+" | "+count.error+" | "+count.warning+" | "+count.information+" |");lines.push("");}
  if(actual.length){lines.push("| Location | Severity | Finding |","| --- | --- | --- |");for(const item of actual.slice(0,100))lines.push("| "+safe(String(item.file||"").slice(0,240)+":"+String(item.line||""))+" | "+safe(item.severity)+" | "+safe(String(item.message||"").slice(0,500))+" |");if(actual.length>100)lines.push("","Additional findings are available in the artifact.");lines.push("");}
  lines.push(makeBadge("Open artifacts","pending","githubactions",base),"","</details>","");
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
function render(needs,config,{server="https://github.com",repository,runId,attempt,sha,jobs=[],artifactCount="?",artifacts=[],quality,runnerOS="unknown",presentation=defaultPresentation}={}){
 if(!/^[\w.-]+\/[\w.-]+$/.test(repository||"")||!/^\d+$/.test(String(runId))||!/^\d+$/.test(String(attempt))||!/^[a-f0-9]{40}$/.test(sha||""))throw Error("Invalid run identity");
 const base=server+"/"+repository+"/actions/runs/"+runId;
 const counts=Object.fromEntries([...results].map(r=>[r,0]));
 const entries=Object.entries(needs);
 for(const [id,v] of entries){
  if(!/^[\w-]+$/.test(id)||!results.has(v.result))throw Error("Invalid job result");
  counts[v.result]++;
 }
 const unexpected=entries.filter(([id,v])=>v.result==="skipped"&&!config.jobs?.[id]?.skip&&!(config.jobs?.[id]?.dependsOn||[]).some(k=>needs[k]&&["failure","cancelled","skipped"].includes(needs[k].result)));
 const outcome=counts.failure?"Failed":counts.cancelled?"Cancelled":unexpected.length?"Incomplete":counts.success?"Completed":"No jobs executed";
 const style=presentation,makeBadge=(label,color,icon,href)=>badge(label,color,icon,href,style);
 const template=(name,values)=>fill(style.templates[name],values).trimEnd();
 const symbols={success:makeBadge("Passed","success"),failure:makeBadge("Failed","failure"),skipped:makeBadge("Skipped","neutral"),cancelled:makeBadge("Cancelled","neutral")};
 const h=style.header;
 const runner={Linux:["ubuntu-latest",h.runner_ubuntu,"ubuntu"],Windows:["windows-latest",h.runner_windows,"windows"],macOS:["macos-latest",h.runner_macos,"apple"]}[runnerOS]||["runner unknown",h.runner_other,"lu:Server"];
 const dot=counts.failure||unexpected.length?h.failure_dot:counts.cancelled||!counts.success?h.neutral_dot:h.success_dot;
 const headerBadges=[header("",...runner),header("CI",outcome.toLowerCase(),h.status_background,"ri:FaCircle",dot,10),header("artifacts",artifactCount,h.artifacts_background,"lu:Package")].join("&nbsp;&nbsp;");
 const urls={run_url:base,repository_url:server+"/"+repository,execution_url:base};
 const button=name=>{const b=style.buttons[name];return makeBadge(b.label,b.color,b.logo,urls[b.target]);};
 const overview=template("execution/overview/root.md",{repository_url_html:attr(urls.repository_url),repository_html:attr(repository),source_sha_html:attr(sha.slice(0,12)),selected_count_html:String(entries.length),artifacts_button:button("artifacts"),repository_button:button("repository")});
 const lines=[],groups=new Map();
 const actions=[];
 for(const [id,v] of entries){
  const spec=config.jobs?.[id]||{};
  const names=[id,spec.jobName,spec.label].filter(Boolean);
  const related=jobs.filter(j=>names.some(n=>j.name===n||j.name.startsWith(n+" / ")||j.name.startsWith(n+" (")));
  const failed=related.filter(j=>j.conclusion==="failure");
  const detail=failed.flatMap(j=>(j.steps||[]).filter(s=>s.conclusion==="failure").map(s=>safe(j.name+": "+s.name)));
  const blocked=(spec.dependsOn||[]).filter(k=>needs[k]&&["failure","cancelled","skipped"].includes(needs[k].result));
  const explanation=v.result==="skipped"?(blocked.length?"Prerequisite did not complete: "+blocked.map(safe).join(", "):safe(spec.skip||"Unexpected skip: required execution not established")):detail.join("; ");
  const target=(failed[0]||related[0])?.id;
  const group=spec.group||"Execution";
  const rows=groups.get(group)||[];
  rows.push(template("shared/components/component/root.md",{name:attr(spec.label||id),status_marker:symbols[v.result],details_links:(Number.isSafeInteger(target)?makeBadge("Job logs","info","githubactions",base+"/job/"+target)+" ":"")+(explanation||"—")}));
  groups.set(group,rows);
  if(v.result==="failure"||v.result==="cancelled"||unexpected.some(([key])=>key===id)){
   actions.push("### "+safe(spec.label||id),"",safe(spec[v.result]||"Inspect the failed job logs, correct the cause, then rerun the appropriate operation."),"");
   const links=new Map();
   for(const a of spec.links||[])if(!links.has(a.url))links.set(a.url,makeBadge(a.label,"info","lu:ExternalLink",a.url));
   for(const j of failed)if(Number.isSafeInteger(j.id))links.set(base+"/job/"+j.id,makeBadge("logs: "+j.name,"failure","githubactions",base+"/job/"+j.id));
   if(!failed.length&&Number.isSafeInteger(target))links.set(base+"/job/"+target,makeBadge("Inspect job logs","failure","githubactions",base+"/job/"+target));
   if(detail.length)actions.push("Failed steps: "+detail.join("; "),"");
   actions.push([...links.values()].join(" "));
   actions.push("");
  }
 }
 const attention=actions.length?actions.join("\n"):"No failed or cancelled prerequisites require intervention.";
 lines.push(template("shared/attention.md",{attention}),"",overview,"");
 const componentTree=[...groups].map(([name,rows])=>template("shared/components/group/root.md",{heading:"###",name:safe(name),content:['<table><thead><tr><th>Component</th><th>Result</th><th>Details</th></tr></thead><tbody>',...rows,'</tbody></table>'].join("\n")})).join("\n\n");
 lines.push(template("shared/components/root.md",{component_tree:componentTree}),"");
 if(quality!==undefined)lines.push(...qualitySections(quality,base,style));
 if(artifacts.length){lines.push("<details><summary>Artifacts</summary>","","| Artifact | Download |","| --- | --- |");for(const a of artifacts)if(Number.isSafeInteger(a.id)&&!a.expired)lines.push("| "+safe(a.name)+" | "+link("Open artifact",base+"/artifacts/"+a.id)+" |");lines.push("","</details>","");}
 if(jobs.length){
  lines.push("<details><summary>Detailed job and step results</summary>","","| Job | Step | Result |","| --- | --- | --- |");
  for(const j of jobs.filter(j=>j.conclusion&&entries.some(([id])=>[id,config.jobs?.[id]?.jobName,config.jobs?.[id]?.label].filter(Boolean).some(n=>j.name===n||j.name.startsWith(n+" / ")||j.name.startsWith(n+" ("))))){
   for(const s of j.steps||[])if(s.conclusion)lines.push("| "+safe(j.name)+" | "+safe(s.name)+" | "+safe(s.conclusion)+" |");
  }
  lines.push("","</details>","");
 }
 return template("execution/root.md",{stage_title:attr(config.title||"CI Execution"),header_badges:headerBadges,result_block:'<p align="center"><strong>'+attr(outcome)+'</strong></p>',children:lines.join("\n")})+"\n";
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
function reportInputs(root, filename) {
 const base=configBase(root);
 const config=JSON.parse(fs.readFileSync(explicitEntry(root,filename,base),"utf8"));
 const presentation=loadPresentation(entry(root,base+"/reports","directory",true)??undefined);
 return {config,presentation};
}
module.exports={render,collect,collectArtifacts,readQuality,reportInputs};
if(require.main===module)(async()=>{
 const e=process.env,needs=JSON.parse(e.REPORT_RESULTS);
 const {config,presentation}=reportInputs(process.cwd(),e.REPORT_CONFIG);
 const context={repository:e.GITHUB_REPOSITORY,runId:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,sha:e.GITHUB_SHA,server:e.GITHUB_SERVER_URL};
 let jobs=[];
 try{jobs=await collect({...context,api:e.GITHUB_API_URL,token:e.GH_TOKEN});}catch{console.warn("Job details unavailable; reporting authoritative needs results only");}
 let inventory={count:"?",artifacts:[]};
 try{inventory=await collectArtifacts({...context,api:e.GITHUB_API_URL,token:e.GH_TOKEN});}catch{console.warn("Artifact inventory unavailable");}
 const quality=config.quality===true?readQuality(inventory.artifacts,{...context,token:e.GH_TOKEN}):undefined;
 fs.appendFileSync(e.GITHUB_STEP_SUMMARY,render(needs,config,{...context,jobs,artifactCount:inventory.count,artifacts:inventory.artifacts,quality,runnerOS:e.RUNNER_OS,presentation}));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
