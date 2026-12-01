"use strict";
const fs = require("node:fs");
const { prepare } = require("./announcement.cjs");
const { upload } = require("./upload.cjs");
const { digest, rawImages, availableUploads } = require("./post.cjs");
const { setTimeout: sleep } = require("node:timers/promises");
const ORIGIN = "https://devforum.roblox.com";
const check = (ok, message) => { if (!ok) throw new Error(message); };
const stampPattern = /\n<!-- ci-draft:([a-f0-9]{64}):([a-f0-9]{64}) -->$/;
function readStamp(raw) {
  const match = raw.trimEnd().match(stampPattern);
  if (!match) return null;
  const rendered = raw.trimEnd().slice(0,match.index);
  check(digest(rendered) === match[2], "[ACTION_REQUIRED] Managed post was manually changed; review before overwriting");
  return {source:match[1],rendered};
}
function stamped(plan,rendered) {
  check(typeof rendered === "string" && rendered.includes("<!-- ci-release:"+plan.key+" -->"), "Rendered reply lost its identity");
  return rendered+"\n<!-- ci-draft:"+digest(plan.raw)+":"+digest(rendered)+" -->";
}
function hasImages(raw) {
  if (!/<img\b|!\[/i.test(raw)) return false;
  // Native HTML and inline Markdown PNG references only. Do not publish external images.
  check(!/!\[[^\]\n]*\]\((?!upload:\/\/)/i.test(raw), "External Markdown image cannot be synchronized");
  rawImages(raw);
  return true;
}
async function verifyArtwork(post,request,{preflight=false}={}) {
  if(!hasImages(post.raw)) return {};
  check(typeof post.cooked==="string","Missing cooked reply");
  const images=await availableUploads(post,request,new Map(),{preflight});
  if(!preflight)check(Object.values(images).every(Boolean),"[VERIFICATION_FAILED] Reply artwork is not anonymously accessible");
  return images;
}

async function saveDraft(plan, { key, client, request = fetch, render = async raw => raw } = {}) {
  check(key && client && !/[\r\n]/.test(key + client), "Missing forum credentials");
  check(plan && Number.isSafeInteger(plan.topicId) && plan.topicId > 0 &&
    Number.isSafeInteger(plan.authorId) && plan.authorId > 0 && /^[a-f0-9]{64}$/.test(plan.key) &&
    typeof plan.raw === "string" && !plan.expectedPost, "Expected an unpublished reply plan");
  const headers = {Accept:"application/json","User-Api-Key":key,"User-Api-Client-Id":client};
  async function api(route, body) {
    const response = await request(ORIGIN + route, {
      method:body ? "POST" : "GET", headers:{...headers,...(body?{"Content-Type":"application/json"}:{})},
      body:body?JSON.stringify(body):undefined, redirect:"error", credentials:"omit", cache:"no-store",
      signal:AbortSignal.timeout(30000)
    });
    check(response.ok, "Native draft request failed (HTTP " + response.status + ")");
    return response.json();
  }
  const session = await api("/session/current.json");
  check(session.current_user?.id === plan.authorId, "Forum credentials do not belong to the topic author");
  const draftKey = "topic_" + plan.topicId;
  const route = "/drafts/" + draftKey + ".json";
  const read = async () => {
    const value = await api(route);
    check(Number.isSafeInteger(Number(value.draft_sequence)) && value.draft_sequence !== null &&
      Number(value.draft_sequence) >= 0 && Object.hasOwn(value,"draft"), "Invalid native draft response");
    return {sequence:Number(value.draft_sequence), data:value.draft == null ? null :
      typeof value.draft === "string" ? JSON.parse(value.draft) : value.draft};
  };
  const marker = "<!-- ci-release:" + plan.key + " -->";
  const current = await read();
  const fingerprint = digest(plan.raw);
  let previousRaw;
  if (current.data !== null) {
    check(current.data.action === "reply" && typeof current.data.reply === "string" &&
      current.data.reply.includes(marker), "An unrelated composer draft already exists; refusing to overwrite");
    const previous = readStamp(current.data.reply);
    if (!previous) return {status:"existing-untracked", draftKey, sequence:current.sequence};
    if(previous.source===fingerprint)return {status:"unchanged",draftKey,sequence:current.sequence};
    previousRaw=previous.rendered;
  }
  const rendered = await render(plan.raw, {key,client,request,upload,previousRaw});
  const reply = stamped(plan,rendered);
  const latest = await read();
  check(JSON.stringify(latest.data) === JSON.stringify(current.data) && latest.sequence === current.sequence, "Composer draft changed during preparation");
  const saved = await api("/drafts.json", {
    draft_key:draftKey, sequence:latest.sequence, force_save:false,
    data:JSON.stringify({reply,action:"reply",archetypeId:"regular",tags:[],composerTime:0,typingTime:0})
  });
  check(Number.isSafeInteger(Number(saved.draft_sequence)), "Draft save did not return a sequence");
  const verified = await read();
  check(verified.sequence === Number(saved.draft_sequence) && verified.data?.action === "reply" &&
    verified.data.reply === reply, "Saved native draft could not be verified");
  return {status:"saved", draftKey, sequence:verified.sequence};
}
// Reconcile existing, uniquely identified release replies only. There is no creation endpoint here.
async function syncPublished(plan,{key,client,request=fetch,render=async raw=>raw,wait=sleep}={}) {
  check(key&&client&&!/[\r\n]/.test(key+client),"[CREDENTIAL_MISSING] Missing DevForum credentials");
  check(Number.isSafeInteger(plan?.expectedPost?.id)&&plan.expectedPost.id>0&&/^[a-f0-9]{64}$/.test(plan.expectedPost.digest),"Expected existing managed reply");
  const marker="<!-- ci-release:"+plan.key+" -->", route="/posts/"+plan.expectedPost.id+".json";
  async function api(route,{auth=false,body}={}){
    const response=await request(ORIGIN+route,{method:body?"PUT":"GET",headers:{Accept:"application/json",...(auth?{"User-Api-Key":key,"User-Api-Client-Id":client}:{}),...(body?{"Content-Type":"application/json"}:{})},body:body?JSON.stringify(body):undefined,redirect:"error",credentials:"omit",cache:"no-store",signal:AbortSignal.timeout(30000)});
    check(response.ok,"DevForum reply request failed (HTTP "+response.status+")");
    return response.json();
  }
  function validate(post,auth=false){
    check(post.id===plan.expectedPost.id&&post.id!==plan.firstPostId&&post.topic_id===plan.topicId&&post.user_id===plan.authorId&&post.post_number>1&&typeof post.raw==="string"&&post.raw.split(marker).length===2&&(!auth||post.can_edit===true),"Reply identity or edit permission mismatch");
    return post;
  }
  const session=await api("/session/current.json",{auth:true});
  check(session.current_user?.id===plan.authorId,"Forum credentials do not belong to the topic author");
  const before=validate(await api(route,{auth:true}),true), publicBefore=validate(await api(route));
  check(digest(publicBefore.raw)===plan.expectedPost.digest&&before.raw.trimEnd()===publicBefore.raw.trimEnd(),"Reply changed during preparation");
  const previous=readStamp(before.raw), fingerprint=digest(plan.raw);
  const result={postId:before.id,draftKey:"topic_"+plan.topicId};
  if(previous?.source===fingerprint||(!previous&&before.raw.trimEnd()===plan.raw.trimEnd())){
    await verifyArtwork(publicBefore,request);
    return {...result,status:"unchanged"};
  }
  check(previous,"[ACTION_REQUIRED] Existing reply lacks a managed content fingerprint; use reviewed delivery to adopt or update it");
  const verified=await verifyArtwork(publicBefore,request,{preflight:true});
  const rendered=await render(plan.raw,{key,client,request,upload,previousRaw:previous.rendered,verified});
  const raw=stamped(plan,rendered);
  hasImages(raw);
  const latest=validate(await api(route,{auth:true}),true);
  check(latest.raw===before.raw,"Reply changed before update");
  await api(route,{auth:true,body:{post:{raw,original_text:latest.raw,edit_reason:"Synchronize managed release post"}}});
  let failure="Reply has not been cooked";
  for(let n=0;n<6;n++){
    if(n)await wait(5000);
    const post=validate(await api(route));
    if(post.raw.trimEnd()!==raw.trimEnd())continue;
    try{await verifyArtwork(post,request);return {...result,status:"updated"};}
    catch(error){failure=error.message;}
  }
  throw Error("[VERIFICATION_FAILED] Updated reply could not be anonymously verified: "+failure);
}
async function create(repository, tag, config, {env=process.env,request=fetch,render} = {}) {
  check(env.GITHUB_ACTIONS === "true" && env.ACT !== "true" &&
    ["workflow_dispatch","push"].includes(env.GITHUB_EVENT_NAME) && env.GITHUB_REPOSITORY === repository &&
    env.CI_DEFAULT_BRANCH && env.GITHUB_REF === "refs/heads/" + env.CI_DEFAULT_BRANCH,
    "Native draft creation requires a trusted default-branch event");
  const plan = await prepare(repository,tag,config,{token:env.GH_TOKEN,request});
  if (plan.expectedPost) {
    if(env.GITHUB_EVENT_NAME!=="push")return {status:"published",draftKey:"topic_"+plan.topicId,postId:plan.expectedPost.id};
    return syncPublished(plan,{key:env.DEVFORUM_UPLOAD_KEY,client:env.DEVFORUM_UPLOAD_CLIENT,request,render});
  }
  return saveDraft(plan,{key:env.DEVFORUM_UPLOAD_KEY,client:env.DEVFORUM_UPLOAD_CLIENT,request,render});
}
module.exports = {saveDraft,create,syncPublished,readStamp,stamped};
