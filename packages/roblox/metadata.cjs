"use strict";
const fs=require("node:fs");
const {isDeepStrictEqual}=require("node:util");
const {setTimeout:sleep}=require("node:timers/promises");
const fields=new Set(["description","icon","previews","facebookSocialLink","twitterSocialLink","youtubeSocialLink","twitchSocialLink","discordSocialLink","githubSocialLink","robloxSocialLink","guildedSocialLink","devForumSocialLink"]);
function desired(config){
  if(config.type!=="Model"||!/^[1-9]\d{0,19}$/.test(config.assetId||"")||!config.name)throw Error("Invalid model identity");
  const {socialLinks={},...metadata}=config.metadata||{};
  if(Object.keys(metadata).some(k=>!fields.has(k)||k.endsWith("SocialLink"))||Object.keys(socialLinks).some(k=>!fields.has(k)||!k.endsWith("SocialLink")))throw Error("Unsupported metadata field");
  if(Object.keys(socialLinks).length>3)throw Error("At most three social links");
  const tryPlaceId=config.tryPlaceId;
  if(tryPlaceId!==undefined && (typeof tryPlaceId!=="string" || !/^[1-9]\d{0,19}$/.test(tryPlaceId)))throw Error("Invalid custom experience place ID");
  return {displayName:config.name,...metadata,...socialLinks,...(tryPlaceId===undefined?{}:{tryAssetSocialLink:{uri:tryPlaceId}})};
}
function equal(key,actual,wanted){
  if(key.endsWith("SocialLink"))return actual?.uri===wanted.uri && (wanted.title===undefined||actual?.title===wanted.title);
  if(key==="previews")return Array.isArray(actual)&&isDeepStrictEqual(actual.map(x=>({asset:x.asset,altText:x.altText||""})),wanted);
  return isDeepStrictEqual(actual,wanted);
}
async function reconcile(config,{key,confirm=false,request=fetch,wait=sleep}={}){
  const wanted=desired(config);
  if(!confirm)return {mode:"rehearse",fields:Object.keys(wanted)};
  if(!key||/[\r\n]/.test(key))throw Error("Missing Open Cloud key");
  const route="/assets/v1/assets/"+config.assetId;
  async function api(path,method="GET",body){
    const res=await request("https://apis.roblox.com"+path,{method,body,headers:{Accept:"application/json","x-api-key":key},redirect:"error",signal:AbortSignal.timeout(60000)});
    if(!res.ok)throw Error("Asset metadata "+method+" HTTP "+res.status);
    return res.json();
  }
  const read=()=>api(route+"?readMask="+encodeURIComponent(["assetId","assetType",...Object.keys(wanted)].join(",")));
  const before=await read();
  if(String(before.assetId)!==config.assetId||before.assetType!=="Model")throw Error("Unexpected asset identity");
  const changed=Object.keys(wanted).filter(k=>!equal(k,before[k],wanted[k]));
  if(!changed.length)return {mode:"unchanged",fields:[]};
  const form=new FormData();
  form.set("request",JSON.stringify({assetId:config.assetId,...Object.fromEntries(changed.map(k=>[k,wanted[k]]))}));
  let response=await api(route+"?updateMask="+encodeURIComponent(changed.join(",")),"PATCH",form);
  if(response.path&&/^operations\/[A-Za-z0-9_-]+$/.test(response.path)){
    const operation=response.path;
    for(let n=0;!response.done&&n<60;n++){await wait(5000);response=await api("/assets/v1/"+operation);if(response.path!==operation)throw Error("Unexpected metadata operation");}
    if(!response.done||response.error)throw Error("Metadata operation failed or unresolved");
  }
  const after=await read();
  if(String(after.assetId)!==config.assetId||after.assetType!=="Model"||changed.some(k=>!equal(k,after[k],wanted[k])))throw Error("Metadata readback mismatch");
  return {mode:"updated",fields:changed};
}
module.exports={reconcile};
if(require.main===module){
  (async()=>{
    const [file,mode]=process.argv.slice(2);
    if(!file||!["publish","rehearse"].includes(mode))throw Error("Expected config file and mode");
    if(mode==="publish"&&(process.env.GITHUB_ACTIONS!=="true"||process.env.ACT==="true"||!["push","workflow_dispatch"].includes(process.env.GITHUB_EVENT_NAME)||!process.env.CI_DEFAULT_BRANCH||process.env.GITHUB_REF!=="refs/heads/"+process.env.CI_DEFAULT_BRANCH))throw Error("Trusted default branch required");
    console.log(JSON.stringify(await reconcile(JSON.parse(fs.readFileSync(file,"utf8")),{key:process.env.ROBLOX_ASSET_API_KEY,confirm:mode==="publish"})));
  })().catch(e=>{console.error(e.message);process.exitCode=1});
}
