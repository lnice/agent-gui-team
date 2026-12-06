/**
 * 真机端到端：两个假 Bot 各占一张 GUI 会话，A 说完切到 B，
 * 再回到 A 问"我刚才说了什么" —— 看它记不记得，验证上下文确实各管各的。
 *
 *   node test/live-two-bots.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createGuiAdapter } from '../src/llm/adapter.js'
import { createSessionMap, readMap } from '../src/llm/gui-sessions.js'
import { createChatGui } from '../src/drivers/workbuddy-chat.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-live-bots-'))
const sessions = createSessionMap(root)
const chat = createChatGui({ port: Number(process.env.CHAT_PORT ?? 9222), replyTimeoutMs: 4 * 60_000 })
const adapter = createGuiAdapter({ chat, sessions, log: m => console.log('  ·', m) })

const say = async (sessionId, text) => {
  const chunks = []
  for await (const c of adapter.stream({ provider: 'agent-gui', model: 'workbuddy', sessionId, messages: [{ role: 'user', content: text }] })) {
    if (c.type === 'text-delta') chunks.push(c.text)
    if (c.type === 'finish') {
      if (c.reason.kind !== 'stop') throw new Error(`失败 ${c.reason.failure?.code}: ${c.reason.failure?.message}`)
    }
  }
  return chunks.join('')
}

console.log('① Bot A 自我介绍')
const a1 = await say('botA', '记住一个暗号：青柠。只回一句"收到青柠"，不要写文件。')
console.log('   A1 →', JSON.stringify(a1))

console.log('② Bot B 说一句')
const b1 = await say('botB', '只回一句"我是B"，不要写文件。')
console.log('   B1 →', JSON.stringify(b1))

console.log('③ 回到 A 问暗号')
const a2 = await say('botA', '暗号是什么？只回一个词。')
console.log('   A2 →', JSON.stringify(a2))

console.log('④ 回到 B 问它知不知道暗号')
const b2 = await say('botB', '你知道暗号吗？知道就说出那个词，不知道就只回"不知道"。')
console.log('   B2 →', JSON.stringify(b2))

const map = readMap(root)
console.log('映射：', JSON.stringify(map, null, 2))

const pass = /青柠/.test(a2) && !/青柠/.test(b2)
console.log(pass ? '\n通过：A 记得自己的暗号，B 不知道 —— 上下文各自隔离。' : '\n未通过：上下文串了或丢了，看上面正文。')
chat.close()
process.exit(pass ? 0 : 1)

