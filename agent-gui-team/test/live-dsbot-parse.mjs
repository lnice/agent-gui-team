// 用 ds-bot 自己的 modelsFromProbe 解析我们的 session/new 回复，确认界面能拿到的条目
import { spawn } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const acpPath = 'C:/Users/99342/.dsh/profiles/desktop/node_modules/ds-bot/src/host/local-agents/acp.js'
const { modelsFromProbe } = await import(pathToFileURL(acpPath).href)

const gui = process.argv[2] ?? 'trae'
const child = spawn(process.execPath, [path.resolve('bin/workbuddy-acp.mjs'), '--gui', gui], { stdio: ['pipe', 'pipe', 'inherit'] })
let buf = ''
const inbox = []
const waiters = []
child.stdout.setEncoding('utf8')
child.stdout.on('data', (c) => {
  buf += c
  let at
  while ((at = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, at).trim()
    buf = buf.slice(at + 1)
    if (!line) continue
    const m = JSON.parse(line)
    const w = waiters.shift()
    w ? w(m) : inbox.push(m)
  }
})
const next = () => inbox.length ? Promise.resolve(inbox.shift()) : new Promise(r => waiters.push(r))
const ask = async (id, method, params) => {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  for (;;) { const m = await next(); if (m.id === id) return m.result }
}

await ask(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} })
const created = await ask(2, 'session/new', { cwd: process.cwd(), mcpServers: [] })
const list = modelsFromProbe(created)
console.log(`ds-bot 解析出 ${list.length} 个模型（GUI 声明 ${created.models.availableModels.length}）：`)
for (const m of list.slice(0, 6)) console.log(`  ${m.id}  →  ${m.name}${m.reasoning ? ` · 思考档 ${m.reasoning.efforts.length}` : ''}`)
if (list.length > 6) console.log(`  …共 ${list.length}`)
child.kill()
process.exit(0)
