"use strict";
const fs = require("node:fs");
const { prepare } = require("./announcement.cjs");
const { upload } = require("./upload.cjs");
const { digest } = require("./post.cjs");
const ORIGIN = "https://devforum.roblox.com";
const check = (ok, message) => { if (!ok) throw new Error(message); };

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
  const stamp = /\n<!-- ci-draft:([a-f0-9]{64}):([a-f0-9]{64}) -->$/;
  if (current.data !== null) {
    check(current.data.action === "reply" && typeof current.data.reply === "string" &&
      current.data.reply.includes(marker), "An unrelated composer draft already exists; refusing to overwrite");
    const previous = current.data.reply.match(stamp);
    if (!previous) return {status:"existing-untracked", draftKey, sequence:current.sequence};
    check(digest(current.data.reply.slice(0,previous.index))===previous[2], "Managed draft was manually changed; review before overwriting");
    if(previous[1]===fingerprint)return {status:"unchanged",draftKey,sequence:current.sequence};
  }
  const rendered = await render(plan.raw, {key,client,request,upload});
  const reply = rendered+"\n<!-- ci-draft:"+fingerprint+":"+digest(rendered)+" -->";
  check(typeof rendered === "string" && rendered.includes(marker), "Rendered reply lost its identity");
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
async function create(repository, tag, config, {env=process.env,request=fetch,render} = {}) {
  check(env.GITHUB_ACTIONS === "true" && env.ACT !== "true" &&
    ["workflow_dispatch","push"].includes(env.GITHUB_EVENT_NAME) && env.GITHUB_REPOSITORY === repository &&
    env.CI_DEFAULT_BRANCH && env.GITHUB_REF === "refs/heads/" + env.CI_DEFAULT_BRANCH,
    "Native draft creation requires a trusted default-branch event");
  const plan = await prepare(repository,tag,config,{token:env.GH_TOKEN,request});
  if (plan.expectedPost) return {status:"published",draftKey:"topic_"+plan.topicId,postId:plan.expectedPost.id};
  return saveDraft(plan,{key:env.DEVFORUM_UPLOAD_KEY,client:env.DEVFORUM_UPLOAD_CLIENT,request,render});
}
module.exports = {saveDraft,create};
