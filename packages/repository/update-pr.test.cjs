"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {protectedPolicy,ensureCurrent}=require("./update-pr.cjs");
const repo="owner/consumer",branch="source";
const gate={type:"required_status_checks",ruleset_id:42,parameters:{strict_required_status_checks_policy:true,required_status_checks:[{context:"CI Required"}]}};
const ruleset={enforcement:"active",bypass_actors:[],rules:[{type:"pull_request"}]};
const api=(overrides={})=>endpoint=>endpoint.endsWith("/rules/branches/source")?(overrides.gate||[gate]):endpoint.endsWith("/rulesets/42")?(overrides.ruleset||ruleset):{allow_auto_merge:overrides.autoMerge!==false};
test("missing or weakened protection cannot authorize automatic merging",()=>{
 assert.equal(protectedPolicy(repo,branch,api()),true);
 for(const value of [{gate:[]},{ruleset:{...ruleset,bypass_actors:[{actor_id:1}]}},{ruleset:{...ruleset,bypass_actors:undefined}},{ruleset:{...ruleset,enforcement:"evaluate"}},{ruleset:{...ruleset,rules:[]}},{autoMerge:false}]){
  assert.equal(protectedPolicy(repo,branch,api(value)),false);
 }
 assert.throws(()=>ensureCurrent("new","old","Consumer"),/advanced/);
});
