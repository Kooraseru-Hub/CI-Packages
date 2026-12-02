"use strict";
const fs=require("node:fs");
const {encode}=require("../roblox/model.cjs");
const {openBinary}=require("./binary.cjs");
async function main() {
    const env=process.env;
    const bytes=encode({name:"BenchmarkFixture",source:"return function(value) return value + 1 end",children:new Map()});
    const session=await openBinary({env,destination:{universeId:env.BENCHMARK_UNIVERSE,placeId:env.BENCHMARK_PLACE},
        version:env.BENCHMARK_VERSION,maxTasks:1,timeoutMs:420000,smoke:env.GITHUB_EVENT_NAME==="pull_request"});
    const script=`local input = (...)
local instances = game:GetService("SerializationService"):DeserializeInstancesAsync(input.BinaryInput)
assert(#instances == 1)
local fixture = instances[1]
assert(fixture:IsA("ModuleScript") and fixture.Name == "BenchmarkFixture")
fixture.Parent = game:GetService("ServerStorage")
local increment = require(fixture)
local started = os.clock()
local result = 0
for _ = 1, 100000 do result = increment(result) end
assert(result == 100000)
print(string.format("BENCHMARK_BINARY elapsed_seconds %.9f", os.clock() - started))
print("BENCHMARK_BINARY_OK")`;
    const lines=await session.runTask(bytes,script);
    const samples=lines.filter(line=>/^BENCHMARK_BINARY elapsed_seconds \d+\.\d+$/.test(line));
    if(lines.filter(line=>line==="BENCHMARK_BINARY_OK").length!==1||samples.length!==1||
        !(Number(samples[0].split(" ").at(-1))>0))throw Error("Binary fixture execution did not yield verified results");
    const receipt={runtime:"Roblox Open Cloud binary input",version:env.BENCHMARK_VERSION,commit:env.GITHUB_SHA,elapsedSeconds:Number(samples[0].split(" ").at(-1))};
    fs.mkdirSync("build/binary-smoke",{recursive:true});
    fs.writeFileSync("build/binary-smoke/receipt.json",JSON.stringify(receipt,null,2)+"\n");
    console.log("Binary model deserialized, required and executed successfully");
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
