/**
 * MiniMax Code（Electron，Chromium 148，CDP 9234）的会话级驱动。
 *
 * 页面是 app://./archon（本地 SPA），不是网页版，所以整套选择器走它自己的 data-testid：
 *   输入框   div[data-testid="message-textarea"]（tiptap / ProseMirror，不是 textarea）
 *   发送     button[data-testid="send-button"]，空闲时 aria-label="发送消息"，运行中这个按钮不挂 aria-label
 *   消息     div[data-testid="message-item"]，用户侧 [data-testid="user-message-text"]，
 *            助手正文 .matrix-markdown.message-content（同一个 item 里还混着「共执行 3 秒 / 134 token/s」
 *            这类状态行和「思考过程」折叠块，只认 markdown 正文那一层）
 *   任务行  侧栏 button.mavis-sidebar-item，标题取 innerText
 *   新任务   button[aria-label="新建任务"]
 *   模型     button[data-testid="model-menu-card-header"]，点开是 [data-testid="model-menu-card-models"]
 *            里的 .mavis-menu-item（实测 M4 / M3.1-Flash / M3，没有倍率）
 *   账号     左下角 [data-testid="sidebar-user-menu-trigger"]（如「MiniMax931095」）
 *
 * 判运行中：发送键不再报「发送消息」，或最后一条回答里还挂着「思考中 / 完善中…」。
 * 判完成：最后一条助手正文稳定、item 上出现时间戳（22:51），且没有「完善中」。
 */
import { connectPage, waitForPort, until } from './cdp.js'
import { approvalBusy } from './approval.js'
import { blockerAt, blockedMessage } from './overlay.js'
import { showWindow } from './win-focus.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export const MINIMAX_SELECTORS = {
  editor: '[data-testid="message-textarea"]',
  send: '[data-testid="send-button"]',
  newTask: 'button[aria-label="新建任务"]',
  item: '[data-testid="message-item"]',
  replyBody: '.matrix-markdown.message-content',
  user: '[data-testid="user-message-text"]',
  taskItem: 'button.mavis-sidebar-item',
  modelTrigger: '[data-testid="model-menu-card-header"]',
  modelCardTrigger: '[data-testid="model-selector-trigger"]',
  modelList: '[data-testid="model-menu-card-models"]',
  modelItem: '[data-testid="model-menu-card-models"] .mavis-menu-item',
  account: '[data-testid="sidebar-user-menu-trigger"]',
}

