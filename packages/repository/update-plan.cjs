"use strict";
const fs=require("node:fs"),path=require("node:path");
const {execFileSync}=require("node:child_process");
const sha=/^[a-f0-9]{40}$/,repo=/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const allowed=new Set([".github/**","dependencies/packages/**",".vscode/**","schemas/**","tests/studio/benchmark/Runner.luau"]);
const safePath=value=>typeof value==="string"&&value.length>0&&!/[\x00-\x1f\x7f\\]/.test(value)&&!value.startsWith("/")&&!value.split("/").some(p=>!p||p==="."||p==="..");
function config(value,upstream){
 if(!value||value.schema!==1||!repo.test(upstream)||value.upstream!==upstream||!sha.test(value.revision||"")||
  !Array.isArray(value.managed)||!value.managed.length||value.managed.some(p=>!allowed.has(p)))
   throw Error("Uninitialized or invalid upstream ownership; reconcile a reviewed baseline first");
 return value;
}
function managed(file,patterns){
 return safePath(file)&&file!==".github/workflows/actions.lock"&&patterns.some(p=>p.endsWith("/**")?file.startsWith(p.slice(0,-2)):file===p);
}
function plan({previous,next,consumer,files}){
 if(!sha.test(previous)||!sha.test(next)||!sha.test(consumer)||!Array.isArray(files))throw Error("Invalid revision identity");
 const branch="updates/upstream-"+next.slice(0,12)+"-"+consumer.slice(0,8);
 return {previous,next,consumer,branch,files};
}
function prepare({directory,upstream,next,consumer,git,regenerate}){
 const file=path.join(directory,"config/template.json");
 if(!fs.lstatSync(file).isFile()||fs.realpathSync(file)!==file)throw Error("Template identity must be a regular consumer-owned file");
 const read=()=>JSON.parse(fs.readFileSync(file,"utf8"));
 const cfg=config(read(),upstream);
 if(!sha.test(next)||!sha.test(consumer))throw Error("Invalid update identity");
 if(git(["rev-parse","HEAD"]).trim()!==consumer||git(["status","--porcelain"]).trim())throw Error("Consumer checkout is not clean and revision bound");
 if(cfg.revision===next)return {outcome:"current",next};
 git(["merge-base","--is-ancestor",cfg.revision,next]);
 const paths=git(["diff","--name-only","-z","--no-renames",cfg.revision,next,"--",...cfg.managed.map(p=>p.endsWith("/**")?p.slice(0,-3):p)]).split("\0").filter(Boolean);
 const files=paths.filter(p=>managed(p,cfg.managed));
 const result=plan({previous:cfg.revision,next,consumer,files});
 // No execution of consumer code; git performs the merge, then a trusted
 // upstream-installed lock generator verifies the combined workflow graph.
 if(files.length){
  const patch=git(["diff","--binary","--full-index","--no-renames",cfg.revision,next,"--",...files]);
  try{git(["apply","--3way","--index","-"],patch);}
  catch{throw Error("Upstream changes conflict with consumer-owned modifications; review the conflicting paths, never overwrite");}
 }
 fs.writeFileSync(path.join(directory,"config/template.json"),JSON.stringify({...cfg,revision:next},null,2)+"\n");
 if(paths.some(p=>p.startsWith(".github/workflows/")||/(^|\/)action\.ya?ml$/.test(p)))regenerate();
 git(["add","-A"]);
 const staged=git(["diff","--cached","--name-only","-z"]).split("\0").filter(Boolean);
 if(staged.some(p=>p!=="config/template.json"&&p!==".github/workflows/actions.lock"&&!managed(p,cfg.managed)))throw Error("Update escaped the managed file set");
 git(["diff","--cached","--check"]);
 return {outcome:"prepared",...result,staged};
}
function trusted(env){
 if(env.GITHUB_ACTIONS!=="true"||env.ACT==="true"||env.GITHUB_EVENT_NAME!=="push"||
   env.GITHUB_REF!=="refs/heads/"+env.CI_DEFAULT_BRANCH||!sha.test(env.GITHUB_SHA||"")||
   !repo.test(env.GITHUB_REPOSITORY||""))throw Error("Updates require an accepted upstream source push");
}
function autoMergeEligible({requiredChecks,strict,bypassActors,autoMerge,branchProtected}){
 return autoMerge===true&&branchProtected===true&&strict===true&&Array.isArray(bypassActors)&&bypassActors.length===0&&
 Array.isArray(requiredChecks)&&requiredChecks.includes("CI Required");
}
module.exports={config,managed,plan,prepare,trusted,autoMergeEligible};
