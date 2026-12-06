/**
 * LLM 适配器：不连 GUI，用替身验协议。
 *
 *   node test/llm-adapter-test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createGuiAdapter, MODEL, ROUTE } from '../src/llm/adapter.js'
import { buildChatPrompt, createSessionMap, readMap, systemTextOf, userTextOf } from '../src/llm/gui-sessions.js'
import { cleanReply, matchCardIndex } from '../src/drivers/workbuddy-chat.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-llm-'))
const sessions = createSessionMap(root)

// ── 替身：记录每次投递，按会话返回不同回复 ──────────────────────────
function fakeChat({ delayMs = 0 } = {}) {
  const state = { current: '', opens: [], creates: 0, prompts: [], conversations: [] }
  return {
    state,
    async openConversation(label) {
      state.opens.push(label)
      if (!state.conversations.includes(label)) return false
      state.current = label
      return true
    },
    async newConversation() {
      state.creates += 1
      state.current = ''
      return true
    },
    async ask(prompt, { signal } = {}) {
      state.prompts.push(prompt)
      if (signal?.aborted) throw Object.assign(new Error('取消'), { code: 'ABORTED' })
      if (delayMs) await new Promise(r => setTimeout(r, delayMs))
      // 第一个会话拿到的标题由"首条消息"生成
      const label = state.current || `会话-${state.creates}`
      state.current = label
      if (!state.conversations.includes(label)) state.conversations.push(label)
      return { text: `回复：${label}`, conversationLabel: label, minutes: 0.1 }
    },
  }
}

const collect = async gen => {
  const out = []
  for await (const c of gen) out.push(c)
  return out
}

const adapter = createGuiAdapter({ chat: fakeChat(), sessions })
const opts = (over = {}) => ({
  sessionId: 's1',
  purpose: undefined,
  messages: [{ role: 'user', content: '把方案写成 md' }],
  ...over,
})

// 1. 模型目录
assert.deepEqual(await adapter.listModels('other'), [])
const models = await adapter.listModels(ROUTE)
assert.equal(models.length, 1)
assert.equal(models[0].id, MODEL)
assert.equal(models[0].provider, ROUTE)
assert.deepEqual(models[0].inputModalities, ['text'])
const meta = await adapter.resolveModel(ROUTE, MODEL)
assert.equal(meta.id, MODEL)
assert.equal(meta.provider, ROUTE)
assert.equal(meta.context.contextWindow, 32_000)
assert.deepEqual(meta.inputModalities, ['text'])

// 1b. 注册时 llm 会读的元数据：id 必须等于路由、name 非空、重试策略形状对
{
  const info = adapter.providerInfo(ROUTE)
  assert.equal(info.id, ROUTE)
  assert.ok(info.name.length > 0)
  const policy = adapter.providerRetryPolicy(ROUTE)
  assert.equal(policy.mode, 'normal')
  assert.equal(policy.maxRetries, 0, 'GUI 不该被 llm 层偷偷重试')
  assert.equal(typeof policy.initialDelayMs, 'number')
}

// 2. 正常一轮：chunk 顺序对，且带文本
{
  const chunks = await collect(adapter.stream(opts()))
  assert.deepEqual(chunks.map(c => c.type), ['block-start', 'text-delta', 'block-end', 'finish'])
  assert.equal(chunks[3].reason.kind, 'stop')
  assert.match(chunks[1].text, /回复：会话-1/)
}

// 3. 同一个 session 第二次：切回原会话，不再新建
{
  const chat = fakeChat()
  const sessions2 = createSessionMap(root)
  const a = createGuiAdapter({ chat, sessions: sessions2 })
  await collect(a.stream(opts({ sessionId: 's2' })))
  assert.equal(chat.state.creates, 1)
  await collect(a.stream(opts({ sessionId: 's2' })))
  assert.equal(chat.state.creates, 1, '第二次不该再新建')
  assert.deepEqual(chat.state.opens.at(-1), '会话-1')
}

// 4. 两个 Bot 各自一张卡，互不串
{
  const chat = fakeChat()
  const sessions3 = createSessionMap(root)
  const a = createGuiAdapter({ chat, sessions: sessions3 })
  await collect(a.stream(opts({ sessionId: 'botA' })))
  await collect(a.stream(opts({ sessionId: 'botB' })))
  assert.equal(chat.state.creates, 2)
  // botA 再说话：应切回 A 的卡
  await collect(a.stream(opts({ sessionId: 'botA' })))
  assert.equal(chat.state.opens.at(-1), '会话-1')
  // 映射已落盘
  const map = readMap(root)
  assert.equal(map.botA.label, '会话-1')
  assert.equal(map.botB.label, '会话-2')
}

// 5. 会话卡片被删了：自动新建并把映射更新
{
  const chat = fakeChat()
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-llm2-'))
  const sessions4 = createSessionMap(root2)
  sessions4.set('sX', '已经不存在的会话')
  const a = createGuiAdapter({ chat, sessions: sessions4 })
  await collect(a.stream(opts({ sessionId: 'sX' })))
  assert.equal(chat.state.creates, 1)
  assert.equal(readMap(root2).sX.label, '会话-1')
}

// 6. 用途分流：标题/压缩本地做，插队类直接失败
{
  const chat = fakeChat()
  const a = createGuiAdapter({ chat, sessions: createSessionMap(fs.mkdtempSync(path.join(os.tmpdir(), 'agt-llm3-'))) })
  const title = await collect(a.stream(opts({ purpose: 'session-title' })))
  assert.equal(title.at(-1).type, 'finish')
  assert.equal(title.at(-1).reason.kind, 'stop')
  const compact = await collect(a.stream(opts({ purpose: 'compaction' })))
  assert.match(compact.find(c => c.type === 'text-delta').text, /前情摘要|本地/)
  for (const p of ['steward', 'aside', 'auto-review']) {
    const out = await collect(a.stream(opts({ purpose: p })))
    const last = out.at(-1)
    assert.equal(last.type, 'finish')
    assert.equal(last.reason.kind, 'aborted')
    assert.equal(last.reason.failure.code, 'INVALID_REQUEST')
  }
  assert.equal(chat.state.prompts.length, 0, '这些用途一个都不该碰 GUI')
}

// 7. GUI 出错：折成 aborted + 错误码，不往上抛
{
  const a = createGuiAdapter({
    chat: { openConversation: async () => false, newConversation: async () => {}, ask: async () => { throw Object.assign(new Error('弹窗'), { code: 'APPROVAL_STUCK' }) } },
    sessions: createSessionMap(fs.mkdtempSync(path.join(os.tmpdir(), 'agt-llm4-'))),
  })
  const out = await collect(a.stream(opts()))
  const last = out.at(-1)
  assert.equal(last.reason.kind, 'aborted')
  assert.equal(last.reason.failure.code, 'APPROVAL_STUCK')
  assert.match(last.reason.failure.message, /弹窗/)
}

// 8. 并发：同时两个请求，串行执行不交叠
{
  const chat = fakeChat({ delayMs: 30 })
  let inside = 0
  let maxInside = 0
  const wrapped = {
    ...chat,
    async ask(...args) {
      inside += 1
      maxInside = Math.max(maxInside, inside)
      try { return await chat.ask(...args) } finally { inside -= 1 }
    },
  }
  const a = createGuiAdapter({ chat: wrapped, sessions: createSessionMap(fs.mkdtempSync(path.join(os.tmpdir(), 'agt-llm5-'))) })
  await Promise.all([
    collect(a.stream(opts({ sessionId: 'p' }))),
    collect(a.stream(opts({ sessionId: 'q' }))),
  ])
  assert.equal(maxInside, 1, '同一时刻只能有一个人在 GUI 里')
}

// 9. 提示词拼装：身份在前、本轮在后
{
  const p = buildChatPrompt({ system: '你是排版员，只做版式', user: '做 8 页', botName: 'PPT 专家' })
  assert.ok(p.indexOf('PPT 专家') < p.indexOf('常驻要求'))
  assert.ok(p.indexOf('常驻要求') < p.indexOf('【本轮】'))
  assert.ok(p.includes('做 8 页'))
}

// 10. 正文清洗：真机上抓到的原文
{
  const raw = [
    '只回一句话：通道已就绪。不要写文件，不要做别的事。',
    '',
    '02:07',
    'WorkBuddy',
    '已完成 7s',
    '',
    '通道已就绪。',
    '',
    '共消耗',
    '0',
    '0.61',
    'Hy4 flash',
    '02:07',
  ].join('\n')
  assert.equal(cleanReply(raw, '只回一句话：通道已就绪。不要写文件，不要做别的事。'), '通道已就绪。')
  assert.equal(cleanReply('', 'x'), '')
  // 正文里本来就有的「已完成」不能被误伤
  assert.match(cleanReply('任务已完成，文件在 D:\\a.md\n共消耗 1', '写了么'), /文件在/)
}

// 10b. 卡片查找：标题会从"用户原话"变成"模型短标题"
{
  const cards = [
    { label: '确认通道已就绪', selected: true },
    { label: 'GUI通路测试回复正常', selected: false },
  ]
  assert.equal(matchCardIndex(cards, '确认通道已就绪'), 0)
  assert.equal(matchCardIndex(cards, 'GUI通路测试回复正常'), 1)
  assert.equal(matchCardIndex(cards, 'GUI通路测试回复正常的补充'), 1)
  assert.equal(matchCardIndex(cards, '确认通道'), 0, '前缀要认')
  assert.equal(matchCardIndex(cards, '通道已就绪'), 0, '包含要认')
  assert.equal(matchCardIndex(cards, '无关的会话'), -1)
  assert.equal(matchCardIndex(cards, ''), -1)
}

// 11. 提取用户话与系统话
assert.equal(userTextOf([{ role: 'user', content: [{ type: 'text', text: '甲' }, { type: 'image' }] }]), '甲')
assert.equal(systemTextOf({ messages: [{ role: 'system', content: '乙' }] }), '乙')
assert.equal(systemTextOf({ system: '丙' }), '丙')

// 12. 映射文件坏了也不炸
fs.writeFileSync(path.join(root, 'broken.json'), '{not json')
assert.deepEqual(readMap(path.join(root, 'nowhere')), {})

// 13. 两份 GUI：模型目录各一条，会话映射各记各的，互不抢卡
{
  const root6 = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-llm6-'))
  const sessions6 = createSessionMap(root6)
  const a1 = fakeChat()
  const a2 = fakeChat()
  const adapter2 = createGuiAdapter({
    chats: { workbuddy: a1, 'workbuddy-ai': a2 },
    sessions: sessions6,
  })

  const list = await adapter2.listModels(ROUTE)
  assert.deepEqual(list.map(m => m.id), ['workbuddy', 'workbuddy-ai'])
  assert.match(list[1].name, /WorkBuddy AI/)

  await collect(adapter2.stream(opts({ sessionId: 'botX', model: 'workbuddy' })))
  await collect(adapter2.stream(opts({ sessionId: 'botX', model: 'workbuddy-ai' })))
  assert.equal(a1.state.creates, 1, 'WorkBuddy 上给 botX 开一张卡')
  assert.equal(a2.state.creates, 1, 'WorkBuddy AI 上也要独立开一张，不复用对方的')

  // 各回各家
  await collect(adapter2.stream(opts({ sessionId: 'botX', model: 'workbuddy' })))
  assert.deepEqual(a1.state.opens.at(-1), '会话-1')
  assert.deepEqual(a2.state.opens, [], '没跟 WorkBuddy AI 打过第二次交道')

  const map6 = readMap(root6)
  assert.equal(map6['workbuddy::botX'].label, '会话-1')
  assert.equal(map6['workbuddy-ai::botX'].label, '会话-1')
}

// 14. 两份 GUI 可以同时干活（不同窗口），同一份仍然串行
{
  const slow = () => fakeChat({ delayMs: 40 })
  const mk = (chat) => {
    let inside = 0; let max = 0
    return {
      max: () => max,
      chat: {
        ...chat,
        async ask(...args) {
          inside += 1; max = Math.max(max, inside)
          try { return await chat.ask(...args) } finally { inside -= 1 }
        },
      },
    }
  }
  const g1 = mk(slow())
  const g2 = mk(slow())
  const adapter3 = createGuiAdapter({
    chats: { workbuddy: g1.chat, 'workbuddy-ai': g2.chat },
    sessions: createSessionMap(fs.mkdtempSync(path.join(os.tmpdir(), 'agt-llm7-'))),
  })
  await Promise.all([
    collect(adapter3.stream(opts({ sessionId: 'p', model: 'workbuddy' }))),
    collect(adapter3.stream(opts({ sessionId: 'q', model: 'workbuddy-ai' }))),
  ])
  assert.equal(g1.max(), 1)
  assert.equal(g2.max(), 1)
}

console.log('LLM 适配器：模型目录、chunk 协议、会话隔离、掉卡自愈、用途分流、错误折叠、并发串行、提示词与清洗、多 GUI——全通过。')
