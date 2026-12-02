"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { setTimeout: sleep } = require("node:timers/promises");
const ORIGIN = "https://apis.roblox.com";
const check = (ok, message) => { if (!ok) throw new Error(message); };
const id = value => typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value) && BigInt(value) <= BigInt(Number.MAX_SAFE_INTEGER);
function inspect(bytes, assetId, expectedName) {
  check(id(assetId), "Expected a decimal existing asset ID");
  check(typeof expectedName === "string" && expectedName.trim() && expectedName.length <= 200, "Expected asset display name");
  check(Buffer.isBuffer(bytes) && bytes.length >= 32 && bytes.length <= 20 * 1024 * 1024 &&
    bytes.subarray(0, 16).equals(Buffer.from([60,114,111,98,108,111,120,33,137,255,13,10,26,10,0,0])),
    "Expected binary RBXM within the supported size limit");
  return {assetId,expectedName,sha256:createHash("sha256").update(bytes).digest("hex"),size:bytes.length};
}
// Only surface bounded, single-line structured API diagnostics, never raw responses.
function diagnostic(payload,key) {
  const entry=payload?.error??payload?.errors?.[0]??payload;
  const parts=[entry?.code,entry?.status,entry?.message].filter(v=>typeof v==="string"||typeof v==="number");
  const detail=parts.join(": ").replaceAll(key,"[redacted]")
    .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g," ").replaceAll("::",": :").slice(0,400);
  return detail?"; Roblox response: "+detail:"";
}
async function publish(bytes, {assetId,expectedName,key,confirm=false,request=fetch,wait=sleep,onOperation=()=>{}}={}) {
  const plan=inspect(bytes,assetId,expectedName);
  if (!confirm) return {...plan,rehearsal:true};
  check(typeof key==="string" && key.length>0 && !/[\r\n]/.test(key),"Missing Open Cloud API key");
  const headers={Accept:"application/json","x-api-key":key};
  async function api(route,method="GET",body) {
    const response=await request(ORIGIN+route,{method,headers,body,redirect:"error",credentials:"omit",
      cache:"no-store",signal:AbortSignal.timeout(60000)});
    if(!response.ok){
      const payload=await response.json().catch(()=>null);
      const hint=response.status===403&&method==="PATCH"?
        "; verify asset:write, creator restrictions and RBXM content update eligibility":"";
      throw Error("Roblox "+method+" failed (HTTP "+response.status+")"+diagnostic(payload,key)+hint+
        "; inspect the asset before retrying a write");
    }
    return response.json();
  }
  const route="/assets/v1/assets/"+assetId;
  const before=await api(route);
  check(String(before.assetId)===assetId && before.assetType==="Model" && before.displayName===expectedName &&
    /^[1-9]\d*$/.test(String(before.revisionId)), "Existing asset identity, type, name or revision mismatch");
  const form=new FormData();
  // The content-only Update Asset example sends only the existing asset ID.
  // Do not send assetType or other metadata; the GET above verifies identity.
  form.set("request",JSON.stringify({assetId}));
  form.set("fileContent",new Blob([bytes],{type:"model/x-rbxm"}),"model.rbxm");
  // Never create a new asset or retry a possibly accepted PATCH.
  let operation=await api(route,"PATCH",form);
  const operationPath=operation.path;
  check(typeof operationPath==="string" && /^operations\/[A-Za-z0-9_-]+$/.test(operationPath),
    "Unrecognized operation; inspect Roblox before attempting another upload");
  await onOperation({...plan,operation:operationPath,previousRevision:String(before.revisionId)});
  for(let i=0;!operation.done && i<60;i++){
    await wait(5000);
    operation=await api("/assets/v1/"+operationPath);
    check(operation.path===operationPath,"Unexpected operation identity");
  }
  check(operation.done===true && !operation.error && operation.response,
    "Asset operation failed or unresolved"+diagnostic(operation.error,key)+"; inspect the recorded operation before retrying");
  const result=operation.response;
  check(String(result.assetId)===assetId && result.assetType==="Model" &&
    /^[1-9]\d*$/.test(String(result.revisionId)) && BigInt(result.revisionId)>BigInt(before.revisionId),
    "Roblox did not confirm a new model revision");
  const revision=String(result.revisionId);
  const version=await api(route+"/versions/"+revision);
  check(version.path==="assets/"+assetId+"/versions/"+revision,"Published version identity mismatch");
  return {...plan,operation:operationPath,previousRevision:String(before.revisionId),revision,
    moderation:version.moderationResult?.moderationState||result.moderationResult?.moderationState||"unknown",rehearsal:false};
}
module.exports={inspect,publish};
if(require.main===module){
  (async()=>{
    const [file,assetId,name,receipt,mode,...extra]=process.argv.slice(2);
    check(file&&receipt&&["rehearse","publish"].includes(mode)&&!extra.length,
      "Usage: publish.cjs <rbxm> <asset-id> <expected-name> <receipt.json> <rehearse|publish>");
    if(mode==="publish")check(process.env.GITHUB_ACTIONS==="true" && process.env.ACT!=="true" &&
      ["push","workflow_dispatch"].includes(process.env.GITHUB_EVENT_NAME) &&
      process.env.CI_DEFAULT_BRANCH && process.env.GITHUB_REF==="refs/heads/"+process.env.CI_DEFAULT_BRANCH,
      "Live model updates require a trusted default-branch job");
    const save=value=>{
      fs.mkdirSync(path.dirname(receipt),{recursive:true});
      fs.writeFileSync(receipt,JSON.stringify({...value,commit:process.env.GITHUB_SHA||null},null,2)+"\n");
    };
    const result=await publish(fs.readFileSync(file),{assetId,expectedName:name,key:process.env.ROBLOX_ASSET_API_KEY,
      confirm:mode==="publish",onOperation:save});
    save(result);
    console.log(JSON.stringify(result));
  })().catch(error=>{console.error("Roblox asset: "+error.message);process.exitCode=1});
}
