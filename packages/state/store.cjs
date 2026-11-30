"use strict";
const {safePath}=require("./state.cjs");
const hex=/^[a-f0-9]{40}$/;
const check=(ok,message)=>{if(!ok)throw Error(message);};
function store({repository,branch="main",name,token,request=fetch}){
  check(/^[\w.-]+\/[\w.-]+$/.test(repository)&&/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(branch),"Invalid state repository or branch");
  safePath(name);
  check(name.endsWith(".json")&&typeof token==="string"&&token&&!/[\r\n]/.test(token),"Expected state JSON path and GitHub token");
  const route="/repos/"+repository+"/contents/state/"+name.split("/").map(encodeURIComponent).join("/");
  async function call(method,path,body){
    return request("https://api.github.com"+path,{method,headers:{Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28",Authorization:"Bearer "+token,...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined,redirect:"error",credentials:"omit",cache:"no-store",signal:AbortSignal.timeout(20000)});
  }
  async function verify(){
    const res=await call("GET","/repos/"+repository+"/git/ref/heads/"+branch);
    check(res.ok,"State branch must already exist");
    const ref=await res.json();
    check(ref.ref==="refs/heads/"+branch&&ref.object?.type==="commit"&&hex.test(ref.object.sha),"Invalid state branch identity");
    // Never create new state alongside the old root.
    const legacy=await call("GET","/repos/"+repository+"/contents/.ci-state?ref="+encodeURIComponent(branch));
    check(legacy.status===404,"Legacy state must be migrated before provisioning");
  }
  async function read(){
    const res=await call("GET",route+"?ref="+encodeURIComponent(branch));
    if(res.status===404)return null;
    check(res.ok,"State read failed (HTTP "+res.status+")");
    const file=await res.json();
    check(file.type==="file"&&file.encoding==="base64"&&hex.test(file.sha)&&typeof file.content==="string","Invalid state file");
    return {sha:file.sha,record:JSON.parse(Buffer.from(file.content,"base64").toString("utf8"))};
  }
  async function write(record,expected){
    check(expected===null||hex.test(expected),"Expected an explicit previous state blob");
    const res=await call("PUT",route,{message:"Update resource provisioning state",branch,content:Buffer.from(JSON.stringify(record,null,2)+"\n").toString("base64"),...(expected?{sha:expected}:{})});
    if(res.status===409||res.status===422)throw Error("State changed concurrently; reconcile before retrying");
    check(res.ok,"State write failed (HTTP "+res.status+")");
    const result=(await res.json()).content;
    check(result?.type==="file"&&hex.test(result.sha),"State write was not confirmed");
    return {sha:result.sha,record};
  }
  return {verify,read,write};
}
module.exports={store};
