/**
 * 商汤小浣熊（RaccoonWork，`C:\Program Files\@raccoonoffice-desktop`）的会话级驱动。
 *
 * 真机摸出来的桩（v1，Electron，CDP 9232）：
 *   页面     raccoon-desktop://shell/local-agent/（自定义协议，不是 file://）
 *   输入框   `.ProseMirror`（tiptap contenteditable，中间那块最宽的）
 *   发送     button[aria-label="发送"]，空了 disabled
 *   运行中   button[aria-label="停止回答"]
 *   消息     article.conversation-message；**助手那条里有 `.markdown-body`，用户那条没有**（两者的 class 完全一样）
 *   任务行   button.desktop-sidebar-task-link（左侧「最近」列表，文案即标题）
 *   新任务   button[aria-label="新建任务"]
 *   模型     button[aria-label="选择模型与推理强度"] → 弹 `.rt-PopoverContent`（只有当前模型 + 思考开关）
 *            → 再点里面那行模型名 → 才展开真正的模型列表（Raccoon-Work 默认 / DeepSeek-V4.1-Flash-1017 / GLM-5.3-Flash …）
 *   账号     button[aria-label="账户"]（右下角），积分在右上角
 *
 * 注意：它的模型列表**不带倍率**，只有名字，所以 note 取「默认 · 推荐模型集」这类标注，price 留空。
 * 另外点完发送后截图会卡（渲染忙），驱动里不要拿截图当探针。
 */
import { connectPage, waitForPort, until } from './cdp.js'
import { approvalBusy } from './approval.js'
import { showWindow } from './win-focus.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export const RACCOON_SELECTORS = {
  editor: '.ProseMirror',
  send: 'button[aria-label="发送"]',
  stop: 'button[aria-label="停止回答"]',
  newTask: 'button[aria-label="新建任务"]',
  model: 'button[aria-label="选择模型与推理强度"]',
  account: 'button[aria-label="账户"]',
  message: 'article.conversation-message',
  answer: '.markdown-body',
  taskItem: 'button.desktop-sidebar-task-link',
  popover: '.rt-PopoverContent',
}

const NOT_TASK = /^(任务|项目|新任务|新建任务|最近|暂无任务|查看全部任务|收起|展开)$/

