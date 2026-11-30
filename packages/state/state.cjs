"use strict";
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

const prefix = "state";
const legacyPrefix = ".ci-state";
const validPart = part => /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(part) && ![".", "..", ".git"].includes(part.toLowerCase());
function safePath(name) {
  if (typeof name !== "string" || !name.split("/").every(validPart)) throw Error("Invalid state path");
  return name;
}
function git(cwd, args, binary = false) {
  return execFileSync("git", args, {cwd, encoding: binary ? null : "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 120000, stdio:["ignore","pipe","pipe"]});
}
function snapshot({cwd = process.cwd(), ref, output}) {
  if (!/^[a-f0-9]{40}$/.test(ref)) throw Error("State snapshot requires an immutable commit");
  if (fs.existsSync(output)) throw Error("State snapshot output already exists");
  const current = git(cwd, ["ls-tree","-r","-z",ref,"--",prefix]);
  const legacy = git(cwd, ["ls-tree","-r","-z",ref,"--",legacyPrefix]);
  if (current && legacy) throw Error("Conflicting state roots; reconcile explicitly");
  const entries = (current || legacy).split("\0").filter(Boolean).map(line => {
    const match = /^(100644|100755) blob ([a-f0-9]{40})\t(?:state|\.ci-state)\/(.+)$/.exec(line);
    if (!match) throw Error("Unsafe state entry");
    return {sha: match[2], name: safePath(match[3])};
  });
  fs.mkdirSync(output,{recursive:true});
  for (const {sha,name} of entries) {
    const target = path.join(output,...name.split("/"));
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,git(cwd,["cat-file","blob",sha],true),{flag:"wx"});
  }
  return entries.length;
}
function load({cwd = process.cwd(), repository, branch = "main", output}) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(branch)) throw Error("Invalid repository state source");
  git(cwd,["fetch","--quiet","--no-tags","https://github.com/"+repository+".git","refs/heads/"+branch]);
  const ref = git(cwd,["rev-parse","FETCH_HEAD"]).trim();
  const entries = snapshot({cwd,ref,output});
  fs.writeFileSync(output+".head",ref+"\n",{flag:"wx"});
  return {ref,entries};
}
function preserve(source, destination) {
  const visit = (from,to) => {
    if (!fs.lstatSync(from).isDirectory() || fs.lstatSync(from).isSymbolicLink()) throw Error("Unsafe state directory");
    fs.mkdirSync(to,{recursive:true});
    if (!fs.lstatSync(to).isDirectory() || fs.lstatSync(to).isSymbolicLink()) throw Error("Unsafe state destination");
    for (const entry of fs.readdirSync(from,{withFileTypes:true})) {
      safePath(entry.name);
      const a=path.join(from,entry.name), b=path.join(to,entry.name);
      if (entry.isDirectory()) visit(a,b);
      else if (entry.isFile()) {
        if (fs.existsSync(b)) {
          if (!fs.lstatSync(b).isFile() || fs.lstatSync(b).isSymbolicLink()) throw Error("Unsafe state destination");
          continue;
        }
        fs.copyFileSync(a,b,fs.constants.COPYFILE_EXCL);
      } else throw Error("Unsafe state entry");
    }
  };
  visit(source,destination);
}
module.exports={snapshot,load,preserve,safePath};
if(require.main===module) {
  try {
    const [mode,a,b,c] = process.argv.slice(2);
    if(mode==="load" && a && b && c) console.log(JSON.stringify(load({repository:a,branch:b,output:c})));
    else if(mode==="preserve" && a && b && !c) preserve(a,b);
    else throw Error("Usage: state.cjs load <repository> <branch> <output> | preserve <source> <destination>");
  } catch(error) {console.error(error.message);process.exitCode=1;}
}
