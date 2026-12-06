/**
 * 真机：把它当成 ds-bot 来使唤 —— 起 CLI、握手、开会话、问一句。
 *   node test/live-acp.mjs
 */
import { spawn } from 'node:child_process'
import path from 'node:path'

const child = spawn(process.execPath, [path.resolve('bin/workbuddy-acp.mjs'), ...(process.env.ACP_ARGS ?? '').split(' ').filter(Boolean)], { stdio: ['pipe', 'pipe', 'pipe'] })
child.stderr.setEncoding('utf8')
child.stderr.on('data', d => process.stderr.write(`  [cli] ${d}`))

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
    if (w) w(msg)
    else inbox.push(msg)
  }
})

const next = () => inbox.length ? Promise.resolve(inbox.shift()) : new Promise(r => waiters.push(r))
const send = (id, method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)

/** 发一条请求，收集它之前的所有通知，直到等到同 id 的回复 */
async function request(id, method, params) {
  send(id, method, params)
  const notices = []
  for (;;) {
    const msg = await next()
    if (msg.id === id) return { notices, reply: msg }
    notices.push(msg)
  }
}

const t0 = Date.now()
const init = await request(1, 'initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'ds-bot-like' } })
console.log('握手：', JSON.stringify(init.reply.result.agentInfo), 'caps=', JSON.stringify(init.reply.result.agentCapabilities.promptCapabilities))

const created = await request(2, 'session/new', { cwd: 'C:\\Enter\\dsh-plugins', mcpServers: [] })
const sessionId = created.reply.result.sessionId
console.log('会话：', sessionId)

const asked = await request(3, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: '只回一句话：ACP 通道已通。不要写文件，不要做别的事。' }] })
if (asked.reply.error) console.log('错误：', JSON.stringify(asked.reply.error))
const text = asked.notices.filter(m => m.method === 'session/update').map(m => m.params.update.content.text).join('')
console.log('回复：', JSON.stringify(text))
console.log('结束：', asked.reply.result.stopReason, '用时秒：', Math.round((Date.now() - t0) / 1000))
console.log('通知条数：', asked.notices.length)

const pass = asked.reply.result.stopReason === 'end_turn' && text.trim().length > 0
child.kill()
console.log(pass ? '\n通过：ds-bot 那套说法，它能听懂。' : '\n未通过。')
process.exit(pass ? 0 : 1)


