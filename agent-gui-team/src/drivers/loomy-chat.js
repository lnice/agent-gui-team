/**
 * 讯飞 Loomy（iFlyTek，`C:\Program Files\Loomy`）的会话级驱动。
 *
 * 真机摸出来的桩（Loomy 2.0.0 / Electron，CDP 9231）：
 *   输入框   中间输入区里的 textarea（placeholder「想做什么？输入 / 使用技能」/「输入消息，…」，按"视口里最宽"取）
 *   发送     button[aria-label="发送"]，空了 disabled
 *   运行中   button[aria-label="停止生成"]
 *   助手回答 .message-item.assistant-message .message-body
 *   用户消息 .message-item.user-message
 *   轮次块   .message-row.execution-turn，里面写「开始处理 N 秒 / 已处理，用时 M 分 N 秒」和模型名
 *   任务行   button.sidebar-item.sidebar-task-item，标题在 .sidebar-task-title-text
 *   新任务   侧栏按钮「新任务」（Ctrl+K）
 *   模型     button[aria-label="选择当前模型"]，文案就是模型名（有时尾巴带账号号，如「DeepSeek V4.1 Flash 1017」）
 *   模型浮层  z-50 … bg-popover 那个 div，条目是 [role="menuitem"]，一行「名字 + 倍率（1.00x）」
 *   账号     左下角 button[aria-label="账号菜单"]
 *
 * 注意：它的模型菜单是「名字 + 倍率」，跟 WorkBuddy 一系同构，但名字是带空格的多个词
 * （「DeepSeek V4.1 Flash」），不能沿用 parseModelLabel 的「首个 token 当名字」。
 * 另外 Loomy 是做任务型的，一句话也可能跑一两分钟，超时给足。
 */
import { connectPage, waitForPort, until } from './cdp.js'
import { approvalBusy } from './approval.js'
import { showWindow } from './win-focus.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export const LOOMY_SELECTORS = {
  send: 'button[aria-label="发送"]',
  stop: 'button[aria-label="停止生成"]',
  model: 'button[aria-label="选择当前模型"]',
  account: 'button[aria-label="账号菜单"]',
  reply: '.message-item.assistant-message .message-body',
  user: '.message-item.user-message',
  taskItem: 'button.sidebar-item.sidebar-task-item',
  newTask: 'button.sidebar-new-task',
  taskTitle: '.sidebar-task-title-text',
  menu: 'z-50',
  menuItem: '[role="menuitem"]',
}

const NOT_TASK = /^(任务|项目|新任务|新建任务|Wow|限时免费|收起任务列表|收起项目列表|新建项目)$/

