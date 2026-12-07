/**
 * 授权弹窗 → Bot 审批 → 点回 GUI 的整条链路。
 *
 * 这里不连真 GUI：造一个假页面（evaluate 返回模拟弹窗、send 记录点击），
 * 客户端那一头按 ds-bot acp.js 的真实报文形状回包，验证
 *   ① agent 会主动发 session/request_permission
 *   ② 用户选「允许」时点的是允许那颗按钮
 *   ③ 用户取消/不答时点的是拒绝，且不会无限挂着
 */
import assert from 'node:assert'
import { createAcpServer } from '../src/acp/server.js'
import { startApprovalWatch, probeApproval, approvalBusy } from '../src/drivers/approval.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

const POPUP = {
  text: '允许访问文件夹 C:\\work ？该操作会读写其中的文件。',
  options: [
    { optionId: 'o0', label: '允许一次', kind: 'allow_once', x: 100, y: 200 },
    { optionId: 'o1', label: '始终允许', kind: 'allow_always', x: 200, y: 200 },
    { optionId: 'o2', label: '拒绝', kind: 'reject', x: 300, y: 200 },
  ],
}

/** 假 GUI 页面：弹窗出现一次，点掉就消失 */
function makePage() {
  const page = {
    popups: 0,
    clicked: [],
    async evaluate(script) {
      // 只认探测脚本（里面有 APPROVE_WORDS 标记）
      if (!/APPROVE_WORDS/.test(script)) return null
      return page.popups ? POPUP : null
    },
    async send(method, params) {
      if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') {
        page.clicked.push({ x: params.x, y: params.y })
        page.popups = 0
      }
    },
  }
  return page
}

/** 假驱动：ask 期间弹一次框，等监视线程把它点掉 */
function makeGui(page) {
  const gui = {
    name: 'TestGUI',
    replyTimeoutMs: 20_000,
    async ready() {},
    read: async () => ({}),
    raw: async () => page,
    async newConversation() { return true },
    async openConversation() { return true },
    async ask(prompt, options = {}) {
      page.popups = 1
      // 工厂层负责起监视线程，这里等价地起一个（与 chat-factory 同一实现）
      const watcher = options.onApproval
        ? startApprovalWatch(gui, options.onApproval, { intervalMs: 200 })
        : null
      try {
        const deadline = Date.now() + 8_000
        while (Date.now() < deadline && !page.clicked.length) await sleep(80)
      } finally {
        watcher?.stop()
        page.popups = 0
      }
      return { text: '已按授权结果继续', conversationLabel: '卡1' }
    },
  }
  return gui
}

/** 跑一轮：返回这一轮收到的权限请求，和最终点掉的坐标 */
async function runOnce(pick) {
  const page = makePage()
  const gui = makeGui(page)
  const out = []
  const store = new Map()
  const server = createAcpServer({
    chat: gui,
    sessions: {
      get: id => store.get(id),
      set: (id, label, cwd, bot) => store.set(id, { label, cwd, bot }),
      findByBot: () => '',
    },
    write: m => out.push(m),
    log: () => {},
    approvalTimeoutMs: 4_000,
    defaultCwd: 'C:/work',
  })
  const feed = m => server.onLine(JSON.stringify(m))

  feed({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } })
  feed({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: 'C:/work' } })

  const waitFor = async (pred, ms = 8_000) => {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      const hit = out.find(pred)
      if (hit) return hit
      await sleep(20)
    }
    return null
  }
  const created = await waitFor(m => m.id === 2)
  assert.ok(created?.result?.sessionId, 'session/new 应当返回 sessionId')
  const sessionId = created.result.sessionId

  feed({ jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: '请改一下配置' }] } })

  const perms = []
  let done = null
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline && !done) {
    while (out.length) {
      const m = out.shift()
      if (m.method === 'session/request_permission') {
        perms.push(m)
        const result = pick === null
          ? { outcome: { outcome: 'cancelled' } }
          : { outcome: { outcome: 'selected', optionId: pick } }
        feed({ jsonrpc: '2.0', id: m.id, result })
        continue
      }
      if (m.id === 3) done = m
    }
    await sleep(20)
  }
  assert.ok(done, 'session/prompt 应当在 15 秒内结束')
  return { perms, clicked: page.clicked, done, sessionId }
}

// ① 用户选「允许一次」
{
  const { perms, clicked, done } = await runOnce('o0')
  assert.equal(perms.length, 1, '应当发出一次 session/request_permission')
  const p = perms[0].params
  assert.ok(p.sessionId, '请求要带 sessionId')
  assert.equal(p.toolCall.kind, 'edit', '提到文件夹应当标成 edit')
  assert.ok(/文件夹/.test(p.toolCall.rawInput['弹窗']), '弹窗原文要带给 ds-bot 展示')
  assert.deepEqual(p.options.map(o => o.kind), ['allow_once', 'allow_always', 'reject'])
  assert.deepEqual(clicked, [{ x: 100, y: 200 }], '应当点「允许一次」那颗')
  assert.equal(done.result.stopReason, 'end_turn')
  console.log('① 允许一次 → 点了 o0，通过')
}

// ② 用户选「始终允许」
{
  const { clicked } = await runOnce('o1')
  assert.deepEqual(clicked, [{ x: 200, y: 200 }], '应当点「始终允许」那颗')
  console.log('② 始终允许 → 点了 o1，通过')
}

// ③ 用户拒绝
{
  const { clicked } = await runOnce('o2')
  assert.deepEqual(clicked, [{ x: 300, y: 200 }], '应当点「拒绝」那颗')
  console.log('③ 拒绝 → 点了 o2，通过')
}

// ④ 用户点了取消（ds-bot 回 cancelled）→ 兜底按拒绝
{
  const { clicked } = await runOnce(null)
  assert.deepEqual(clicked, [{ x: 300, y: 200 }], '没有答复时应当点拒绝，不能让 GUI 挂着')
  console.log('④ 取消 → 兜底点拒绝，通过')
}

// ⑤ 没有弹窗时什么都不做（不能误点）
{
  const page = makePage()
  const hits = []
  const watcher = startApprovalWatch(
    { raw: async () => page },
    async info => { hits.push(info); return null },
    { intervalMs: 100 },
  )
  await sleep(500)
  watcher.stop()
  assert.equal(hits.length, 0, '没有弹窗就不该上报')
  assert.equal(page.clicked.length, 0, '没有弹窗就不该点')
  console.log('⑤ 无弹窗不误报，通过')
}

// ⑥ 探测脚本本身：普通确认框（只有「确定/取消」没有审批词）不认
{
  const fake = {
    async evaluate(script) { return /APPROVE_WORDS/.test(script) ? null : undefined },
  }
  assert.equal(await probeApproval(fake), null)
  console.log('⑥ 探测无弹窗返回 null，通过')
}

// ⑦ approvalBusy：审批挂起期间为真，处理完回落
//    驱动的等待循环靠它判断"现在是在等人，不是答完了"
{
  const page = makePage()
  const watcher = startApprovalWatch(
    { raw: async () => page },
    async () => { await sleep(700); return null },
    { intervalMs: 100 },
  )
  page.popups = 1
  await sleep(400)
  assert.equal(approvalBusy(), true, '审批挂起期间应当为真')
  await sleep(1_400)
  assert.equal(approvalBusy(), false, '处理完之后应当回落，否则驱动会一直不判结束')
  watcher.stop()
  console.log('⑦ approvalBusy 起落正确，通过')
}

console.log('\n授权链路：7 组断言全通过。')
