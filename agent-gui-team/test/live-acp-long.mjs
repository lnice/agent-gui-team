/**
 * 真机回归：用"ds-bot 那种长提示词"走一轮 ACP，看回到 Bot 的正文是不是干净的回答。
 * 这正是用户报的场景：第一条消息里带着整段身份/团队指令，GUI 回显很长。
 *
 *   node test/live-acp-long.mjs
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
    if (w) w(msg)
    else inbox.push(msg)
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

// ds-bot 首次投递长这样：团队指令 + 身份 + 本轮消息，全在一段文字里
const INSTRUCTIONS = [
  '## 你是谁',
  '你是「整理员」，一个只做文档排版的小助手。你只输出结论，不复述要求。',
  '',
  '## 团队规则',
  '- 产物写到工作目录，文件名自己起得让人看得懂。',
  '- 不编数据，缺信息写"待补"。',
  '- 完成后用一句话回报，不要贴大段内容。',
  '',
  '## 本轮',
  '回一句"长提示词识别正常"，不要写文件。',
].join('\n')

const ask = async (id, sessionId, text) => {
  const res = await request(id, 'session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
  const streamed = res.notices.filter(m => m.method === 'session/update').map(m => m.params.update.content.text).join('')
  return { text: streamed, stop: res.reply.result?.stopReason, error: res.reply.error }
}

const init = await request(1, 'initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'ds-bot-like' } })
console.log('握手：', init.reply.result.agentInfo.name)

const created = await request(2, 'session/new', { cwd: 'C:\\Enter\\dsh-plugins', mcpServers: [] })
const sessionId = created.reply.result.sessionId

console.log('① 长提示词')
const first = await ask(3, sessionId, INSTRUCTIONS)
console.log('   回到 Bot 的正文：', JSON.stringify(first.text), '| stop =', first.stop)
const cleanFirst = !first.text.includes('团队规则') && !first.text.includes('已完成') && !/\d{1,2}:\d{2}/.test(first.text) && first.text.trim().length > 0
console.log('   干净？', cleanFirst ? '是' : '否——把回显/状态行漏回来了')

console.log('② 同一会话第二轮（取最后一轮，别拿上一轮）')
const second = await ask(4, sessionId, '再回一句"第二轮正常"，不要写文件。')
console.log('   正文：', JSON.stringify(second.text))
const cleanSecond = second.text.trim().length > 0 && !second.text.includes('长提示词识别正常') && !second.text.includes('已完成')

const pass = cleanFirst && cleanSecond && first.stop === 'end_turn' && second.stop === 'end_turn'
child.kill()
console.log(pass ? '\n通过：长提示词场景下，Bot 拿到的是回答，不是回显。' : '\n未通过。')
process.exit(pass ? 0 : 1)
