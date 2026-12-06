/**
 * OrcaTerm 的 ACP 端到端冒烟：initialize → session/new → 问一句 → 看回话。
 *
 *   node test/live-acp-orcaterm.mjs
 *
 * 前置：OrcaTerm 已带调试口冷启动（node bin/gui-launch.mjs --gui orca）且已登录。
 * 会真的投递一条消息、消耗额度；OrcaTerm Agent 默认「请求批准」，指令要写成不需要批准的任务。
 */
import { spawn } from 'node:child_process'
import path from 'node:path'

const child = spawn(process.execPath, [path.resolve('bin/agent-acp.mjs'), '--gui', 'orca'], { stdio: ['pipe', 'pipe', 'pipe'] })
child.stderr.setEncoding('utf8')
child.stderr.on('data', (d) => process.stderr.write(`  [cli] ${d}`))

let buf = ''
const inbox = []
const waiters = []
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buf += chunk
  let at
  while ((at = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, at).trim()
    buf = buf.slice(at + 1)
    if (!line) continue
    const msg = JSON.parse(line)
    const w = waiters.shift()
    if (w) w(msg); else inbox.push(msg)
  }
})
const next = () => (inbox.length ? Promise.resolve(inbox.shift()) : new Promise((r) => waiters.push(r)))
const send = (id, method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
async function request(id, method, params) {
  send(id, method, params)
  const notices = []
  for (;;) {
    const msg = await next()
    if (msg.id === id) return { notices, reply: msg }
    notices.push(msg)
  }
}

await request(1, 'initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'ds-bot-like' } })
const { reply } = await request(2, 'session/new', { cwd: 'C:\\Enter\\dsh-plugins', mcpServers: [] })
const sessionId = reply.result.sessionId
const models = (reply.result.models?.availableModels || []).map((m) => m.modelId || m.id).filter(Boolean)
console.log(`会话：${sessionId}，模型 ${models.length} 个：${models.slice(0, 10).join(', ')}`)

const q = '只回复五个字：Orca已接入，不要执行任何命令'
const res = await request(3, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: q }] })
if (res.reply.error) console.log('RPC 错误：', JSON.stringify(res.reply.error))
const got = res.notices.filter((m) => m.method === 'session/update').map((m) => m.params.update.content.text).join('')
const good = /Orca已接入/.test(got)
console.log(`${good ? '✓' : '✗'} 问：${q}\n  回：${JSON.stringify(got.slice(0, 200))}`)
console.log(`${models.length >= 9 ? '✓' : '✗'} 模型数：${models.length}`)

child.kill()
process.exit(good && models.length >= 9 ? 0 : 1)
