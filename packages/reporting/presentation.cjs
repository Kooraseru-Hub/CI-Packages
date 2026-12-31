"use strict";
const fs=require("node:fs"),path=require("node:path");
const {entry}=require("../repository/config-path.cjs");
const defaults=path.join(__dirname,"defaults");
const names=["execution/root.md","execution/overview/root.md","shared/components/root.md","shared/components/group/root.md","shared/components/component/root.md","shared/attention.md"];
function readStyle(dir){
 // A deliberately restricted TOML reader for the original flat string tables.
 // Unsupported values in active tables fail explicitly; unrelated legacy tables are ignored.
 const style={palette:{},header:{},badges:{},buttons:{}};
 let table=null;
 for(const raw of fs.readFileSync(path.join(dir,"responses.toml"),"utf8").split(/\r?\n/)){
  const line=raw.trim();if(!line||line.startsWith("#"))continue;
  const section=line.match(/^\[([a-z_.-]+)\]$/);
  if(section){const key=section[1];table=["palette","header","badges"].includes(key)?style[key]:/^buttons\.[a-z_]+$/.test(key)?(style.buttons[key.slice(8)]={}):null;continue;}
  if(!table)continue;
  const pair=line.match(/^([a-z_]+)\s*=\s*("(?:[^"\\]|\\.)*")\s*$/);
  if(!pair)throw Error("Invalid report style entry: "+line);
  table[pair[1]]=JSON.parse(pair[2]);
 }
 return style;
}
function loadPresentation(dir=defaults){
 const base=readStyle(defaults),style=entry(dir,"responses.toml","file",true)?readStyle(dir):{palette:{},header:{},badges:{},buttons:{}};
 for(const key of ["palette","header","badges"])style[key]={...base[key],...style[key]};
 for(const [key,value] of Object.entries(base.buttons))style.buttons[key]={...value,...style.buttons[key]};
 for(const value of [...Object.values(style.palette),...Object.values(style.header),style.badges.logo_color,style.badges.text_color])if(!/^[a-f0-9]{6}$/i.test(value))throw Error("Invalid report palette");
 if(!["xs","sm","default","lg"].includes(style.badges.size))throw Error("Invalid badge size");
 const templates=Object.fromEntries(names.map(name=>{const override=entry(dir,name==="execution/root.md"?"execution.md":name,"file",true);return [name,fs.readFileSync(override??path.join(defaults,name),"utf8")];}));
 return {...style,templates};
}
function fill(template,values){
 return template.replace(/\{\{([a-z_]+)\}\}/g,(_,key)=>{
  if(!Object.hasOwn(values,key))throw Error("Unknown report template value: "+key);
  return values[key];
 });
}
module.exports={loadPresentation,fill};
