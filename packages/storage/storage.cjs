"use strict";
const fs=require("node:fs/promises"), fss=require("node:fs"), path=require("node:path"), os=require("node:os");
const {createHash}=require("node:crypto"),{execFile,execFileSync}=require("node:child_process"),{promisify}=require("node:util");
const exec=promisify(execFile), shaPattern=/^[a-f0-9]{64}$/;
const segment=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const safeSegment=s=>typeof s==="string"&&segment.test(s)&&s!=="."&&s!=="..";
function key(value){if(typeof value!=="string"||value.length>768||!value.split("/").every(safeSegment))throw Error("Invalid storage key");return value;}
function repository(value){if(typeof value!=="string"||value.split("/").length!==2||!value.split("/").every(safeSegment))throw Error("Invalid repository");return value;}
function policy(config){
 const p=config?.properties,l=config?.policy;
 if(config?.provider!=="rclone"||p?.backend!=="drive"||p.scope!=="drive.file"||!safeSegment(p.root)||!Number.isSafeInteger(l?.maxObjectBytes)||l.maxObjectBytes<1||l.maxObjectBytes>1099511627776||!Number.isSafeInteger(l.retentionDays)||l.retentionDays<1||l.retentionDays>3650||l.automaticDeletion!==false)throw Error("Unsupported storage configuration");
 return config;
}
async function load(repo,{request=fetch,resolveRevision}={}){
 const owner=repository(repo).split("/")[0];
 const revision=resolveRevision?await resolveRevision(owner):execFileSync("git",["ls-remote","https://github.com/"+owner+"/.github.git","refs/heads/main"],{encoding:"utf8",timeout:20000,stdio:["ignore","pipe","pipe"]}).trim().split(/\s+/)[0];
 if(!/^[a-f0-9]{40}$/.test(revision))throw Error("Cannot resolve organization storage policy");
 const response=await request("https://raw.githubusercontent.com/"+owner+"/.github/"+revision+"/config/storage.json",{redirect:"error",credentials:"omit",signal:AbortSignal.timeout(20000)});
 if(!response.ok)throw Error("Storage policy unavailable: HTTP "+response.status);
 return {config:policy(await response.json()),revision};
}
async function digest(file){
 const h=createHash("sha256");let bytes=0;
 for await(const chunk of fss.createReadStream(file)){h.update(chunk);bytes+=chunk.length;}
 return {sha256:h.digest("hex"),bytes};
}
function cleanEnv(env=process.env){
 const out={};for(const k of ["PATH","Path","SystemRoot","SYSTEMROOT","WINDIR","HOME","USERPROFILE","TMP","TEMP","TMPDIR","LANG","LC_ALL","SSL_CERT_FILE","SSL_CERT_DIR"])if(env[k])out[k]=env[k];
 return out;
}
function configText(env){
 const id=env.RCLONE_CLIENT_ID,secret=env.RCLONE_CLIENT_SECRET;
 let token;try{token=JSON.parse(env.RCLONE_OAUTH);}catch{throw Error("Missing or invalid RCLONE_OAUTH");}
 if(!id||!secret||/[\r\n\0]/.test(id+secret)||typeof token?.refresh_token!=="string"||!token.refresh_token)throw Error("Missing or invalid rclone OAuth credentials");
 return "[storage]\ntype = drive\nscope = drive.file\nclient_id = "+id+"\nclient_secret = "+secret+"\ntoken = "+JSON.stringify(token)+"\n";
}
function rcloneTransport({configFile,root,environment=cleanEnv(),executable="rclone"}){
 const target=k=>root+(k?"/"+key(k):"");
 async function run(args,{allowMissing=false}={}){
  const started=Date.now();
  try{return (await exec(executable,["--config",configFile,"--log-level","ERROR","--retries","3","--low-level-retries","5","--contimeout","30s","--timeout","2m",...args],{env:environment,timeout:1800000,maxBuffer:16*1024*1024})).stdout;}
  catch(e){if(allowMissing&&[3,4].includes(e.code))return null;throw Error("rclone "+args[0]+" failed ("+(typeof e.code==="number"?e.code:"execution error")+"); check authentication, quotas, network, and object integrity");}
  finally{if(process.env.CI_STORAGE_TIMINGS==="true")console.error("Storage "+args[0]+": "+(Date.now()-started)+"ms");}
 }
 return {
  put:(file,k)=>run(["copyto",file,target(k),"--immutable","--checksum"]),
  get:(k,file,maxBytes)=>run(["copyto",target(k),file,"--checksum","--max-transfer",String(maxBytes),"--cutoff-mode","hard"]),
  stat:async k=>{const output=await run(["lsjson",target(k),"--stat"],{allowMissing:true});return output===null?null:JSON.parse(output);},
  list:async prefix=>{const output=await run(["lsjson",target(prefix),"--recursive","--files-only"],{allowMissing:!!prefix});return output===null?[]:JSON.parse(output);}
 };
}
function storage(transport,{maxObjectBytes,retentionDays}){
 async function verify(k,expected,temporary){
  if(!shaPattern.test(expected))throw Error("Invalid expected SHA-256");
  const info=await transport.stat(key(k));
  if(!info||info.IsDir||!Number.isSafeInteger(info.Size)||info.Size<0||info.Size>maxObjectBytes)throw Error("Missing or oversized stored object");
  await transport.get(k,temporary,maxObjectBytes+1);
  const actual=await digest(temporary);
  if(actual.sha256!==expected||actual.bytes>maxObjectBytes)throw Error("Stored object failed integrity verification");
  return actual;
 }
 return {
  async put(prefix,file){
   key(prefix);
   const stat=await fs.lstat(file);
   if(!stat.isFile()||stat.size>maxObjectBytes)throw Error("Invalid or oversized storage object");
   const name=path.basename(file);
   if(!safeSegment(name))throw Error("Invalid storage filename");
   const info=await digest(file);
   if(info.bytes>maxObjectBytes)throw Error("Storage object exceeds maximum size");
   const object=key(prefix+"/"+info.sha256+"/"+name);
   const existing=await transport.stat(object);
   if(existing&&(existing.IsDir||existing.Size!==info.bytes))throw Error("Existing object size mismatch");
   const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"ci-storage-check-"));
   try{if(!existing)await transport.put(file,object);
    const actual=await verify(object,info.sha256,path.join(tmp,"object"));if(actual.bytes!==info.bytes)throw Error("Storage object size mismatch");}
   finally{await fs.rm(tmp,{recursive:true,force:true});}
   return {key:object,...info};
  },
  async get(object,destination,expected){
   key(object);
   if(!shaPattern.test(expected)||object.split("/").at(-2)!==expected)throw Error("Receipt digest does not match object key");
   const parent=path.dirname(path.resolve(destination));await fs.mkdir(parent,{recursive:true});
   const tmp=await fs.mkdtemp(path.join(parent,".ci-storage-"));
   try{const file=path.join(tmp,"object"),info=await verify(object,expected,file);
    await fs.copyFile(file,destination,fss.constants.COPYFILE_EXCL);
    return {key:object,...info};
   }finally{await fs.rm(tmp,{recursive:true,force:true});}
  },
  async list(prefix){
   if(prefix)key(prefix);
   const cutoff=Date.now()-retentionDays*86400000;
   const items=await transport.list(prefix);
   if(!Array.isArray(items))throw Error("Invalid storage listing");
   return items.map(x=>({key:key((prefix?prefix+"/":"")+x.Path),bytes:x.Size,modified:x.ModTime,retentionReview:Number.isFinite(Date.parse(x.ModTime))&&Date.parse(x.ModTime)<cutoff}));
  }
 };
}
async function withDrive(snapshot,repo,operation,env=process.env){
 const config=policy(snapshot.config),name=repository(repo).split("/")[1];
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"ci-rclone-"));
 try{
  const configFile=path.join(tmp,"rclone.conf");
  await fs.writeFile(configFile,configText(env),{mode:0o600,flag:"wx"});
  const remote=rcloneTransport({configFile,root:"storage:"+config.properties.root+"/"+name,environment:cleanEnv(env)});
  return await operation(storage(remote,config.policy));
 }finally{await fs.rm(tmp,{recursive:true,force:true});}
}
async function main(args=process.argv.slice(2),env=process.env){
 const [operation,k,file,expected]=args,repo=env.GITHUB_REPOSITORY;
 if(!["put","get","list","smoke"].includes(operation))throw Error("Usage: storage.cjs put <prefix> <file> | get <key> <file> <sha256> | list [prefix] | smoke <prefix>");
 if(env.GITHUB_ACTIONS==="true"&&(!["push","workflow_dispatch"].includes(env.GITHUB_EVENT_NAME)||env.GITHUB_REF!=="refs/heads/"+env.STORAGE_DEFAULT_BRANCH))throw Error("Storage credentials require a trusted default-branch event");
 const snapshot=env.STORAGE_POLICY_FILE?JSON.parse(await fs.readFile(env.STORAGE_POLICY_FILE,"utf8")):await load(repo);
 if(!/^[a-f0-9]{40}$/.test(snapshot.revision))throw Error("Invalid policy revision");
 const result=await withDrive(snapshot,repo,async store=>{
  if(operation==="put")return store.put(k,file);
  if(operation==="get")return store.get(k,file,expected);
  if(operation==="list")return store.list(k||"");
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"ci-storage-smoke-"));
  try{const source=path.join(tmp,"probe.txt");await fs.writeFile(source,"CI persistent storage probe\n");return await store.put(k,source);}
  finally{await fs.rm(tmp,{recursive:true,force:true});}
 },env);
 console.log(JSON.stringify({policyRevision:snapshot.revision,result}));
 if(env.GITHUB_OUTPUT)await fs.appendFile(env.GITHUB_OUTPUT,"result="+JSON.stringify(result)+"\n");
}
module.exports={key,repository,policy,load,digest,cleanEnv,configText,rcloneTransport,storage,withDrive,main};
if(require.main===module){
 if(process.argv[2]==="resolve"){
  load(process.env.GITHUB_REPOSITORY).then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e.message);process.exitCode=1;});
 }else main().catch(e=>{console.error(e.message);process.exitCode=1;});
}
