/**
 * ACP 服务端：用假 GUI 走一遍 ds-bot 客户端会说的话。
 *
 *   node test/acp-test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { createAcpServer, chunkText, promptTextOf, serveAcp } from '../src/acp/server.js'
import { createSessionMap, readMap } from '../src/llm/gui-sessions.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-acp-'))
const sessions = createSessionMap(root)

const fakeChat = ({ delayMs = 0, fail, model = '', switching = true } = {}) => {
  const state = { current: '', creates: 0, prompts: [], conversations: [], model, ensureCalls: [] }
  return {
    state,
    async currentModel() {
      if (!state.model) throw new Error('读不到')
      return state.model
    },
    async ensureModel(name) {
      state.ensureCalls.push(name)
      if (!switching) return false
      state.model = name
      return true
    },
    async openConversation(label) {
      if (!state.conversations.includes(label)) return false
      state.current = label
      return true
    },
    async newConversation() {
      state.creates += 1
      state.current = ''
    },
    async ask(prompt, { signal } = {}) {
      state.prompts.push(prompt)
      if (delayMs) {
        // 像真驱动那样：取消要立刻抛 ABORTED，不是等它自己说完
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, delayMs)
          signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(Object.assign(new Error('已取消'), { code: 'ABORTED' }))
          }, { once: true })
        })
      }
      if (fail) throw Object.assign(new Error(fail), { code: fail })
      if (signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' })
      const label = state.current || `会话-${state.creates}`
      state.current = label
      if (!state.conversations.includes(label)) state.conversations.push(label)
      return { text: '答案在这里。', conversationLabel: label, minutes: 0.1 }
    },
  }
}

// ── 线协议：一行进、一行出 ───────────────────────────────────────
function harness(deps = {}) {
  const out = []
  const chat = fakeChat(deps)
  const server = createAcpServer({
    chat,
    sessions: deps.sessions ?? sessions,
    write: m => out.push(m),
    log: () => {},
    models: deps.models ?? [],
    readCurrentModel: deps.readCurrentModel ?? (() => chat.currentModel()),
  })
  const call = (method, params, id = out.length + 1) => {
    server.onLine(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    return new Promise(r => setTimeout(() => r(out.filter(m => m.id === id).at(-1)), deps.wait ?? 30))
  }
  const notify = (method, params) => server.onLine(JSON.stringify({ jsonrpc: '2.0', method, params }))
  return { chat, server, out, call, notify }
}

// 1. initialize：ds-bot 只读 agentCapabilities
{
  const h = harness()
  const res = await h.call('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'x' } })
  assert.equal(res.result.protocolVersion, 1)
  assert.equal(res.result.agentCapabilities.promptCapabilities.image, false)
  assert.equal(res.result.agentCapabilities.mcpCapabilities.http, false)
  assert.equal(res.result.agentInfo.name, 'WorkBuddy GUI')
}

// 2. session/new → prompt：流式 update + stopReason
{
  const h = harness()
  const created = await h.call('session/new', { cwd: 'C:\\work', mcpServers: [] })
  const sessionId = created.result.sessionId
  assert.ok(sessionId.startsWith('gui-'))
  assert.deepEqual(created.result.models, [])

  const id = 99
  h.server.onLine(JSON.stringify({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: '写个 md' }] } }))
  await new Promise(r => setTimeout(r, 120))

  const updates = h.out.filter(m => m.method === 'session/update')
  assert.ok(updates.length >= 1, '应有 session/update')
  assert.equal(updates[0].params.sessionId, sessionId)
  assert.equal(updates[0].params.update.sessionUpdate, 'agent_message_chunk')
  assert.equal(updates.map(u => u.params.update.content.text).join(''), '答案在这里。')

  const done = h.out.find(m => m.id === id)
  assert.equal(done.result.stopReason, 'end_turn')
  assert.equal(done.result.usage.calls, 1)

  // 投递正文里带用户这句话
  assert.ok(h.chat.state.prompts[0].includes('写个 md'))
  // 映射落盘：这个 ACP 会话记住了那张卡
  assert.equal(readMap(root)[sessionId].label, '会话-1')
}

// 3. 同一个 ACP 会话第二轮：切回原卡，不再新建
{
  const h = harness()
  const { result } = await h.call('session/new', { cwd: 'C:\\work' })
  const sessionId = result.sessionId
  const prompt = text => new Promise(resolve => {
    const id = Math.random()
    h.server.onLine(JSON.stringify({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text }] } }))
    const timer = setInterval(() => {
      const done = h.out.find(m => m.id === id)
      if (done) { clearInterval(timer); resolve(done) }
    }, 10)
  })
  await prompt('第一句')
  await prompt('第二句')
  assert.equal(h.chat.state.creates, 1, '第二轮不该新建会话')
}

// 4. 两个 ACP 会话：各自一张卡
{
  const h = harness()
  const a = (await h.call('session/new', { cwd: 'C:\\a' })).result.sessionId
  const b = (await h.call('session/new', { cwd: 'C:\\b' })).result.sessionId
  const prompt = (sessionId, text) => new Promise(resolve => {
    const id = Math.random()
    h.server.onLine(JSON.stringify({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text }] } }))
    const timer = setInterval(() => {
      const done = h.out.find(m => m.id === id)
      if (done) { clearInterval(timer); resolve(done) }
    }, 10)
  })
  await prompt(a, 'A 的话')
  await prompt(b, 'B 的话')
  assert.equal(h.chat.state.creates, 2)
  const map = readMap(root)
  assert.notEqual(map[a].label, map[b].label)
}

// 5. session/load：认识的会话恢复；不认识的报 -32002
{
  const h = harness()
  const { result } = await h.call('session/new', { cwd: 'C:\\work' })
  const sessionId = result.sessionId
  await new Promise(resolve => {
    const id = 'p1'
    h.server.onLine(JSON.stringify({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: 'x' }] } }))
    const timer = setInterval(() => { if (h.out.find(m => m.id === id)) { clearInterval(timer); resolve() } }, 10)
  })
  const back = await h.call('session/load', { sessionId, cwd: 'C:\\work' })
  assert.deepEqual(back.result, { modes: [], models: [] })
  const miss = await h.call('session/load', { sessionId: 'nope' })
  assert.equal(miss.error.code, -32002)
}

// 6. cancel：中断这轮，回 cancelled
{
  const h = harness({ delayMs: 3000 })
  const { result } = await h.call('session/new', { cwd: 'C:\\work' })
  const sessionId = result.sessionId
  const id = 'cancel-me'
  h.server.onLine(JSON.stringify({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: '长活' }] } }))
  await new Promise(r => setTimeout(r, 300))
  h.notify('session/cancel', { sessionId })
  await new Promise(r => setTimeout(r, 200))
  const done = h.out.find(m => m.id === id)
  assert.equal(done.result.stopReason, 'cancelled')
}

// 7. 未知方法、未知会话、空提示
{
  const h = harness()
  assert.equal((await h.call('nope/method', {})).error.code, -32601)
  assert.equal((await h.call('session/prompt', { sessionId: 'ghost', prompt: [] })).error.code, -32002)
  const { result } = await h.call('session/new', { cwd: 'C:\\work' })
  const empty = await new Promise(resolve => {
    const id = 'empty'
    h.server.onLine(JSON.stringify({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId: result.sessionId, prompt: [] } }))
    const timer = setInterval(() => { const d = h.out.find(m => m.id === id); if (d) { clearInterval(timer); resolve(d) } }, 10)
  })
  assert.equal(empty.result.stopReason, 'end_turn')
  assert.equal(h.chat.state.prompts.length, 0, '空提示不该惊动 GUI')
}

// 8. stdio 组装：半行、粘包都要能切开
{
  const input = new PassThrough()
  const output = new PassThrough()
  const got = []
  output.on('data', d => got.push(d.toString()))
  serveAcp({ input, output, chat: fakeChat(), sessions, log: () => {} })
  input.write('{"jsonrpc":"2.0","id":1,"method":"initi')
  input.write('alize","params":{"protocolVersion":1}}\n{"jsonrpc":"2.0","id":2,"method":"session/new","params":{}}\n')
  await new Promise(r => setTimeout(r, 60))
  const lines = got.join('').trim().split('\n').map(l => JSON.parse(l))
  assert.equal(lines.length, 2)
  assert.equal(lines[0].result.agentInfo.name, 'WorkBuddy GUI')
}

// 9. 纯函数
assert.deepEqual(chunkText('abcdef', 2), ['ab', 'cd', 'ef'])
assert.deepEqual(chunkText(''), [])
assert.equal(promptTextOf([{ type: 'text', text: '甲' }, { type: 'image', data: 'xx' }, { type: 'text', text: '乙' }]), '甲\n乙')

// 10. GUI 报错：错误码要能带出去（ds-bot 会把 message 显示给用户）
{
  const h = harness({ fail: 'APPROVAL_STUCK' })
  const { result } = await h.call('session/new', { cwd: 'C:\\work' })
  const err = await new Promise(resolve => {
    const id = 'boom'
    h.server.onLine(JSON.stringify({ jsonrpc: '2.0', id, method: 'session/prompt', params: { sessionId: result.sessionId, prompt: [{ type: 'text', text: 'x' }] } }))
    const timer = setInterval(() => { const d = h.out.find(m => m.id === id); if (d) { clearInterval(timer); resolve(d) } }, 10)
  })
  assert.ok(err.error, '失败应回 error 而不是假装成功')
  assert.match(err.error.message, /弹窗|APPROVAL|gui/i)
}

// 11. 模型协商：session/new 报 models，set_model 记住，投递前切
{
  const models = [
    { modelId: 'hy4-flash', name: 'Hy4 flash' },
    { modelId: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash' },
  ]
  const h = harness({ models, model: 'Hy4 flash' })
  const created = await h.call('session/new', { cwd: 'C:\\work' })
  const { sessionId } = created.result
  assert.equal(created.result.models.currentModelId, 'hy4-flash', '当前模型要能对上 GUI 实况')
  assert.equal(created.result.models.availableModels.length, 2)

  // 「CLI 默认」= 交回 GUI 自己的选择，不能报错
  const def = await h.call('session/set_model', { sessionId, modelId: 'default' })
  assert.deepEqual(def.result, {})
  // 缓存过期导致的未知 id：容忍，按 GUI 当前模型继续（不把这一轮打挂）
  const bad = await h.call('session/set_model', { sessionId, modelId: 'nope' })
  assert.deepEqual(bad.result, {})
  h.server.onLine(JSON.stringify({ jsonrpc: '2.0', id: 'p0', method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: '默认' }] } }))
  await new Promise(r => setTimeout(r, 60))
  assert.equal(h.chat.state.ensureCalls.length, 0, '选 default/未知后不该再强制切模型')

  // 再选一个别的
  await h.call('session/set_model', { sessionId, modelId: 'deepseek-v4.1-flash' })
  h.server.onLine(JSON.stringify({ jsonrpc: '2.0', id: 'p1', method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: '你好' }] } }))
  await new Promise(r => setTimeout(r, 60))
  assert.deepEqual(h.chat.state.ensureCalls, ['DeepSeek-V4.1-Flash'], '投递前应切到 Bot 选的模型')
  assert.equal(h.chat.state.model, 'DeepSeek-V4.1-Flash')

  // 已经在目标模型上就不该乱点（ensureModel 幂等由驱动保证，这里只验证调用次数）
  h.server.onLine(JSON.stringify({ jsonrpc: '2.0', id: 'p2', method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: '再来' }] } }))
  await new Promise(r => setTimeout(r, 60))
  assert.equal(h.chat.state.ensureCalls.length, 2)
}

console.log('ACP 服务端：握手、会话新建/恢复、流式回字、多会话隔离、取消、未知方法、stdio 切包、错误外传、模型协商——全通过。')
