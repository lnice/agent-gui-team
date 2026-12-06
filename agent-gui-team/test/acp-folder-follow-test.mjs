import { createAcpServer } from '../src/acp/server.js'
import { createSessionMap } from '../src/llm/gui-sessions.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-test-'))
const out = []
const sent = []
const chat = {
  async openConversation() { return false },
  async newConversation() { return true },
  async ask(text) { sent.push(text); return { text: '收到', conversationLabel: '卡片A' } },
}
const acp = createAcpServer({
  chat,
  sessions: createSessionMap(tmp),
  write: m => out.push(m),
  defaultCwd: 'C:\\Users\\99342\\.dsh\\bot\\workspace',
  models: [],
})
let seq = 0
const call = async (method, params) => {
  const id = ++seq
  acp.onLine(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
  for (let i = 0; i < 50; i += 1) {
    const hit = out.find(m => m.id === id)
    if (hit) return hit
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error(`没等到 ${method} 的回复`)
}

const s1 = await call('session/new', { cwd: 'C:\\Users\\99342\\.dsh\\bot\\workspace' })
console.log('新会话返回：sessionId?', !!s1.result.sessionId, 'mode=', s1.result.modes?.currentModeId, 'available=', s1.result.modes?.availableModes?.map(m => m.id).join('/'))

await call('session/prompt', { sessionId: s1.result.sessionId, prompt: [{ type: 'text', text: '一句话：你的工作目录？' }] })
console.log('① 只给 cwd 的会话（无身份段）注入：', sent.at(-1).split('\n')[0])

const s2 = await call('session/new', { cwd: 'C:\\Users\\99342\\.dsh\\bot\\workspace' })
const intro = "# Your identity\nYou are w, a Bot on the user's team in DS Bot.\n\n一句话：你的工作目录？"
await call('session/prompt', { sessionId: s2.result.sessionId, prompt: [{ type: 'text', text: intro }] })
console.log('② 带身份段的会话注入：', sent.at(-1).split('\n').slice(0, 2).join(' || '))

await call('session/prompt', { sessionId: s2.result.sessionId, prompt: [{ type: 'text', text: '再问一次' }] })
console.log('③ 第二轮是否重复注入：', /\[工作目录\]/.test(sent.at(-1)))
console.log('④ 会话映射：', JSON.stringify(createSessionMap(tmp).get(s2.result.sessionId)))

// 换档到只读，强制重开会话后应重新注入只读文案
await call('session/set_mode', { sessionId: s2.result.sessionId, modeId: 'ask' })
await call('session/prompt', { sessionId: s2.result.sessionId, prompt: [{ type: 'text', text: '还能改文件吗' }] })
console.log('⑤ 切只读后注入：', sent.at(-1).split('\n')[1])
fs.rmSync(tmp, { recursive: true, force: true })
