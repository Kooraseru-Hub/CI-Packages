"use strict";
// This entrypoint is installed from an accepted upstream package, not from the
// consumer checkout. The consumer is only read as data and never executed.
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {execFileSync}=require("node:child_process");
const {prepare,trusted,autoMergeEligible}=require("./update-plan.cjs");
const SHA=/^[a-f0-9]{40}$/;
const REPO=/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH=/^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
function check(ok,message){if(!ok)throw Error(message);}
function ensureCurrent(actual,expected,label){check(actual===expected,label+" advanced; regenerate the update from the current revision");}
function protectedPolicy(repo,branch,api){
 const details=api("repos/"+repo);
 const rules=api("repos/"+repo+"/rules/branches/"+encodeURIComponent(branch));
 const gate=rules.find(r=>r.type==="required_status_checks"&&r.parameters?.strict_required_status_checks_policy===true&&
  r.parameters?.required_status_checks?.some(c=>c.context==="CI Required"));
 if(!gate||!Number.isSafeInteger(gate.ruleset_id))return false;
 const ruleset=api("repos/"+repo+"/rulesets/"+gate.ruleset_id);
 return ruleset.enforcement==="active"&&ruleset.rules?.some(r=>r.type==="pull_request")&&autoMergeEligible({
  requiredChecks:gate.parameters.required_status_checks.map(r=>r.context),strict:true,bypassActors:ruleset.bypass_actors,
  autoMerge:details.allow_auto_merge,branchProtected:true
 });
}
async function main(env=process.env){
 trusted(env);
 const upstream=env.GITHUB_REPOSITORY,consumer=env.UPDATE_CONSUMER,next=env.GITHUB_SHA,upstreamBranch=env.CI_DEFAULT_BRANCH;
 check(REPO.test(consumer||"")&&consumer.split("/")[0]===upstream.split("/")[0]&&consumer!==upstream,"Consumer must be an explicitly configured repository in the upstream organization");
 check(BRANCH.test(upstreamBranch||"")&&env.GH_TOKEN&&env.LOCK_READ_TOKEN,"Missing trusted update credentials");
 const lockExe=env.ACTION_LOCK_EXE;
 check(path.isAbsolute(lockExe||"")&&fs.lstatSync(lockExe).isFile(),"Missing trusted lock generator");
 const clean={PATH:env.PATH,HOME:env.HOME,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",GIT_TERMINAL_PROMPT:"0"};
 const writeEnv={...clean,GH_TOKEN:env.GH_TOKEN};
 const readEnv={...clean,GH_TOKEN:env.LOCK_READ_TOKEN};
 const exec=(program,args,opts={})=>execFileSync(program,args,{encoding:"utf8",timeout:120000,maxBuffer:64*1024*1024,stdio:["pipe","pipe","pipe"],...opts});
 const gh=(args,input)=>exec("gh",args,{env:writeEnv,input});
 const api=(endpoint)=>JSON.parse(gh(["api","--method","GET",endpoint]));
 const head=(repo,branch)=>api("repos/"+repo+"/git/ref/heads/"+encodeURIComponent(branch)).object.sha;
 ensureCurrent(head(upstream,upstreamBranch),next,"Upstream");
 const info=api("repos/"+consumer),base=info.default_branch;
 check(BRANCH.test(base||"")&&!info.archived,"Invalid or archived consumer");
 const prior=head(consumer,base);
 check(SHA.test(prior),"Invalid consumer revision");
 const temporary=fs.mkdtempSync(path.join(os.tmpdir(),"upstream-update-"));
 const directory=path.join(temporary,"consumer");
 try{
  exec("git",["clone","--no-checkout","--quiet","https://github.com/"+consumer+".git",directory],{env:clean});
  const git=(args,input,settings={})=>exec("git",args,{cwd:directory,env:clean,input,...settings});
  git(["-c","core.hooksPath=/dev/null","checkout","--detach",prior]);
  git(["fetch","--no-tags","https://github.com/"+upstream+".git","refs/heads/"+upstreamBranch]);
  ensureCurrent(git(["rev-parse","FETCH_HEAD"]).trim(),next,"Fetched upstream");
  const result=prepare({directory,upstream,next,consumer:prior,git,regenerate:()=>{
   exec(lockExe,["--no-narrow"],{cwd:directory,env:readEnv});
   exec(lockExe,["--verify","--no-narrow"],{cwd:directory,env:readEnv});
  }});
  if(result.outcome==="current"){console.log(JSON.stringify(result));return;}
  // Verify even if only a non-workflow file changed. No unverified lock may
  // ride an otherwise valid infrastructure update.
  exec(lockExe,["--verify-local"],{cwd:directory,env:readEnv});
  exec(lockExe,["--verify","--no-narrow"],{cwd:directory,env:readEnv});
  const tree=git(["write-tree"]).trim();
  const message="Update infrastructure from "+upstream+" at "+next+"\n\nConsumer-base: "+prior;
  const commit=git(["-c","user.name=Kooraseru Hub Updates","-c","user.email=updates@users.noreply.github.com","-c","commit.gpgsign=false","commit-tree",tree,"-p",prior,"-m",message]).trim();
  check(SHA.test(commit),"Invalid update commit");
  const branch=result.branch;
  const remote=git(["ls-remote","--heads","origin","refs/heads/"+branch]).trim().split(/\s+/)[0];
  ensureCurrent(head(upstream,upstreamBranch),next,"Upstream");
  ensureCurrent(head(consumer,base),prior,"Consumer");
  let actual=commit;
  if(remote){
   check(SHA.test(remote),"Invalid existing update branch");
   git(["fetch","--no-tags","origin","refs/heads/"+branch]);
   check(git(["rev-parse",remote+"^{tree}"]).trim()===tree&&git(["rev-parse",remote+"^"]).trim()===prior,"Existing update branch contains different changes; do not overwrite");
   actual=remote;
  }else{
   // Never force-push or update the consumer's default branch.
   git(["-c","credential.helper=","-c","credential.helper=!gh auth git-credential","push","origin",commit+":refs/heads/"+branch],undefined,{env:writeEnv});
  }
  const open=JSON.parse(gh(["pr","list","--repo",consumer,"--state","open","--head",branch,"--base",base,"--json","number,headRefOid,url"]));
  let pr;
  if(open.length===1){pr=open[0];ensureCurrent(pr.headRefOid,actual,"Existing update PR");}
  else{
   check(open.length===0,"Ambiguous existing update PR");
   const url=gh(["pr","create","--repo",consumer,"--head",branch,"--base",base,"--title","chore: update infrastructure from "+upstream.split("/")[1]+" "+next.slice(0,12),"--body","Accepted upstream: "+upstream+"@"+next+"\nConsumer baseline: "+prior+"\n\nRevision-bound managed update; full lock verification performed. CI Required must pass before merging. No product source, content or release records were overwritten."]).trim();
   pr=JSON.parse(gh(["pr","view",url,"--repo",consumer,"--json","number,headRefOid,url"]));
   ensureCurrent(pr.headRefOid,actual,"Created update PR");
  }
  // Auto-merge is opt-in and depends on externally enforced protection.
  // An inaccessible ruleset is not evidence of safe protection.
  let enabled=false;
  if(env.UPDATE_AUTO_MERGE==="true"){
   let eligible=false;
   try{eligible=protectedPolicy(consumer,base,api);}catch{console.warn("::warning::Unable to verify downstream protection; automatic merge remains disabled");}
   if(eligible){
    gh(["pr","merge",String(pr.number),"--repo",consumer,"--auto","--squash","--match-head-commit",actual]);
    enabled=true;
   }else console.warn("::warning::Downstream protection/auto-merge policy not verified; review the update PR normally");
  }
  console.log(JSON.stringify({outcome:"update-pr",url:pr.url,head:actual,upstream:next,autoMerge:enabled}));
 }finally{fs.rmSync(temporary,{recursive:true,force:true});}
}
module.exports={ensureCurrent,protectedPolicy,main};
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
