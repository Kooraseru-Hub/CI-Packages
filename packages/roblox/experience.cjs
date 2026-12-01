"use strict";
const fs=require("node:fs");
const {setTimeout:sleep}=require("node:timers/promises");
const {patchPlace}=require("./api-contract.cjs");
const httpClass=status=>status===401?"AUTHENTICATION_FAILED":status===403?"ACCESS_DENIED":status===429||status>=500?"SERVICE_ERROR":"REQUEST_REJECTED";
const id=v=>typeof v==="string"&&/^[1-9]\d{0,19}$/.test(v);
function plan(config) {
  const {universeId,placeId,visibility="public",name,description}=config;
  if(!id(universeId)||!id(placeId)||visibility!=="public")throw Error("Expected an adopted universe and place with explicit public visibility");
  if(name!==undefined&&(typeof name!=="string"||!name.trim()||name.length>50))throw Error("Invalid experience name");
  if(description!==undefined&&(typeof description!=="string"||description.length>1000))throw Error("Invalid experience description");
  return {universeId,placeId,visibility,...(name===undefined?{}:{displayName:name}),...(description===undefined?{}:{description})};
}
async function reconcile(config,{key,confirm=false,request=fetch,wait=sleep,phase="all"}={}) {
  if(!["all","metadata","visibility","inspect"].includes(phase))throw Error("Invalid experience phase");
  const wanted=plan(config);
  if(!confirm)return {mode:"rehearse",...wanted};
  if(!key||/[\r\n]/.test(key))throw Error("[CREDENTIAL_MISSING] Missing Open Cloud key");
  const universe="universes/"+wanted.universeId, place=universe+"/places/"+wanted.placeId;
  const endpoint="/cloud/v2/"+universe;
  async function call(route,method="GET",body){
    return request("https://apis.roblox.com"+route,{method,body:body===undefined?undefined:JSON.stringify(body),headers:{Accept:"application/json","x-api-key":key,...(body===undefined?{}:{"Content-Type":"application/json"})},redirect:"error",credentials:"omit",cache:"no-store",signal:AbortSignal.timeout(60000)});
  }
  async function read(route){
    const res=await call(route);
    if(!res.ok)throw Error("["+httpClass(res.status)+"] Experience read failed (HTTP "+res.status+")");
    return res.json();
  }
  async function readUniverse(){
    const result=await read(endpoint);
    if(result.path!==universe||result.rootPlace!==place)throw Error("Adopted place is not the expected root place");
    return result;
  }
  const before=await readUniverse();
  const placeEndpoint="/cloud/v2/"+place;
  async function readRoot(){
    const root=await read(placeEndpoint);
    if(root.path!==place||root.root!==true)throw Error("Unexpected root place identity");
    return root;
  }
  const root=await readRoot();
  if(phase==="inspect")return {mode:"inspected",visibility:before.visibility};
  const fields=phase==="visibility"?[]:["displayName","description"].filter(k=>Object.hasOwn(wanted,k)&&root[k]!==wanted[k]);
  if(fields.length){
    const body=Object.fromEntries(fields.map(k=>[k,wanted[k]]));
    const res=await call(patchPlace(placeEndpoint,body),"PATCH",body);
    if(!res.ok)throw Error("["+httpClass(res.status)+"] Experience metadata failed (HTTP "+res.status+")");
    let mismatch=fields;
    for(let n=0;n<5;n++){
      if(n)await wait(2000);
      const updated=await readRoot();
      mismatch=fields.filter(k=>updated[k]!==wanted[k]);
      if(!mismatch.length)break;
    }
    if(mismatch.length)throw Error("[VERIFICATION_FAILED] Experience metadata readback mismatch: "+mismatch.join(", "));
  }
  if(phase==="metadata")return {mode:fields.length?"updated":"unchanged",fields};
  if(before.visibility==="PUBLIC")return {mode:fields.length?"updated":"unchanged",visibility:"PUBLIC",fields};
  if(before.visibility!=="PRIVATE")throw Error("Unexpected experience visibility; explicit reconciliation required");
  // Activation can return an error even when applied. Never repeat the mutation;
  // verify the observed visibility with bounded reads before declaring success.
  let status="transport error";
  try{const res=await call("/legacy-develop/v1/"+universe+"/activate","POST");status="HTTP "+res.status;}catch{}
  for(let n=0;n<6;n++){
    if(n)await wait(3000);
    const after=await readUniverse();
    if(after.visibility==="PUBLIC")return {mode:"activated",visibility:"PUBLIC",fields};
  }
  throw Error("[VERIFICATION_FAILED] Experience is not public after activation ("+status+"); check maturity questionnaire, eligibility and API permissions before retrying");
}
module.exports={plan,reconcile};
if(require.main===module){
  (async()=>{
    const [file,mode,phase="all"]=process.argv.slice(2);
    if(!file||!["rehearse","publish"].includes(mode))throw Error("Expected experience configuration and mode");
    if(mode==="publish"&&(process.env.GITHUB_ACTIONS!=="true"||process.env.ACT==="true"||!["push","workflow_dispatch"].includes(process.env.GITHUB_EVENT_NAME)||!process.env.CI_DEFAULT_BRANCH||process.env.GITHUB_REF!=="refs/heads/"+process.env.CI_DEFAULT_BRANCH))throw Error("Trusted default branch required");
    console.log(JSON.stringify(await reconcile(JSON.parse(fs.readFileSync(file,"utf8")),{key:process.env.ROBLOX_ASSET_API_KEY,confirm:mode==="publish",phase})));
  })().catch(error=>{console.error(error.message);process.exitCode=1;});
}
