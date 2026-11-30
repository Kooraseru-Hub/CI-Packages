"use strict";
const fs=require("node:fs"),path=require("node:path");
const {setTimeout:sleep}=require("node:timers/promises");
const {inspect}=require("./publish.cjs");
const {store}=require("../state/store.cjs");
const check=(ok,message)=>{if(!ok)throw Error(message);};
const id=value=>typeof value==="string"&&/^[1-9]\d{0,19}$/.test(value)&&BigInt(value)<=BigInt(Number.MAX_SAFE_INTEGER);
const operationPath=value=>typeof value==="string"&&/^operations\/[A-Za-z0-9_-]+$/.test(value);
function plan(bytes,config,creator){
  check(config.type==="Model","Only Model creation is supported");
  check(typeof config.name==="string"&&config.name.trim()&&config.name.length<=50,"Invalid asset name");
  const description=config.metadata?.description??"";
  check(typeof description==="string"&&description.length<=1000,"Invalid asset description");
  check(creator&&["user","group"].includes(creator.type)&&id(creator.id),"Expected explicit Roblox creator ownership");
  const {sha256,size}=inspect(bytes,"1",config.name);
  return {type:"Model",name:config.name,description,creator,sha256,size};
}
async function provision(bytes,config,{creator,key,confirm=false,ledger,request=fetch,wait=sleep}={}){
  const wanted=plan(bytes,config,creator);
  if(!confirm)return {mode:"rehearse",...wanted};
  check(key&&!/[\r\n]/.test(key)&&ledger&&["verify","read","write"].every(k=>typeof ledger[k]==="function"),"Missing Open Cloud key or durable state");
  await ledger.verify();
  let entry=await ledger.read();
  async function api(route,method="GET",body){
    const res=await request("https://apis.roblox.com"+route,{method,body,headers:{Accept:"application/json","x-api-key":key},redirect:"error",credentials:"omit",cache:"no-store",signal:AbortSignal.timeout(60000)});
    check(res.ok,"Roblox "+method+" HTTP "+res.status+"; inspect durable state before retrying");
    return res.json();
  }
  if(entry?.record?.assetId){
    check(entry.record.schemaVersion===1&&id(entry.record.assetId),"Invalid adopted asset ID");
    const asset=await api("/assets/v1/assets/"+entry.record.assetId);
    check(String(asset.assetId)===entry.record.assetId&&asset.assetType==="Model","Existing asset identity mismatch");
    return {mode:"existing",assetId:entry.record.assetId};
  }
  let operation;
  if(entry){
    const record=entry.record;
    check(record.schemaVersion===1&&record.phase==="pending"&&record.plan&&record.plan.sha256===wanted.sha256&&record.plan.name===wanted.name&&record.plan.creator?.type===creator.type&&record.plan.creator?.id===creator.id&&record.plan.description===wanted.description,"Pending creation differs from requested model; reconcile explicitly");
    check(operationPath(record.operation),"Previous create request may have succeeded without a recorded operation; inspect Roblox and adopt explicitly; never resubmit automatically");
    operation=await api("/assets/v1/"+record.operation);
    check(operation.path===record.operation,"Unexpected operation identity");
  }else{
    // Reserve before the only create call. An unknown result remains pending.
    entry=await ledger.write({schemaVersion:1,phase:"pending",plan:wanted},null);
    const form=new FormData();
    form.set("request",JSON.stringify({assetType:"Model",displayName:wanted.name,description:wanted.description,creationContext:{creator:{[creator.type==="user"?"userId":"groupId"]:Number(creator.id)},expectedPrice:0}}));
    form.set("fileContent",new Blob([bytes],{type:"model/x-rbxm"}),"model.rbxm");
    operation=await api("/assets/v1/assets","POST",form);
    check(operationPath(operation.path),"Create operation identity missing; reconcile manually");
    entry=await ledger.write({...entry.record,operation:operation.path},entry.sha);
  }
  const op=entry.record.operation;
  for(let n=0;!operation.done&&n<60;n++){
    await wait(5000);
    operation=await api("/assets/v1/"+op);
    check(operation.path===op,"Unexpected operation identity");
  }
  check(operation.done===true&&!operation.error&&operation.response,"Creation operation failed or unresolved; preserve pending state");
  const asset=operation.response,assetId=String(asset.assetId);
  check(id(assetId)&&asset.assetType==="Model"&&asset.displayName===wanted.name,"Unexpected created model identity");
  // Persist identity before any further verification or public distribution.
  const record={schemaVersion:1,assetId,operation:op,sha256:wanted.sha256,creator,moderation:asset.moderationResult?.moderationState||"unknown"};
  await ledger.write(record,entry.sha);
  const verified=await api("/assets/v1/assets/"+assetId);
  check(String(verified.assetId)===assetId&&verified.assetType==="Model","Created model readback mismatch; identity has already been persisted");
  return {mode:"created",assetId,moderation:record.moderation};
}
module.exports={plan,provision};
if(require.main===module){
  (async()=>{
    const [file,configPath,logicalName,mode,...extra]=process.argv.slice(2);
    check(file&&configPath&&/^[a-z][a-z0-9_-]*$/.test(logicalName||"")&&["rehearse","create"].includes(mode)&&!extra.length,"Usage: create.cjs <model.rbxm> <config.json> <logical-name> <rehearse|create>");
    const confirm=mode==="create";
    const env=process.env;
    if(confirm)check(env.GITHUB_ACTIONS==="true"&&env.ACT!=="true"&&["push","workflow_dispatch"].includes(env.GITHUB_EVENT_NAME)&&env.CI_DEFAULT_BRANCH&&env.GITHUB_REF==="refs/heads/"+env.CI_DEFAULT_BRANCH&&env.CI_DEFAULT_BRANCH!=="main","Trusted source branch and separate generated state branch required");
    const config=JSON.parse(fs.readFileSync(configPath,"utf8"));
    check(config.enabled===true&&config.mode==="publish","Model provisioning is not enabled");
    const creator={type:env.ROBLOX_CREATOR_TYPE,id:env.ROBLOX_CREATOR_ID};
    const ledger=confirm?store({repository:env.GITHUB_REPOSITORY,branch:"main",name:"roblox/assets/"+logicalName+".json",token:env.GH_TOKEN}):undefined;
    console.log(JSON.stringify(await provision(fs.readFileSync(file),config,{creator,key:env.ROBLOX_ASSET_API_KEY,confirm,ledger})));
  })().catch(error=>{console.error(error.message);process.exitCode=1;});
}