const READ_RACCOON = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };
  const txt = el => (el.innerText || '').replace(/\\s+/g, ' ').trim();
  const NOT_TASK = ${NOT_TASK};

  const editors = [...document.querySelectorAll(${JSON.stringify(RACCOON_SELECTORS.editor)})].filter(vis)
    .filter(e => e.getBoundingClientRect().width > 300)
    .sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width);
  const editor = editors[0] || null;

  const send = [...document.querySelectorAll(${JSON.stringify(RACCOON_SELECTORS.send)})].filter(vis)[0] || null;
  const stop = [...document.querySelectorAll(${JSON.stringify(RACCOON_SELECTORS.stop)})].filter(vis)[0] || null;
  const newBtn = [...document.querySelectorAll(${JSON.stringify(RACCOON_SELECTORS.newTask)})].filter(vis)[0] || null;
  const modelBtn = [...document.querySelectorAll(${JSON.stringify(RACCOON_SELECTORS.model)})].filter(vis)[0] || null;
  const accountBtn = [...document.querySelectorAll(${JSON.stringify(RACCOON_SELECTORS.account)})].filter(vis)[0] || null;

  const articles = [...document.querySelectorAll(${JSON.stringify(RACCOON_SELECTORS.message)})].filter(vis);
  const bot = articles.filter(a => a.querySelector(${JSON.stringify(RACCOON_SELECTORS.answer)}));
  const usr = articles.filter(a => !a.querySelector(${JSON.stringify(RACCOON_SELECTORS.answer)}));

  const tasks = [...document.querySelectorAll(${JSON.stringify(RACCOON_SELECTORS.taskItem)})].filter(vis)
    .map(b => ({ label: txt(b).slice(0, 80), selected: /active|selected|current/i.test(String(b.className)) || b.getAttribute('aria-current') === 'true' }))
    .filter(t => t.label && !NOT_TASK.test(t.label));

  const modelRaw = modelBtn ? txt(modelBtn) : '';

  return {
    tasks,
    hasNew: !!newBtn,
    newBox: newBtn ? box(newBtn) : null,
    hasEditable: !!editor,
    editing: editor ? box(editor) : null,
    editorText: editor ? (editor.innerText || '').trim().slice(0, 200) : null,
    sendEnabled: !!(send && !send.disabled),
    sendBox: send ? box(send) : null,
    running: !!stop,
    turnCount: bot.length,
    userCount: usr.length,
    answer: bot.length ? ((bot[bot.length - 1].querySelector(${JSON.stringify(RACCOON_SELECTORS.answer)}).innerText) || '').trim() : '',
    model: modelRaw,
    hasAccount: !!accountBtn,
  };
})()`

/** 去掉「用时 4 秒」「创建文档/语音摘要」这类工具条 */
export function cleanRaccoonReply(text) {
  const lines = String(text ?? '').split('\n')
  const junk = [
    /^用时\s*\d+\s*秒?$/,
    /^用时\s*\d+\s*分/,
    /^\s*\d{1,2}:\d{2}\s*$/,
    /^(创建文档|语音摘要|创建定时任务|重新生成|复制|复制回复|复制消息|编辑消息|导出|分享会话|反馈此会话)$/,
    /^以上内容由人工智能生成合成$/,
    /^商汤小浣熊$/,
    /^你$/,
  ]
  return lines.filter(l => !junk.some(re => re.test(l.trim()))).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

export function matchTaskIndex(tasks, label) {
  const list = Array.isArray(tasks) ? tasks : []
  const want = String(label || '').trim()
  if (!want) return -1
  const i = list.findIndex(t => t.label === want)
  if (i >= 0) return i
  const head = (a, b) => { let n = 0; while (n < Math.min(a.length, b.length) && a[n] === b[n]) n += 1; return n }
  let best = -1
  let bestScore = -1
  list.forEach((t, idx) => {
    if (!t.label) return
    const c = head(t.label, want)
    if (c < 4 && !(t.label.includes(want) || want.includes(t.label))) return
    const score = c * 10 - Math.abs(t.label.length - want.length)
    if (score > bestScore) { bestScore = score; best = idx }
  })
  return best
}

export function createRaccoonChat(options = {}) {
  const cfg = {
    port: 9232,
    match: ['raccoon-desktop://'],
    stepMs: 900,
    replyTimeoutMs: 30 * 60_000,
    model: '',
    process: '商汤小浣熊',
    ...options,
  }
  let page = null

  const ensure = async () => {
    if (page) return page
    await waitForPort(cfg.port, 15_000).catch(() => null)
    page = await connectPage({ port: cfg.port, match: cfg.match })
    if (!page) throw Object.assign(new Error('找不到小浣熊的页面 target'), { code: 'NO_DRIVER' })
    return page
  }

  const read = async () => (await ensure()).evaluate(READ_RACCOON)
  const visible = async () => (await (await ensure()).evaluate('document.visibilityState')) === 'visible'

  async function ensureVisible() {
    if (await visible()) return true
    showWindow(cfg.process)
    if (await until(visible, { timeoutMs: 4_000, intervalMs: 400 })) return true
    showWindow(cfg.process, { activate: true })
    return until(visible, { timeoutMs: 4_000, intervalMs: 400 })
  }

  const clickBox = async (b) => {
    const p = await ensure()
    for (const type of ['mousePressed', 'mouseReleased']) {
      await p.send('Input.dispatchMouseEvent', { type, x: b.x, y: b.y, button: 'left', clickCount: 1 })
    }
  }

  const esc = async () => {
    const p = await ensure()
    for (const type of ['rawKeyDown', 'keyUp']) {
      await p.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' })
    }
  }

  async function newConversation() {
    const s0 = await read()
    if (!s0.hasNew) throw Object.assign(new Error('找不到「新建任务」按钮'), { code: 'GUI_TIMEOUT' })
    await clickBox(s0.newBox)
    await sleep(1500)
    return true
  }

  async function openConversation(label) {
    if (!label) return false
    const s0 = await read()
    const idx = matchTaskIndex(s0.tasks, label)
    if (idx < 0) return false
    if (s0.tasks[idx].selected) return true
    const box = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const el = [...document.querySelectorAll(${JSON.stringify(RACCOON_SELECTORS.taskItem)})].filter(vis)[${idx}];
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) return false
    await clickBox(box)
    await sleep(1800)
    return true
  }

  const currentModel = async () => (await read()).model

  /** 打开模型浮层：先点底部模型键，再点浮层里那行模型名，才出列表 */
  async function openModelMenu() {
    const s0 = await read()
    if (!s0.model) return false
    await esc()
    await sleep(300)
    const btn = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const b = [...document.querySelectorAll(${JSON.stringify(RACCOON_SELECTORS.model)})].filter(vis)[0];
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!btn) return false
    await clickBox(btn)
    const opened = await until(async () => !!(await (await ensure()).evaluate(`!![...document.querySelectorAll(${JSON.stringify(RACCOON_SELECTORS.popover)})].find(e => e.getBoundingClientRect().height > 20)`)), { timeoutMs: 3_000, intervalMs: 250 })
    if (!opened) return false

    // 浮层里那行「模型名 / 思考关闭」，点它才展开列表
    const row = await (await ensure()).evaluate(`(() => {
      const pop = [...document.querySelectorAll(${JSON.stringify(RACCOON_SELECTORS.popover)})].find(e => e.getBoundingClientRect().height > 20);
      if (!pop) return null;
      const b = [...pop.querySelectorAll('button')].filter(e => (e.innerText || '').trim() && e.getBoundingClientRect().height < 40)[0];
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!row) return false
    await clickBox(row)
    return until(async () => !!(await (await ensure()).evaluate(`!![...document.querySelectorAll(${JSON.stringify(RACCOON_SELECTORS.popover)})].find(e => e.getBoundingClientRect().height > 160)`)), { timeoutMs: 3_500, intervalMs: 250 })
  }

  const MENU_ITEMS = `(() => {
    const pop = [...document.querySelectorAll(${JSON.stringify(RACCOON_SELECTORS.popover)})].find(e => e.getBoundingClientRect().height > 160);
    if (!pop) return [];
    const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    return [...pop.querySelectorAll('button,[role="menuitem"],[role="option"]')].filter(vis)
      .filter(e => { const r = e.getBoundingClientRect(); return r.height >= 20 && r.height <= 60; })
      .map(e => ({ t: (e.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 40), x: Math.round(e.getBoundingClientRect().x + e.getBoundingClientRect().width / 2), y: Math.round(e.getBoundingClientRect().y + e.getBoundingClientRect().height / 2) }));
  })()`

  async function listModels() {
    await ensureVisible()
    if (!(await openModelMenu())) return []
    const items = await (await ensure()).evaluate(MENU_ITEMS)
    await esc()
    await sleep(300)
    return items
      .map(i => i.t)
      .filter(t => t && !/^(选择模型|添加自定义模型|思考关闭|思考开启)$/.test(t))
      .filter((t, i, a) => a.indexOf(t) === i)
      .map(raw => {
        const m = raw.match(/^(.*?)\s*(默认·?|默认|推荐模型集|推荐)·?\s*(.*)$/)
        const name = (m && m[1] ? m[1] : raw).trim()
        const note = raw.slice(name.length).replace(/^[\s·]+/, '').trim()
        return { name, note, price: '', raw }
      })
      .filter(m => m.name)
  }

  async function ensureModel(name = cfg.model) {
    if (!name) return true
    const cur = await currentModel()
    if (cur && (cur.includes(name) || name.includes(cur))) return true
    await ensureVisible()
    if (!(await openModelMenu())) return false
    const items = await (await ensure()).evaluate(MENU_ITEMS)
    const hit = items.find(i => i.t.startsWith(name)) || items.find(i => i.t.includes(name))
    if (!hit) { await esc(); return false }
    await clickBox({ x: hit.x, y: hit.y })
    return until(async () => (await currentModel()).includes(name), { timeoutMs: 6_000, intervalMs: 400 })
  }

  async function ask(prompt, { signal } = {}) {
    const t0 = Date.now()
    await ensureVisible()
    let s = await read()
    if (!s.hasEditable) {
      await newConversation()
      await sleep(800)
      s = await read()
    }
    if (s.running) {
      const idle = await until(async () => !(await read()).running, { timeoutMs: cfg.replyTimeoutMs, intervalMs: 1500 })
      if (!idle) throw Object.assign(new Error('小浣熊还在跑别的任务'), { code: 'CHANNEL_NOT_IDLE' })
      s = await read()
    }

    const baseTurns = s.turnCount
    const baseUsers = s.userCount
    const p = await ensure()

    let inserted = false
    for (let attempt = 0; attempt < 3 && !inserted; attempt += 1) {
      const cur = await read()
      if (!cur.editing) { await sleep(800); continue }
      await clickBox(cur.editing)
      await sleep(250)
      if (cur.editorText) {
        await p.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 65, modifiers: 2, key: 'a', code: 'KeyA' })
        await p.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 65, modifiers: 2, key: 'a', code: 'KeyA' })
        await p.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 8, key: 'Backspace', code: 'Backspace' })
        await p.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 8, key: 'Backspace', code: 'Backspace' })
        await sleep(200)
      }
      await p.send('Input.insertText', { text: prompt })
      inserted = await until(async () => (await read()).sendEnabled, { timeoutMs: 4_000, intervalMs: 250 })
    }
    if (!inserted) throw Object.assign(new Error('插入后「发送」仍不可点'), { code: 'GUI_TIMEOUT' })

    const s2 = await read()
    if (!s2.sendBox) throw Object.assign(new Error('发送按钮不可点'), { code: 'GUI_TIMEOUT' })
    await clickBox(s2.sendBox)

    // 只认"本轮新增的那条回答"。用户消息比回答先渲染，那一刻读到的 answer 还是
    // 上一轮的；旧写法 turnCount/userCount 任一变大就开始比文本，连续发消息时会把
    // 上一轮的答案当成这一轮的返回。所以先等新回答出现（fresh），再比文本稳定。
    let sawRunning = false
    let fresh = false
    let answer = ''
    let calm = 0
    const baseAnswer = s.answer || ''
    let deadline = Date.now() + cfg.replyTimeoutMs
    while (Date.now() < deadline) {
      if (signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' })
      await sleep(cfg.stepMs)
      // 授权弹窗挂着时 GUI 不亮"运行中"，不能当成答完；顺延 deadline 等于暂停计时
      if (approvalBusy()) { deadline += cfg.stepMs; calm = 0; continue }
      const cur = await read()
      const text = (cur.answer || '').trim()
      if (cur.running) sawRunning = true
      // 这一轮的新回答出现了：助手节点多了一条，或者文本已经不同于上一轮。
      // 只认 turnCount 是不够的 —— 有的界面在原节点里追加，永远不增加计数。
      if (!fresh) {
        if (cur.turnCount > baseTurns || (text && text !== baseAnswer)) {
          fresh = true
          answer = text
          calm = 0
        } else {
          continue
        }
      }
      // 文本稳定就算答完。界面的"运行中"状态偶尔不回落（停止按钮残留、状态滞后），
      // 所以跑着的时候给一个更长的静默窗口，不能一直等到 20 分钟超时。
      if (text && text === answer) {
        calm += 1
        if (calm >= (cur.running ? 20 : 2)) break
      } else {
        answer = text || answer
        calm = 0
      }
    }
    if (!fresh) throw Object.assign(new Error('商汤小浣熊没有产生新的回答（这条可能没发出去）'), { code: 'NO_NEW_REPLY' })

    const end = await read()
    return {
      text: cleanRaccoonReply(end.answer || answer) || '（小浣熊没有返回文字，可能只产出了文件）',
      conversationLabel: end.tasks.find(t => t.selected)?.label ?? end.tasks[0]?.label ?? '',
      minutes: (Date.now() - t0) / 60_000,
    }
  }

  /** 登录：有「账户」按钮且没落到登录墙 */
  async function loginStatus() {
    const s = await read()
    if (s.hasAccount) return { ok: true, signedIn: true, account: '', plan: '' }
    const wall = await (await ensure()).evaluate(`(() => /登录|注册|扫码/.test((document.body.innerText || '').slice(0, 2000)))()`)
    return { ok: true, signedIn: !wall, account: '', plan: '' }
  }

  return {
    read,
    raw: () => ensure(),
    newConversation,
    openConversation,
    conversations: async () => (await read()).tasks,
    /** 让上层 ACP 按这一轮的真实预算等，而不是写死 10 分钟 */
     replyTimeoutMs: cfg.replyTimeoutMs,
    ensureModel,
    currentModel,
    listModels,
    loginStatus,
    ask,
    close() { page?.close(); page = null },
  }
}
