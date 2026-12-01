"use strict";
// Source: https://raw.githubusercontent.com/Roblox/creator-docs/47ec857d6a0805124d089d3a2f68d970ccbf70d0/content/en-us/reference/cloud/cloud.docs.json
// This contract covers the metadata fields the experience publisher owns.
const contract=Object.freeze({
  source:"https://raw.githubusercontent.com/Roblox/creator-docs/47ec857d6a0805124d089d3a2f68d970ccbf70d0/content/en-us/reference/cloud/cloud.docs.json",
  placeRoute:"/cloud/v2/universes/{universe_id}/places/{place_id}",
  universeRoute:"/cloud/v2/universes/{universe_id}",
  fields:Object.freeze(["displayName","description"])
});
function patchPlace(route,body){
  if(!/^\/cloud\/v2\/universes\/[1-9]\d*\/places\/[1-9]\d*$/.test(route))
    throw Error("[CODE_ERROR] Experience metadata must update the root place, not the universe");
  const fields=Object.keys(body);
  if(!fields.length||fields.some(k=>!contract.fields.includes(k)||typeof body[k]!=="string"))
    throw Error("[CODE_ERROR] Invalid root place PATCH fields: "+fields.join(", "));
  return route+"?updateMask="+encodeURIComponent(fields.join(","));
}
function verifySpec(spec){
  const patch=spec.paths?.[contract.placeRoute]?.patch;
  const schemas=spec.components?.schemas;
  if(patch?.requestBody?.content?.["application/json"]?.schema?.$ref!=="#/components/schemas/Place"||
     !patch.parameters?.some(p=>p.name==="updateMask"&&p.in==="query")||
     !patch["x-roblox-scopes"]?.some(s=>s.name==="universe.place:write"))
    throw Error("Root place PATCH operation contract changed");
  for(const name of contract.fields){
    const place=schemas?.Place?.properties?.[name], universe=schemas?.Universe?.properties?.[name];
    if(place?.type!=="string"||place.readOnly===true||universe?.readOnly!==true)
      throw Error("Root place/universe metadata contract changed: "+name);
  }
}
module.exports={contract,patchPlace,verifySpec};
if(require.main===module){
 try{verifySpec(JSON.parse(require("node:fs").readFileSync(process.argv[2],"utf8")));console.log("Roblox Open Cloud metadata contract verified");}
 catch(error){console.error("::error file=packages/roblox/experience.cjs,title=roblox/api-contract::"+error.message);process.exitCode=1;}
}
