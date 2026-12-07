import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert'
import { createAcpServer } from '../src/acp/server.js'
import { createSessionMap } from '../src/llm/gui-sessions.js'

/**
 * ds-bot 对本地 Agent 有 10 分钟空闲上限，只被 ACP 的 session/update 通知重置。
 * 我们的驱动是"整轮拿完才吐字"，所以 runPrompt 必须在 ask 期间持续发心跳，
 * 否则千问 GO / Loomy 这种真跑几分钟的 GUI 会被判 stalled 杀掉。
 * 这里用 150ms 的假心跳，让 ask 挂 400ms，断言期间至少收到 2 次。
 */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beat-'))
const sessions = createSessionMap(root)
const out = []
let id = 0
const waiters = new Map()

const chat = {
  ready: async () => {},
  ensureModel: async () => true,
  openConversation: async () => false,
  newConversation: async () => '卡1',
  replyTimeoutMs: 20 * 60_000,
  // 挂 400ms 才回，模拟"一轮跑好几分钟"的那段静默
  ask: async (_text, opts) => {
    assert.ok(opts?.timeoutMs >= 20 * 60_000, `ask 预算应跟驱动 replyTimeoutMs 走，实际 ${opts?.timeoutMs}`)
    await new Promise(r => setTimeout(r, 400))
    return { text: '收到', conversationLabel: '收到' }
  },
}

const server = createAcpServer({
  chat, sessions, log: () => {}, defaultCwd: 'C:\\a',
  models: [], readCurrentModel: async () => '',
  botFolders: { folderOf: () => '' },
  heartbeatMs: 150,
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

const a = await call('session/new', { cwd: 'C:\\work\\a' })
const before = out.length
await call('session/prompt', {
  sessionId: a.result.sessionId,
  prompt: [{ type: 'text', text: '# Your identity\nYou are 小助手, a Bot on the user\'s team in DS Bot.\n\n只回复两个字：收到' }],
})

const updates = out.slice(before).filter(m => m.method === 'session/update')
// 心跳必须是 agent_thought_chunk：群聊的 4 分钟无进展判定只认
// assistant/message、tool/call、reasoning-delta 这类进展事件，
// 自定义类型会被 acp.js 直接丢掉，任务跑久了会被判"未响应"转给别人。
const beats = updates.filter(m => m.params?.update?.sessionUpdate === 'agent_thought_chunk')
assert.ok(beats.length >= 2, `ask 期间应至少发 2 次心跳，实际 ${beats.length}`)
assert.ok(beats.every(m => /仍在执行/.test(m.params.update.content?.text ?? '')), '心跳文案应说明还在执行')
assert.ok(updates.some(m => m.params?.update?.sessionUpdate === 'agent_message_chunk'), '正常吐字仍在')

// 心跳不能污染正文：所有 chunk 拼起来必须只有"收到"
const text = updates
  .filter(m => m.params?.update?.sessionUpdate === 'agent_message_chunk')
  .map(m => m.params.update.content?.text ?? m.params.update.content ?? '')
  .join('')
assert.equal(text, '收到', `正文被污染了：${JSON.stringify(text)}`)

console.log(`心跳 ${beats.length} 次，正文 ${JSON.stringify(text)}，通过`)

// 第二段：心跳必须从 runPrompt 一开始就起，覆盖"启动 GUI + 新建会话"这段静默。
// MiniMax Code 那种启动慢的 GUI，就是在前面的 ready() 里被杀了。
chat.ready = async () => { await new Promise(r => setTimeout(r, 400)) }
const before2 = out.length
await call('session/prompt', {
  sessionId: a.result.sessionId,
  prompt: [{ type: 'text', text: '# Your identity\nYou are 小助手, a Bot on the user\'s team in DS Bot.\n\n再回复两个字：好的' }],
})
const beats2 = out.slice(before2)
  .filter(m => m.method === 'session/update')
  .filter(m => m.params?.update?.sessionUpdate === 'agent_thought_chunk')
assert.ok(beats2.length >= 2, `ready() 期间应也发心跳，实际 ${beats2.length}`)

console.log(`ready() 期间心跳 ${beats2.length} 次，通过`)
fs.rmSync(root, { recursive: true, force: true })