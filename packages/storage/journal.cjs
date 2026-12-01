"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),os=require("node:os");
const {createHash}=require("node:crypto");
const storage=require("./storage.cjs");
const PREFIX="state/live/revisions",MAX=32*1024*1024,MAX_FILES=10000;
const hex=/^[a-f0-9]{64}$/,gitHex=/^[a-f0-9]{40}$/;
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const seq=n=>String(n).padStart(12,"0");
function fail(message){throw Error(message);}
function check(ok,message){if(!ok)fail(message);}
function safe(name){
 storage.key(name);
 check(name.split("/").every(p=>!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)&&!/[. ]$/.test(p)),"Unsafe state filename");
 return name;
}
function files(value){
 check(value&&typeof value==="object"&&!Array.isArray(value),"Invalid state files");
 const entries=Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0);
 check(entries.length<=MAX_FILES,"Too many state files");
 const folded=new Set();let bytes=0;
 for(const [name,encoded] of entries){
  safe(name);
  const lower=name.toLowerCase();
  check(!folded.has(lower),"Duplicate state filename");folded.add(lower);
  check(typeof encoded==="string"&&encoded.length<=MAX&&/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded),"Invalid state bytes");
  const b=Buffer.from(encoded,"base64");
  check(b.toString("base64")===encoded,"Noncanonical state bytes");
  bytes+=b.length;check(bytes<=MAX,"State exceeds size limit");
 }
 for(const name of folded){
  const parts=name.split("/");
  for(let i=1;i<parts.length;i++)check(!folded.has(parts.slice(0,i).join("/")),"State path is both a file and directory");
 }
 return Object.fromEntries(entries);
}
function record(value){
 check(value&&Object.keys(value).sort().join(",")==="files,migration,parent,pending,sequence,version"&&value.version===1&&Number.isSafeInteger(value.sequence)&&value.sequence>=1&&value.sequence<=999999999999,"Invalid state revision");
 check(value.sequence===1?value.parent===null:hex.test(value.parent),"Invalid state parent");
 check(value.migration===null||gitHex.test(value.migration),"Invalid migration origin");
 const result={...value,files:files(value.files)};
 if(value.pending!==null){
  const p=value.pending;
  check(p&&Object.keys(p).sort().join(",")==="after,before,files"&&gitHex.test(p.before)&&gitHex.test(p.after)&&p.before!==p.after,"Invalid pending publication");
  result.pending={before:p.before,after:p.after,files:files(p.files)};
 }
 return result;
}
function canonical(value){
 const r=record(value);
 const bytes=Buffer.from(JSON.stringify({version:r.version,sequence:r.sequence,parent:r.parent,migration:r.migration,files:r.files,pending:r.pending})+"\n");
 check(bytes.length<=MAX,"State revision exceeds size limit");return bytes;
}
async function collect(directory){
 const out={};
 async function visit(dir,prefix=""){
  const stat=await fs.lstat(dir);check(stat.isDirectory()&&!stat.isSymbolicLink(),"Unsafe state directory");
  for(const entry of await fs.readdir(dir,{withFileTypes:true})){
   const name=safe(prefix+entry.name),file=path.join(dir,entry.name);
   if(entry.isDirectory())await visit(file,name+"/");
   else {check(entry.isFile()&&!entry.isSymbolicLink(),"Unsafe state entry");const stat=await fs.lstat(file);check(stat.isFile()&&stat.size<=MAX,"Invalid state file");out[name]=(await fs.readFile(file)).toString("base64");}
  }
 }
 await visit(directory);return files(out);
}
async function restore(value,directory){
 const all=files(value);
 await fs.mkdir(directory,{recursive:false});
 try{for(const [name,encoded] of Object.entries(all)){
  const target=path.join(directory,...name.split("/"));
  await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,Buffer.from(encoded,"base64"),{flag:"wx",mode:0o600});
 }}catch(e){await fs.rm(directory,{recursive:true,force:true});throw e;}
}
async function temporary(fn){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"ci-state-"));
 try{return await fn(path.join(dir,"state.json"));}finally{await fs.rm(dir,{recursive:true,force:true});}
}
function journal(store){
 async function inventory(){
  const items=await store.list(PREFIX);
  const revisions=new Map();
  for(const item of items){
   const m=/^state\/live\/revisions\/(\d{12})\/([a-f0-9]{64})\/state\.json$/.exec(item.key);
   check(m&&Number.isSafeInteger(item.bytes)&&item.bytes>0&&item.bytes<=MAX,"Invalid state inventory");
   const n=Number(m[1]);
   check(n>=1&&!revisions.has(n),"Conflicting state revisions; stop all writers and reconcile");
   revisions.set(n,{sequence:n,digest:m[2],key:item.key});
  }
  const all=[...revisions.values()].sort((a,b)=>a.sequence-b.sequence);
  all.forEach((r,i)=>check(r.sequence===i+1,"Missing state revision; reconcile before writing"));
  return all;
 }
 async function read(item){
  return temporary(async file=>{
   await store.get(item.key,file,item.digest);
   const bytes=await fs.readFile(file);check(bytes.length<=MAX&&hash(bytes)===item.digest,"State digest mismatch");
   const value=record(JSON.parse(bytes.toString("utf8")));
   check(value.sequence===item.sequence&&bytes.equals(canonical(value)),"State revision is not canonical");
   return {...item,value};
  });
 }
 async function latest(){
  const all=await inventory();
  if(!all.length)return null;
  const head=await read(all.at(-1));
  check(head.value.parent===(all.at(-2)?.digest??null),"State predecessor does not match inventory");
  return head;
 }
 // Only called with a freshly read head by the public operations below.
 // Writers are externally serialized; this is not a distributed CAS.
 async function append(current,proposed){
  const expected=current?.digest??null;
  const value=record({version:1,sequence:(current?.sequence??0)+1,parent:expected,migration:proposed.migration,files:proposed.files,pending:proposed.pending??null});
  const bytes=canonical(value),digest=hash(bytes);
  if(current&&JSON.stringify(current.value.files)===JSON.stringify(value.files)&&JSON.stringify(current.value.pending)===JSON.stringify(value.pending)&&current.value.migration===value.migration)return current;
  await temporary(async file=>{
   await fs.writeFile(file,bytes,{flag:"wx",mode:0o600});
   const receipt=await store.put(PREFIX+"/"+seq(value.sequence),file);
   check(receipt.sha256===digest&&receipt.key===PREFIX+"/"+seq(value.sequence)+"/"+digest+"/state.json","Invalid state write receipt");
  });
  // store.put already verified the actual object bytes by downloading them.
  // Re-list to detect forks, missing revisions and a superseding writer.
  const verified=(await inventory()).at(-1);
  check(verified?.digest===digest&&verified.sequence===value.sequence,"State write could not be verified; do not retry side effects");
  return {...verified,value};
 }
 async function initialize(initial,migration){
  const previous=await latest();
  if(previous){check(previous.value.migration===migration&&JSON.stringify(previous.value.files)===JSON.stringify(files(initial))&&previous.value.pending===null,"State already initialized with different data");return previous;}
  return append(previous,{files:initial,migration,pending:null});
 }
 async function update(expected,next){
  const head=await latest();check(head&&head.digest===expected&&!head.value.pending,"State changed or publication needs recovery");
  return append(head,{...head.value,files:next});
 }
 async function prepare(expected,before,after,next){
  const head=await latest();check(head&&head.digest===expected&&!head.value.pending,"State changed or publication needs recovery");
  return append(head,{...head.value,pending:{before,after,files:next}});
 }
 async function recover(main){
  check(gitHex.test(main),"Invalid public revision");
  const head=await latest();check(head,"State not initialized");
  const p=head.value.pending;if(!p)return head;
  check(main===p.before||main===p.after,"Public branch changed unexpectedly; resolve pending publication");
  return append(head,{...head.value,files:main===p.after?p.files:head.value.files,pending:null});
 }
 function file(name){
  safe(name);check(name.endsWith(".json"),"Expected JSON state file");
  return {
   async verify(){const head=await latest();check(head&&!head.value.pending,"State not initialized or publication needs recovery");},
   async read(){const head=await latest();check(head&&!head.value.pending,"State not initialized or publication needs recovery");const b=head.value.files[name];return b===undefined?null:{sha:hash(Buffer.from(b,"base64")),record:JSON.parse(Buffer.from(b,"base64").toString("utf8"))};},
   async write(value,expected){
    check(expected===null||hex.test(expected),"Expected previous record digest");
    const head=await latest();check(head&&!head.value.pending,"State not initialized or publication needs recovery");
    const existing=head.value.files[name];check((existing===undefined?null:hash(Buffer.from(existing,"base64")))===expected,"State record changed concurrently");
    const bytes=Buffer.from(JSON.stringify(value,null,2)+"\n");
    await append(head,{...head.value,files:{...head.value.files,[name]:bytes.toString("base64")}});
    return {sha:hash(bytes),record:value};
   }
  };
 }
 return {inventory,latest,initialize,update,prepare,recover,file};
}
function trusted(env,repository){
 check(env.GITHUB_ACTIONS==="true"&&env.ACT!=="true"&&["push","workflow_dispatch"].includes(env.GITHUB_EVENT_NAME)&&env.GITHUB_REPOSITORY===repository&&env.STORAGE_DEFAULT_BRANCH&&env.GITHUB_REF==="refs/heads/"+env.STORAGE_DEFAULT_BRANCH,"Trusted default-branch event required");
 // The caller must serialize all writers at workflow scope; this is not a distributed CAS.
 check(env.STATE_SINGLE_WRITER==="true","State writes require an externally serialized workflow");
}
async function withJournal(repository,fn,env=process.env){
 trusted(env,repository);
 const snapshot=env.STORAGE_POLICY_FILE?JSON.parse(await fs.readFile(env.STORAGE_POLICY_FILE,"utf8")):await storage.load(repository);
 check(gitHex.test(snapshot.revision),"Invalid storage policy revision");
 return storage.withDrive(snapshot,repository,store=>fn(journal(store)),env);
}
async function main(args=process.argv.slice(2),env=process.env){
 const [operation,a,b,c,d]=args;
 const result=await withJournal(env.GITHUB_REPOSITORY,async j=>{
  let head;
  if(operation==="initialize"){head=await j.initialize(await collect(a),b);}
  else if(operation==="load"){head=await j.latest();check(head&&!head.value.pending,"State not initialized or publication needs recovery");await fs.mkdir(path.dirname(path.resolve(a)),{recursive:true});await restore(head.value.files,a);await fs.writeFile(a+".head",head.digest+"\n",{flag:"wx"});}
  else if(operation==="commit"){head=await j.update(b,await collect(a));}
  else if(operation==="prepare"){head=await j.prepare(b,c,d,await collect(a));}
  else if(operation==="recover"){head=await j.recover(a);}
  else fail("Usage: journal.cjs initialize <dir> <migration-sha> | load <dir> | commit <dir> <expected> | prepare <dir> <expected> <before> <after> | recover <main-head>");
  return {digest:head.digest,sequence:head.sequence,migration:head.value.migration,pending:!!head.value.pending};
 },env);
 console.log(JSON.stringify(result));
}
module.exports={journal,collect,restore,canonical,files,hash,withJournal,trusted};
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
