"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {load,url,inventory,properties} = require("./badges.cjs");
const snapshot = require("./fixtures/badge-theme.json");
const descriptors = require("./fixtures/badge-inventory.json");

test("content belongs to the consumer while the theme supplies style", () => {
  const v = inventory(snapshot, descriptors, "example-org/new-package");
  assert.match(v.github.stars,/github\/example-org\/new-package\/stars\.svg/);
  assert.match(v.github.forks,/github\/example-org\/new-package\/forks\.svg/);
  assert.equal(new URL(v.github.documentation).searchParams.get("color"),snapshot.theme.groups.documentation["1"].color);
  assert.throws(()=>properties(snapshot,"unknown.1"),/Unknown/);
  assert.throws(()=>properties({...snapshot,config:{...snapshot.config,properties:{label:"override"}}},"community.2"),/Unsupported/);
});

test("two consumers share a theme without sharing identity", () => {
  const a = inventory(snapshot,descriptors,"example-org/first"), b = inventory(snapshot,descriptors,"example-org/second");
  assert.notEqual(a.github.stars,b.github.stars);
  assert.equal(a.github.documentation,b.github.documentation);
});

test("one immutable configuration revision and no credentials", async () => {
  const calls=[];
  const actual=await load("another-org/example",{resolveRevision:async owner=>{assert.equal(owner,"another-org");return snapshot.revision;},request:async (u,opts)=>{calls.push(u);assert.equal(opts.credentials,"omit");assert.equal(opts.redirect,"error");return {ok:true,json:async()=>u.endsWith("badges.json")?snapshot.config:snapshot.theme};}});
  assert.deepEqual(actual,snapshot);
  assert.equal(calls.length,2);
  assert.ok(calls.every(u=>u.includes("another-org/.github/"+snapshot.revision)));
});

test("bad providers and style-slot overrides cannot change content", () => {
  assert.throws(()=>url({...snapshot,config:{...snapshot.config,provider:{name:"shieldcn",baseUrl:"http://example.com"}}},{label:"stars",slot:"community.2"}),/Invalid badge provider/);
  assert.throws(()=>url(snapshot,{label:"stars",slot:"community.2",metric:"unsupported",repository:"owner/repo"}),/Unsupported live/);
});
