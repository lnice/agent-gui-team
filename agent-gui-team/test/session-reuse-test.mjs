import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert'
import { createAcpServer } from '../src/acp/server.js'
import { createSessionMap } from '../src/llm/gui-sessions.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-'))
const sessions = createSessionMap(root)
const calls = []
const cards = []
const chat = {
  ready: async () => {},
  ensureModel: async () => true,
  openConversation: async label => { calls.push(['open', label]); return cards.includes(label) },
  newConversation: async () => { const l = `卡${cards.length + 1}`; cards.push(l); calls.push(['new', l]); return true },
  ask: async text => { calls.push(['ask', text]); return { text: '收到', conversationLabel: cards.at(-1) } },
}

const out = []
let id = 0
const waiters = new Map()
const server = createAcpServer({
  chat, sessions, log: () => {}, defaultCwd: 'C:\\a',
  models: [], readCurrentModel: async () => '',
  botFolders: { folderOf: () => '' },
  write: msg => {
    out.push(msg)
    const w = waiters.get(msg.id)
    if (w) { waiters.delete(msg.id); w(msg) }
  },
})
const call = (method, params) => new Promise(resolve => {
  const myId = ++id
  waiters.set(myId, resolve)
  server.onLine(JSON.stringify({ jsonrpc: '2.0', id: myId, method, params }))
})
const prompt = (sid, person, body) => call('session/prompt', {
  sessionId: sid,
  prompt: [{ type: 'text', text: `# Your identity\nYou are ${person}, a Bot on the user's team in DS Bot.\n\n${body}` }],
})

// 1) 新 Bot 第一轮：建卡 1
const a = await call('session/new', { cwd: 'C:\\work\\a' })
await prompt(a.result.sessionId, '小助手', '把首页的按钮改成蓝色，顺便检查一下间距')
assert.deepEqual(calls.filter(c => c[0] === 'new'), [['new', '卡1']])
assert.equal(calls.filter(c => c[0] === 'ask').length, 1)

// 2) 同一 Bot 被 ds-bot 换了 ACP 会话（切配置），同目录：接回卡 1，不新建
const b = await call('session/new', { cwd: 'C:\\work\\a' })
await prompt(b.result.sessionId, '小助手', '接着把列表页的间距也统一成 8 的倍数')
assert.equal(cards.length, 1, '同目录同 Bot 不该新建卡')
assert.ok(calls.some(c => c[0] === 'open' && c[1] === '卡1'))

// 3) 同一 Bot 换了工作目录：必须新建卡（否则文件会写回旧目录）
const c = await call('session/new', { cwd: 'C:\\work\\b' })
await prompt(c.result.sessionId, '小助手', '新目录里先建一个 README 说明这个项目做什么')
assert.equal(cards.length, 2, '换目录要新建卡')
assert.equal(cards[1], '卡2')

// 4) 5 秒内同一句重复投递：不再发到 GUI
const before = calls.filter(x => x[0] === 'ask').length
const d = await call('session/new', { cwd: 'C:\\work\\b' })
await prompt(d.result.sessionId, '小助手', '新目录里先建一个 README 说明这个项目做什么')
assert.equal(calls.filter(x => x[0] === 'ask').length, before, '重复消息不该再发')

// 5) 短指令重复不该被吞（"继续"两次是两轮）
const e = await call('session/new', { cwd: 'C:\\work\\b' })
await prompt(e.result.sessionId, '小助手', '继续')
await new Promise(r => setTimeout(r, 900))  // 用户隔一秒又说一遍，属于两轮
const n1 = calls.filter(x => x[0] === 'ask').length
await prompt(e.result.sessionId, '小助手', '继续')
const n2 = calls.filter(x => x[0] === 'ask').length
assert.equal(n2, n1 + 1, '短指令重复应照发')

// 6) 不同 Bot 不能共用卡
const f = await call('session/new', { cwd: 'C:\\work\\a' })
await prompt(f.result.sessionId, '另一个Bot', '帮我看看这个项目有哪些没写完的接口')
assert.equal(cards.length, 3, '不同 Bot 不能接同一张卡')

console.log('流程自测通过：', cards.join(' / '))
fs.rmSync(root, { recursive: true, force: true })
