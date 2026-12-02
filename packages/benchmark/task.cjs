"use strict";
const {readLogs,diagnosticLines}=require("./task-logs.cjs");

async function completeTask({task,parent,request,now,wait,deadline,taskTimeoutMs,key,reportDiagnostics=false}) {
    const suffix=typeof task.path==="string"&&task.path.startsWith(parent+"/")?task.path.slice(parent.length):"";
    if(!/^\/luau-execution-sessions\/[\w-]+\/tasks\/[\w-]+$/.test(suffix)) throw Error("Invalid task path");
    const endpoint="/cloud/v2/"+task.path;
    const taskDeadline=Math.min(deadline,now()+taskTimeoutMs);
    while(task.state!=="COMPLETE") {
        if(!["PENDING","PROCESSING","QUEUED"].includes(task.state)) {
            // Diagnostics are private CI output, not public-submission results.
            if(reportDiagnostics) {
                try { for(const line of diagnosticLines(await readLogs(request,endpoint))) console.error(line.replaceAll(key,"[redacted]")); }
                catch { console.error("Roblox benchmark log retrieval failed"); }
            }
            throw Error("Roblox benchmark task failed");
        }
        if(now()+3000>=taskDeadline) throw Error("Roblox benchmark task exceeded polling deadline");
        await wait(3000);
        task=await request(endpoint,"GET",undefined,undefined,taskDeadline);
        if(now()>=taskDeadline) throw Error("Roblox benchmark task exceeded polling deadline");
    }
    return readLogs(request,endpoint);
}
module.exports={completeTask};