const READ_LOOMY = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };
  const txt = el => (el.innerText || '').replace(/\\s+/g, ' ').trim();
  const NOT_TASK = ${NOT_TASK};

  const editables = [...document.querySelectorAll('textarea,[contenteditable="true"]')].filter(vis)
    .filter(e => e.getBoundingClientRect().width > 300)
    .sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width);
  const editable = editables[0] || null;

  const send = document.querySelector(${JSON.stringify(LOOMY_SELECTORS.send)});
  const stop = document.querySelector(${JSON.stringify(LOOMY_SELECTORS.stop)});
  const modelBtn = [...document.querySelectorAll(${JSON.stringify(LOOMY_SELECTORS.model)})].filter(vis)[0] || null;
  const accountBtn = [...document.querySelectorAll(${JSON.stringify(LOOMY_SELECTORS.account)})].filter(vis)[0] || null;

  const newBtn = [...document.querySelectorAll(".sidebar-new-task")].filter(vis)[0]
    || [...document.querySelectorAll(".sidebar-item")].filter(vis).find(b => txt(b).startsWith('新任务') && b.getBoundingClientRect().height < 48)
    || null;

  const tasks = [...document.querySelectorAll(${JSON.stringify(LOOMY_SELECTORS.taskItem)})].filter(vis)
    .map(b => {
      const title = b.querySelector(${JSON.stringify(LOOMY_SELECTORS.taskTitle)});
      const label = txt(title || b).slice(0, 80);
      return { label, selected: /active|selected|current/i.test(String(b.className)) || b.getAttribute('aria-current') === 'true' };
    })
    .filter(t => t.label && !NOT_TASK.test(t.label));

  const replies = [...document.querySelectorAll(${JSON.stringify(LOOMY_SELECTORS.reply)})].filter(vis);
  const users = [...document.querySelectorAll(${JSON.stringify(LOOMY_SELECTORS.user)})].filter(vis);

  // 模型名尾巴可能带账号号（「DeepSeek V4.1 Flash 1017」），读的时候剥掉
  const modelRaw = modelBtn ? txt(modelBtn) : '';
  const modelName = modelRaw.replace(/\\s+\\d{3,}$/, '').trim();

  const body = document.body.innerText || '';
  const done = /已处理，用时/.test(body);

  return {
    tasks,
    hasNew: !!newBtn,
    newBox: newBtn ? box(newBtn) : null,
    hasEditable: !!editable,
    editing: editable ? box(editable) : null,
    editorText: editable ? (editable.value ?? editable.innerText ?? '').trim().slice(0, 200) : null,
    sendEnabled: !!(send && !send.disabled),
    sendBox: send ? box(send) : null,
    running: !!stop,
    turnCount: replies.length,
    answer: replies.length ? (replies[replies.length - 1].innerText || '').trim() : '',
    userCount: users.length,
    model: modelName,
    modelRaw,
    hasAccount: !!accountBtn,
    account: modelBtn ? ((txt(modelBtn).match(/\\s(\\d{3,})$/) || [])[1] || '') : '',
    done,
  };
})()`

/** 去掉「已处理，用时」「复制」「12/06 20:55」这类壳层文案 */
export function cleanLoomyReply(text) {
  const lines = String(text ?? '').split('\n')
  const junk = [
    /^已处理，用时/,
    /^开始处理/,
    /^\s*\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}\s*$/,
    /^\s*\d{1,2}:\d{2}\s*$/,
    /^(复制|复制消息|重新生成|点赞|不喜欢|分享|展开|收起)$/,
    /^约消耗\s*\d+\s*积分$/,
    /^(deepseek|spark|hy4|glm|qwen|seed|step|minimax|kimi)[\w.\- ]*$/i,
  ]
  return lines.filter(l => !junk.some(re => re.test(l.trim()))).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** 「DeepSeek V4.1 Flash / 推荐模型 / 2.00x」 → { name, note, price } */
export function parseLoomyModel(text) {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!raw) return { name: '', note: '', price: '', raw }
  const m = raw.match(/(\d+(?:\.\d+)?\s*[x×])\s*$/i)
  const price = m ? m[1].replace(/\s+/g, '').replace(/[×X]$/, 'x').toLowerCase() : ''
  let rest = (m ? raw.slice(0, m.index) : raw).trim()
  let note = ''
  const noteHit = rest.match(/(推荐模型|限时免费|限时1折|首发上线|新上线|夜间折扣|闲时折扣|上新)$/)
  if (noteHit) { note = noteHit[1]; rest = rest.slice(0, noteHit.index).trim() }
  return { name: rest, note, price, raw }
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

export function createLoomyChat(options = {}) {
  const cfg = {
    port: 9231,
    match: ['dist/index.html'],
    stepMs: 1200,
    // Loomy 一句话常跑 1–3 分钟，给足
    replyTimeoutMs: 30 * 60_000,
    model: '',
    process: 'Loomy',
    ...options,
  }
  let page = null

  const ensure = async () => {
    if (page) return page
    await waitForPort(cfg.port, 15_000).catch(() => null)
    page = await connectPage({ port: cfg.port, match: cfg.match })
    if (!page) throw Object.assign(new Error('找不到 Loomy 的页面 target'), { code: 'NO_DRIVER' })
    return page
  }

  const read = async () => (await ensure()).evaluate(READ_LOOMY)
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
    if (!s0.hasNew) throw Object.assign(new Error('找不到「新任务」按钮'), { code: 'GUI_TIMEOUT' })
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
      const txt = el => (el.innerText || '').replace(/\\s+/g, ' ').trim();
      const el = [...document.querySelectorAll(${JSON.stringify(LOOMY_SELECTORS.taskItem)})].filter(vis)[${idx}];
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

  const MENU = `[...document.querySelectorAll('div')].filter(e => /\\bz-50\\b/.test(String(e.className)) && /bg-popover/.test(String(e.className)) && (e.innerText || '').includes('添加模型'))[0] || null`

  async function openModelMenu() {
    const s0 = await read()
    if (!s0.model && !s0.hasAccount) return false
    const btn = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const b = [...document.querySelectorAll(${JSON.stringify(LOOMY_SELECTORS.model)})].filter(vis)[0];
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!btn) return false
    await clickBox(btn)
    const opened = await until(async () => !!(await (await ensure()).evaluate(`!!(${MENU})`)), { timeoutMs: 3_000, intervalMs: 250 })
    if (!opened) {
      // 点一下可能是"关"，再点一次
      await clickBox(btn)
      return until(async () => !!(await (await ensure()).evaluate(`!!(${MENU})`)), { timeoutMs: 3_000, intervalMs: 250 })
    }
    return true
  }

  async function listModels() {
    await ensureVisible()
    if (!(await openModelMenu())) return []
    const items = await (await ensure()).evaluate(`(() => {
      const menu = ${MENU};
      if (!menu) return [];
      return [...menu.querySelectorAll(${JSON.stringify(LOOMY_SELECTORS.menuItem)})]
        .map(e => (e.innerText || '').replace(/\\s+/g, ' ').trim())
        .filter(Boolean)
        .filter((t, i, a) => a.indexOf(t) === i);
    })()`)
    await esc()
    await sleep(300)
    return items
      .filter(t => !/^自动$|^添加模型$/.test(t))
      .map(parseLoomyModel)
      .filter(m => m.name)
  }

  async function ensureModel(name = cfg.model) {
    if (!name) return true
    const cur = await currentModel()
    if (cur && (cur.includes(name) || name.includes(cur))) return true
    await ensureVisible()
    if (!(await openModelMenu())) return false
    const box = await (await ensure()).evaluate(`(() => {
      const menu = ${MENU};
      if (!menu) return null;
      const name = ${JSON.stringify(name)};
      const hits = [...menu.querySelectorAll(${JSON.stringify(LOOMY_SELECTORS.menuItem)})]
        .filter(e => ((e.innerText || '').replace(/\\s+/g, ' ').trim()).startsWith(name))
        .sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
      const el = hits[0];
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) { await esc(); return false }
    await clickBox(box)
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
      if (!idle) throw Object.assign(new Error('Loomy 还在跑别的任务'), { code: 'CHANNEL_NOT_IDLE' })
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
    await sleep(900)

    // Loomy 的发送键偶尔点不上（新任务页刚切过去时按钮才挂载），
    // 那就退回键盘回车 —— 它本来就支持回车直发。
    let sent = false
    for (let attempt = 0; attempt < 3 && !sent; attempt += 1) {
      const cur = await read()
      if (cur.running || !cur.editorText) { sent = true; break }
      await clickBox(cur.sendBox || s2.sendBox)
      await sleep(700)
      const again = await read()
      if (again.running || !again.editorText) { sent = true; break }
      await p.send('Input.dispatchKeyEvent', { type: 'keyDown', windowsVirtualKeyCode: 13, key: 'Enter', code: 'Enter', text: '\r' })
      await p.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 13, key: 'Enter', code: 'Enter' })
      await sleep(900)
      const third = await read()
      sent = third.running || !third.editorText
    }
    if (!sent) throw Object.assign(new Error('点了「发送」也没发出去，输入框里还留着字'), { code: 'GUI_TIMEOUT' })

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
    if (!fresh) throw Object.assign(new Error('Loomy 没有产生新的回答（这条可能没发出去）'), { code: 'NO_NEW_REPLY' })

    const end = await read()
    return {
      text: cleanLoomyReply(end.answer || answer) || '（Loomy 没有返回文字，可能只产出了文件）',
      conversationLabel: end.tasks.find(t => t.selected)?.label ?? end.tasks[0]?.label ?? '',
      minutes: (Date.now() - t0) / 60_000,
    }
  }

  /** 登录：有「账号菜单」且没落到登录墙，就算已登录 */
  async function loginStatus() {
    const s = await read()
    if (!s.hasAccount) {
      const wall = await (await ensure()).evaluate(`(() => /登录\\/注册|扫码登录|手机号登录|请先登录/.test(document.body.innerText || ''))()`)
      return { ok: true, signedIn: !wall, account: '', plan: '' }
    }
    return { ok: true, signedIn: true, account: s.account, plan: '' }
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
