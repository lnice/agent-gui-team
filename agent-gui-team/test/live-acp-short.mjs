/**
 * 真机回归：用户实测失败的那一句——"直接回复我一个1"。
 * 界面上回答只有一个数字，之前被当成消耗数字剔掉，于是 Bot 里显示"没有返回文字"。
 *
 *   node test/live-acp-short.mjs
 */
import { spawn } from 'node:child_process'
import path from 'node:path'

const child = spawn(process.execPath, [path.resolve('bin/workbuddy-acp.mjs')], { stdio: ['pipe', 'pipe', 'pipe'] })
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
    if (w) w(msg); else inbox.push(msg)
  }
})
const next = () => inbox.length ? Promise.resolve(inbox.shift()) : new Promise(r => waiters.push(r))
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
const ask = async (id, sessionId, text) => {
  const res = await request(id, 'session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
  return res.notices.filter(m => m.method === 'session/update').map(m => m.params.update.content.text).join('')
}

await request(1, 'initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'ds-bot-like' } })
const { reply } = await request(2, 'session/new', { cwd: 'C:\\Enter\\dsh-plugins', mcpServers: [] })
const sessionId = reply.result.sessionId

const cases = [
  ['直接回复我一个1，不要做别的，不要写文件。', v => v.trim() === '1'],
  ['只回一个词：收到。不要写文件。', v => v.trim() === '收到'],
  ['1 加 1 等于几？只回一个数字。', v => /^2$/.test(v.trim())],
]

let pass = true
for (const [i, [q, ok]] of cases.entries()) {
  const got = await ask(10 + i, sessionId, q)
  const good = ok(got)
  pass = pass && good
  console.log(`${good ? '✓' : '✗'} 问：${q}\n  回：${JSON.stringify(got)}`)
}

child.kill()
console.log(pass ? '\n通过：短答案（含纯数字）不会再被剔成空。' : '\n未通过。')
process.exit(pass ? 0 : 1)