const READ_MM = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };
  const timeRe = /(^|\\s)\\d{1,2}:\\d{2}(\\s|$)/;

  const editable = [...document.querySelectorAll(${JSON.stringify(MINIMAX_SELECTORS.editor)})].filter(vis)[0] || null;
  const sendBtn = [...document.querySelectorAll(${JSON.stringify(MINIMAX_SELECTORS.send)})].filter(vis)[0] || null;
  const newBtn = [...document.querySelectorAll(${JSON.stringify(MINIMAX_SELECTORS.newTask)})].filter(vis)[0] || null;

  const items = [...document.querySelectorAll(${JSON.stringify(MINIMAX_SELECTORS.item)})].filter(vis);
  const assistants = items.filter(it => it.querySelector(${JSON.stringify(MINIMAX_SELECTORS.replyBody)}));
  const users = [...document.querySelectorAll(${JSON.stringify(MINIMAX_SELECTORS.user)})].filter(vis);

  const last = assistants[assistants.length - 1] || null;
  const body = last ? last.querySelector(${JSON.stringify(MINIMAX_SELECTORS.replyBody)}) : null;
  const lastText = last ? (last.innerText || '') : '';
  const pendingTrace = /思考中|处理中|统筹中|完善中|正在生成|生成中/.test(lastText);
  const finished = !!(last && timeRe.test(lastText.replace(/\\n/g, ' ')) && !pendingTrace);

  const trigger = [...document.querySelectorAll(${JSON.stringify(MINIMAX_SELECTORS.modelTrigger)})].filter(vis)[0] || null;
  const modelLabel = document.querySelector('[data-composer-model-label]');
  const modelAl = document.querySelector('[data-testid="model-selector-trigger"]');
  let model = '';
  if (modelAl) {
    const a = modelAl.getAttribute('aria-label') || '';
    const parts = a.split('·').map(s => s.trim()).filter(Boolean);
    if (parts.length >= 2) model = parts[1];
  }
  if (!model && modelLabel) model = (modelLabel.innerText || '').trim();
  if (!model && trigger) model = ((trigger.innerText || '').split('\\n').map(s => s.trim()).filter(Boolean)[0] || '');

  const accountEl = [...document.querySelectorAll(${JSON.stringify(MINIMAX_SELECTORS.account)})].filter(vis)[0] || null;
  const tasks = [...document.querySelectorAll(${JSON.stringify(MINIMAX_SELECTORS.taskItem)})]
    .filter(vis)
    .map(el => {
      const label = ((el.innerText || '').split('\\n').map(s => s.trim()).filter(Boolean)[0] || '').slice(0, 80);
      return { label, selected: /selected|active|bg-bg_interaction/i.test(String(el.className)) };
    })
    .filter(t => t.label);

  const sendAl = sendBtn ? (sendBtn.getAttribute('aria-label') || '') : '';

  return {
    tasks,
    hasNew: !!newBtn,
    newBox: newBtn ? box(newBtn) : null,
    hasEditable: !!editable,
    editing: editable ? box(editable) : null,
    editorText: editable ? (editable.innerText || '').trim().slice(0, 200) : null,
    running: !editable ? false : (!sendBtn || sendAl !== '发送消息' || pendingTrace),
    sendEnabled: !!(sendBtn && !sendBtn.disabled && sendAl === '发送消息' && !pendingTrace),
    sendBox: sendBtn && sendAl === '发送消息' ? box(sendBtn) : null,
    finished,
    turnCount: assistants.length,
    userCount: users.length,
    answer: body ? (body.innerText || '').trim() : '',
    model,
    account: accountEl ? (accountEl.innerText || '').replace(/\\s+/g, ' ').trim() : '',
    modelMenuOpen: !!document.querySelector(${JSON.stringify(MINIMAX_SELECTORS.modelList)}),
  };
})()`

export function cleanMinimaxReply(text) {
  const junk = [
    /^共执行\s*\d+\s*秒/,
    /^已执行\s*\d+\s*秒/,
    /^输出速度[:：]?$/,
    /^\d+(\.\d+)?\s*token\/s$/,
    /^思考过程$/,
    /^内容由\s*AI\s*生成/,
    /^\s*\d{1,2}:\d{2}\s*$/,
    /^(复制|重新生成|点赞|不喜欢|分享|展开|收起)$/,
    /^完善中/,
  ]
  return String(text ?? '')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !junk.some(re => re.test(l)))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function matchTaskIndex(tasks, label) {
  const list = Array.isArray(tasks) ? tasks : []
  const want = String(label || '').trim()
  if (!want) return -1
  const exact = list.findIndex(t => t.label === want)
  if (exact >= 0) return exact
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

export function createMinimaxChat(options = {}) {
  const cfg = {
    port: 9234,
    match: ['app://./archon'],
    stepMs: 900,
    replyTimeoutMs: 20 * 60_000,
    model: '',
    process: 'MiniMax Code',
    ...options,
  }
  let page = null

  const ensure = async () => {
    if (page) return page
    await waitForPort(cfg.port, 15_000).catch(() => null)
    page = await connectPage({ port: cfg.port, match: cfg.match })
    if (!page) throw Object.assign(new Error('找不到 MiniMax Code 的页面 target'), { code: 'NO_DRIVER' })
    return page
  }

  const read = async () => (await ensure()).evaluate(READ_MM)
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
      const el = [...document.querySelectorAll(${JSON.stringify(MINIMAX_SELECTORS.taskItem)})].filter(vis)[${idx}];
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

  /** 展开模型列表：先点开「卡片」，再展开里面的模型组 */
  const menuOpen = async () => !!(await (await ensure()).evaluate(`(() => {
    const l = document.querySelector(${JSON.stringify(MINIMAX_SELECTORS.modelList)});
    return !!(l && (l.offsetWidth || l.offsetHeight || l.getClientRects().length));
  })()`))

  const boxOf = async (sel) => (await ensure()).evaluate(`(() => {
    const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const b = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(vis)[0];
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`)

  async function openModelMenu() {
    if (await menuOpen()) return true
    const expanded = async () => (await ensure()).evaluate(`(() => {
      const t = document.querySelector(${JSON.stringify(MINIMAX_SELECTORS.modelCardTrigger)});
      return !!t && t.getAttribute('aria-expanded') === 'true';
    })()`)
    // 第一步：卡片没开就点输入框上的模型键
    if (!(await expanded())) {
      const trigger = await boxOf(MINIMAX_SELECTORS.modelCardTrigger)
      if (!trigger) return false
      await clickBox(trigger)
      await until(expanded, { timeoutMs: 3_000, intervalMs: 250 })
    }
    if (await menuOpen()) return true
    // 第二步：卡片开了但模型组收着，点卡片头部展开
    const header = await boxOf(MINIMAX_SELECTORS.modelTrigger)
    if (!header) return false
    await clickBox(header)
    return until(menuOpen, { timeoutMs: 5_000, intervalMs: 250 })
  }

  /** 把模型浮层收干净：Escape 一次不够就再点一下模型键 */
  async function closeModelMenu() {
    await esc()
    await sleep(300)
    if (await menuOpen()) { await esc(); await sleep(300) }
    const expanded = await (await ensure()).evaluate(`(() => {
      const t = document.querySelector(${JSON.stringify(MINIMAX_SELECTORS.modelCardTrigger)});
      return !!t && t.getAttribute('aria-expanded') === 'true';
    })()`)
    if (expanded) {
      const trigger = await boxOf(MINIMAX_SELECTORS.modelCardTrigger)
      if (trigger) await clickBox(trigger)
      await sleep(300)
    }
  }

  const MENU_ROWS = `(() => {
    const d = document.querySelector(${JSON.stringify(MINIMAX_SELECTORS.modelList)});
    if (!d) return [];
    return [...d.querySelectorAll('.mavis-menu-item')]
      .map(e => (e.innerText || '').replace(/\\s+/g, ' ').trim())
      .filter(t => t && t.length < 40);
  })()`

  async function listModels() {
    await ensureVisible()
    if (!(await openModelMenu())) return []
    const items = await (await ensure()).evaluate(MENU_ROWS)
    await closeModelMenu()
    const seen = new Set()
    return items
      // 每个 item 的 innerText 会把 sr-only 的逐字朗读也带出来（「M4 M 4 升级」），只取第一个词
      .map(t => ({ name: String(t).split(/\s+/)[0].replace(/(升级|新|Beta)$/g, '').trim(), price: '' }))
      .filter(m => {
        if (!m.name || seen.has(m.name)) return false
        seen.add(m.name)
        return true
      })
  }

  async function ensureModel(name = cfg.model) {
    if (!name) return true
    const cur = await currentModel()
    // 精确比：M3 是 M3.1-Flash 的前缀，不能用 includes
    if (cur === name || cur.startsWith(`${name} `) || cur.startsWith(`${name}·`)) return true
    await ensureVisible()
    if (!(await openModelMenu())) return false
    const box = await (await ensure()).evaluate(`(() => {
      const d = document.querySelector(${JSON.stringify(MINIMAX_SELECTORS.modelList)});
      if (!d) return null;
      const name = ${JSON.stringify(name)};
      const hits = [...d.querySelectorAll('.mavis-menu-item')]
        .filter(e => ((e.innerText || '').replace(/\\s+/g, ' ').trim()).split(' ')[0] === name)
        .sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
      const el = hits[0];
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) { await closeModelMenu(); return false }
    await clickBox(box)
    const ok = await until(async () => {
      const now = await currentModel()
      return now === name || now.startsWith(`${name} `)
    }, { timeoutMs: 8_000, intervalMs: 400 })
    if (!ok) {
      await closeModelMenu()
      const now = await currentModel()
      return now === name || now.startsWith(`${name} `)
    }
    return true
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
      if (!idle) throw Object.assign(new Error('MiniMax Code 还在跑别的任务'), { code: 'CHANNEL_NOT_IDLE' })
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
    if (!inserted) throw Object.assign(new Error('插入后「发送消息」仍不可点'), { code: 'GUI_TIMEOUT' })

    const s2 = await read()
    if (!s2.sendBox) throw Object.assign(new Error('发送按钮不可点'), { code: 'GUI_TIMEOUT' })
    await clickBox(s2.sendBox)

    const sent = async () => {
      const cur = await read()
      return !cur.editorText || cur.turnCount > baseTurns || cur.userCount > baseUsers || cur.running
    }
    if (!(await until(sent, { timeoutMs: 6_000, intervalMs: 400 }))) {
      const again = await read()
      if (again.sendBox) await clickBox(again.sendBox)
      let ok = await until(sent, { timeoutMs: 4_000, intervalMs: 400 })
      if (!ok) {
        for (const type of ['rawKeyDown', 'keyUp']) {
          await p.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: 13, key: 'Enter', code: 'Enter' })
        }
        ok = await until(sent, { timeoutMs: 5_000, intervalMs: 400 })
      }
      // 发不出去就得当场说清楚。原来这里不报错，直接往下等回答，
      // 于是 GUI 里任务根本没开始，Bot 却干等到超时——表现就是"收不到回复"。
      if (!ok) {
        const blocker = await blockerAt(p, (await read()).sendBox ?? s2.sendBox)
        throw Object.assign(new Error(blockedMessage('MiniMax', blocker)), { code: 'SEND_FAILED' })
      }
    }

    let sawRunning = false
    let answer = ''
    let still = 0
    let quiet = 0
    let deadline = Date.now() + cfg.replyTimeoutMs
    while (Date.now() < deadline) {
      if (signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' })
      await sleep(cfg.stepMs)
      // 授权弹窗挂着时 GUI 不亮"运行中"，不能当成答完；顺延 deadline 等于暂停计时
      if (approvalBusy()) { deadline += cfg.stepMs; still = 0; quiet = 0; continue }
      const cur = await read()
      if (cur.running) {
        sawRunning = true
        still = 0
        // running 偶尔不回落：文本几十秒没动就别等了
        if (cur.answer && cur.answer === answer) { quiet += 1; if (quiet >= 20) break }
        else { quiet = 0; answer = cur.answer || answer }
        continue
      }
      if (cur.turnCount > baseTurns && cur.finished && !cur.running) {
        const now = cur.answer
        if (now && now === answer) {
          still += 1
          if (still >= 2) break
        } else {
          answer = now
          still = 0
        }
      }
    }

    const end = await read()
    return {
      text: cleanMinimaxReply(end.answer || answer) || '（MiniMax Code 没有返回文字，可能只产出了文件）',
      conversationLabel: end.tasks.find(t => t.selected)?.label ?? end.tasks[0]?.label ?? '',
      minutes: (Date.now() - t0) / 60_000,
    }
  }

  async function loginStatus() {
    const s = await read()
    if (s.account) return { ok: true, signedIn: true, account: s.account, plan: '' }
    const wall = await (await ensure()).evaluate(`(() => {
      const body = document.body.innerText || '';
      return /扫码登录|手机号登录|登录\\/注册|立即登录|退出登录/.test(body);
    })()`)
    return { ok: true, signedIn: false, account: '', plan: wall ? '' : '' }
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
