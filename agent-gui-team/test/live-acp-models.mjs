import { spawn } from "node:child_process"
import path from "node:path"
const child = spawn(process.execPath, [path.resolve("bin/workbuddy-acp.mjs"), "--gui", process.argv[2] || "trae"], { stdio: ["pipe","pipe","pipe"] })
child.stderr.on("data", d => process.stderr.write(`  [cli] ${d}`))
let buf = ""; const inbox = []; const waiters = []
child.stdout.setEncoding("utf8")
child.stdout.on("data", c => { buf += c; let at; while ((at = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, at).trim(); buf = buf.slice(at+1); if (!line) continue; const m = JSON.parse(line); const w = waiters.shift(); w ? w(m) : inbox.push(m) } })
const next = () => inbox.length ? Promise.resolve(inbox.shift()) : new Promise(r => waiters.push(r))
const send = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc:"2.0", id, method, params }) + "\n")
const ask = async (id, method, params) => { send(id, method, params); for(;;){ const m = await next(); if (m.id === id) return m } }
await ask(1, "initialize", { protocolVersion: 1, clientCapabilities: {} })
const created = await ask(2, "session/new", { cwd: "C:\\Enter\\dsh-plugins", mcpServers: [] })
const models = created.result.models
console.log("currentModelId:", models.currentModelId, "| 可选:", models.availableModels.length)
console.log(models.availableModels.slice(0, 3).map(m => `${m.modelId} = ${m.name}`).join("\n"))
const bad = await ask(3, "session/set_model", { sessionId: created.result.sessionId, modelId: "不存在" })
console.log("非法 modelId →", JSON.stringify(bad.error))
const ok = await ask(4, "session/set_model", { sessionId: created.result.sessionId, modelId: "kuka-t" })
console.log("合法 modelId →", JSON.stringify(ok.result), "（不投递，只记设置）")
child.kill()

