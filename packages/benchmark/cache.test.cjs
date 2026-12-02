"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const config={version:1,suite:"independent",case:"cloud",destination:{universeId:"123",placeId:"456"}};
const { inputs, trusted: cacheTrusted, save, load } = require("./cache.cjs");
const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path"), {createHash} = require("node:crypto");
const cacheConfig = { ...config, methodology:1, paths:["source","tests/independent",".github/workflows/benchmark.yml",".vscode/config/luau"], outputs:["measurement.json","results.json"] };
test("cache identity includes methodology, destination and actual benchmark inputs", () => {
    const identify = (spec, changed=false) => inputs("a".repeat(40),spec,{resolve:p=>changed && p==="tests/independent"?"b".repeat(40):"c".repeat(40)});
    const original = identify(cacheConfig);
    assert.equal(original.key,identify(cacheConfig).key);
    assert.notEqual(original.key,identify(cacheConfig,true).key);
    assert.notEqual(original.key,identify({...cacheConfig,methodology:2}).key);
    assert.notEqual(original.key,identify({...cacheConfig,destination:{universeId:"123",placeId:"999"}}).key);
    assert.throws(()=>identify({...cacheConfig,outputs:["../bad","measurement.json"]}));
    assert.equal(cacheTrusted({GITHUB_ACTIONS:"true",GITHUB_EVENT_NAME:"pull_request",GITHUB_REF:"refs/heads/source",STORAGE_DEFAULT_BRANCH:"source",GITHUB_SHA:"a".repeat(40)}),false);
});
test("cache round trip retains only declared measurement files and rejects corruption",async()=>{
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),"benchmark-test-"));
    try {
        const current=inputs("a".repeat(40),cacheConfig,{resolve:()=>"c".repeat(40)});
        const identify=()=>current;
        const source=path.join(directory,"source"),dest=path.join(directory,"dest");
        await fs.mkdir(source);
        await fs.writeFile(path.join(source,"measurement.json"),JSON.stringify({commit:"a".repeat(40),runtime:"Roblox Open Cloud",version:"1",started:"2026-01-01T00:00:00Z",benchmarkUniverseId:"123",benchmarkPlaceId:"456"}));
        await fs.writeFile(path.join(source,"results.json"),"{}");
        await fs.writeFile(path.join(source,"third-party.luau"),"return true");
        let bytes,key;
        const store={list:async()=>bytes?[{key,bytes:bytes.length}]:[],put:async(prefix,file)=>{
            bytes=await fs.readFile(file);key=prefix+"/"+createHash("sha256").update(bytes).digest("hex")+"/measurement.json";return {key};
        },get:async(_,file)=>fs.writeFile(file,bytes)};
        assert.equal(await load(store,current,dest,identify),false);
        await save(store,current,source,identify);
        assert.equal(await load(store,current,dest,identify),true);
        assert.deepEqual((await fs.readdir(dest)).sort(),current.outputs);
        const original=bytes; bytes=Buffer.from(original); bytes[bytes.length-2]^=1;
        await assert.rejects(load(store,current,path.join(directory,"tampered"),identify),/Invalid benchmark bundle/);
        bytes=original;
        await assert.rejects(save(store,current,source,identify),/already exists/);
        bytes=Buffer.from("corrupt");
        await assert.rejects(load(store,current,path.join(directory,"bad"),identify),/Invalid benchmark bundle/);
    } finally { await fs.rm(directory,{recursive:true,force:true}); }
});
