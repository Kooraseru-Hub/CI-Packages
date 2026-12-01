"use strict";
const {execFileSync}=require("node:child_process");
const reserved=new Set(["label","value","message","text","title","subtitle","logo","icon","href","link","url","alt","repository","owner","query","endpoint","split","__proto__","constructor","prototype"]);
const own=(o,k)=>o&&Object.hasOwn(o,k)?o[k]:undefined;
function properties(snapshot,slot){
 const m=/^([a-z][a-z0-9-]*)\.([1-9][0-9]*)$/.exec(slot);
 if(!m)throw Error("Invalid badge style slot");
 const {config,theme}=snapshot,[,group,index]=m;
 const a=own(own(config.groups,group),index),b=own(own(theme.groups,group),index);
 if(!a&&!b)throw Error("Unknown badge style slot "+slot);
 const result={...config.properties,...theme.properties,...a,...b};
 for(const [key,value] of Object.entries(result))if(!/^[A-Za-z][A-Za-z0-9]*$/.test(key)||reserved.has(key)||!["string","boolean","number"].includes(typeof value)||typeof value==="number"&&!Number.isFinite(value))throw Error("Unsupported badge style property "+key);
 return result;
}
async function load(repository,{request=fetch,resolveRevision}={}){
 if(!/^[A-Za-z0-9][A-Za-z0-9-]*\/[\w.-]+$/.test(repository))throw Error("Invalid organization");
 const owner=repository.split("/")[0];
 const revision=resolveRevision?await resolveRevision(owner):execFileSync("git",["ls-remote","https://github.com/"+owner+"/.github.git","refs/heads/main"],{encoding:"utf8",timeout:20000,stdio:["ignore","pipe","pipe"]}).trim().split(/\s+/)[0];
 if(!/^[a-f0-9]{40}$/.test(revision))throw Error("Cannot resolve organization styling revision");
 const base="https://raw.githubusercontent.com/"+owner+"/.github/"+revision+"/config/";
 async function read(file){const r=await request(base+file,{redirect:"error",credentials:"omit",signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error("Organization styling unavailable: "+file+" HTTP "+r.status);return r.json();}
 const config=await read("badges.json");
 if(!/^[a-z][a-z0-9-]*$/.test(config.theme))throw Error("Invalid organization theme");
 return {config,theme:await read("themes/"+config.theme+".json"),revision};
}
function url(snapshot,descriptor){
 const {provider}=snapshot.config;
 if(provider?.name!=="shieldcn")throw Error("Unsupported badge provider: "+provider?.name);
 const base=new URL(provider.baseUrl);
 if(base.protocol!=="https:"||base.username||base.password||base.search||base.hash)throw Error("Invalid badge provider base URL");
 const props=properties(snapshot,descriptor.slot);
 const segment=s=>encodeURIComponent(String(s).replace(/_/g,"__").replace(/-/g,"--"));
 const query=new URLSearchParams(Object.entries(props).map(([k,v])=>[k,String(v)]));
 if(descriptor.icon)query.set("logo",descriptor.icon);
 let endpoint;
 if(descriptor.metric){
  if(!/^[\w.-]+\/[\w.-]+$/.test(descriptor.repository)||!["stars","forks"].includes(descriptor.metric))throw Error("Unsupported live badge metric");
  endpoint="github/"+descriptor.repository.split("/").map(encodeURIComponent).join("/")+"/"+descriptor.metric+".svg";
  query.set("label",descriptor.label);
 }else{
  if(!descriptor.label)throw Error("Missing badge label");
  const color=typeof props.color==="string"?props.color.replace(/^#/,""):"";
  endpoint="badge/"+segment(descriptor.label)+(descriptor.value!==undefined&&descriptor.value!==""?"-"+segment(descriptor.value)+(/^[0-9a-f]{6}$/i.test(color)?"-"+color:""):"")+".svg";
 }
 return provider.baseUrl.replace(/\/$/,"")+"/"+endpoint+"?"+query.toString();
}
function inventory(snapshot,descriptors,repository){
 const staticUrls={},github={};
 for(const [key,descriptor] of Object.entries(descriptors)){
  if(!/^[a-z]+$/.test(key))throw Error("Invalid badge name");
  staticUrls[key]=url(snapshot,descriptor);
  github[key]=descriptor.github?url(snapshot,{...descriptor.github,slot:descriptor.slot,icon:descriptor.icon,repository}):staticUrls[key];
 }
 return {static:staticUrls,github};
}
module.exports={load,properties,url,inventory};
