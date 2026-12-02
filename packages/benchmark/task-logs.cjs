"use strict";

async function readLogs(request, endpoint) {
    const lines = [], pages = new Set();
    let bytes = 0;
    let token = "";
    do {
        if (pages.has(token) || pages.size >= 100) throw Error("Invalid benchmark log pagination");
        pages.add(token);
        const page = await request(endpoint + "/logs" + (token ? "?pageToken=" + encodeURIComponent(token) : ""));
        for (const chunk of page.luauExecutionSessionTaskLogs || []) {
            for (const entry of chunk.messages || []) {
                const message = typeof entry === "string" ? entry : entry?.message;
                if (typeof message !== "string") throw Error("Invalid Roblox log message");
                bytes += Buffer.byteLength(message);
                if (lines.length >= 100000 || bytes > 8 * 1024 * 1024) throw Error("Benchmark logs exceed budget");
                lines.push(message);
            }
        }
        token = page.nextPageToken || "";
        if (typeof token !== "string" || token.length > 4096) throw Error("Invalid benchmark log pagination");
    } while (token);
    return lines;
}

function diagnosticLines(lines) {
    // Prefix all remote text to prevent GitHub workflow-command injection.
    return lines.slice(-80).map(line => "Roblox log: " + line.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 2000));
}

module.exports = { readLogs, diagnosticLines };
