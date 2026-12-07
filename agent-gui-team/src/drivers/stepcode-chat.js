/**
 * StepCode 的会话级驱动。
 *
 * 官方描述是「套在 StepCode Web host 外面的 Electron 壳」，整个界面是一个 data:text/html 的 SPA。
 *
 * 真机摸出来的桩（StepCode 1.0.2 / Electron 152 / CDP 9229）：
 *   输入框   DIV.prompt-editor（contenteditable）
 *   发送     button.send-button[aria-label="发送"]，空了会 disabled
 *   运行中   button[aria-label="停止"]
 *   消息     每轮一个 .conversation-turn，里面 article.message.user / article.message.assistant，
 *            正文在 .message-body
 *   会话行   .project-sessions 里的 .session-title-wrap / .session-title
 *   新任务   button[aria-label="新建任务"]
 *   模型     button.model-control[aria-label="模型与思考强度"]，文案里带 "step-5"
 *   账号     button.au-trigger[aria-label="账号：已登录"]
 */
import { connectPage, waitForPort, until } from './cdp.js'
import { approvalBusy } from './approval.js'
import { showWindow } from './win-focus.js'
import { parseModelLabel } from './model-label.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export const STEPCODE_SELECTORS = {
  editable: '.prompt-editor',
  send: 'button.send-button',
  stop: 'button[aria-label="停止"]',
  turn: '.conversation-turn',
  assistant: 'article.message.assistant .message-body',
  session: '.session-title-wrap',
  newTask: 'button[aria-label="新建任务"]',
  model: 'button.model-control',
  account: 'button.au-trigger',
}

const READ_STEPCODE = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const q = ${JSON.stringify(STEPCODE_SELECTORS)};
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };
  const txt = el => (el.innerText || '').replace(/\\s+/g, ' ').trim();

  const sessions = [...document.querySelectorAll(q.session)].filter(vis).map(el => ({
    label: txt(el).replace(/\\s*(刚刚|\\d+\\s*分钟前|\\d+\\s*小时前|昨天|\\d+\\s*天前)$/, '').slice(0, 80),
    selected: /(^|[\\s-])(active|selected|current)([\\s-]|$)/i.test(String(el.className)) || !!el.closest('.is-active, .selected'),
  }));

  const editable = [...document.querySelectorAll(q.editable)].find(vis) || null;
  const sendBtn = [...document.querySelectorAll(q.send)].find(vis) || null;
  const stopBtn = [...document.querySelectorAll(q.stop)].find(vis) || null;
  const newBtn = [...document.querySelectorAll(q.newTask)].find(vis) || null;
  const modelBtn = [...document.querySelectorAll(q.model)].find(vis) || null;
  const accountBtn = [...document.querySelectorAll(q.account)].find(vis) || null;

  const turns = [...document.querySelectorAll(q.turn)].filter(vis);
  const assistants = [...document.querySelectorAll(q.assistant)].filter(vis);
  const last = assistants[assistants.length - 1] || null;

  return {
    tasks: sessions,
    hasNew: !!newBtn,
    newBox: newBtn ? box(newBtn) : null,
    hasEditable: !!editable,
    editing: editable ? box(editable) : null,
    editorText: editable ? (editable.innerText || '').trim().slice(0, 200) : null,
    sendEnabled: !!(sendBtn && !sendBtn.disabled),
    sendBox: sendBtn ? box(sendBtn) : null,
    running: !!stopBtn,
    turnCount: turns.length,
    // 助手侧的轮次：判"这一轮答完没"只能数它。turns 里还含用户消息，
    // 用户消息一渲染 turnCount 就变大，那一刻 answer 还是上一轮的答案。
    assistantCount: assistants.length,
    answer: last ? (last.innerText || '').trim() : '',
    model: modelBtn ? txt(modelBtn) : '',
    account: accountBtn ? (accountBtn.getAttribute('aria-label') || '') : '',
  };
})()`

export function cleanStepcodeReply(text) {
  const lines = String(text ?? '').split('\n')
  const junk = [/^由\s*AI\s*生成/, /^\s*\d{1,2}:\d{2}\s*$/, /^已处理/]
  return lines.filter(l => !junk.some(re => re.test(l))).join('\n').replace(/\n{3,}/g, '\n\n').trim()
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

export function createStepcodeChat(options = {}) {
  const cfg = {
    port: 9229,
    match: ['data:text/html'],
    stepMs: 900,
    replyTimeoutMs: 20 * 60_000,
    model: '',
    process: 'StepCode',
    ...options,
  }
  let page = null

  const ensure = async () => {
    if (page) return page
    await waitForPort(cfg.port, 15_000).catch(() => null)
    page = await connectPage({ port: cfg.port, match: cfg.match })
    if (!page) throw Object.assign(new Error('找不到 StepCode 的页面 target'), { code: 'NO_DRIVER' })
    return page
  }

  const read = async () => (await ensure()).evaluate(READ_STEPCODE)
  const visible = async () => (await (await ensure()).evaluate('document.visibilityState')) === 'visible'

  async function ensureVisible() {
    if (await visible()) return true
    showWindow(cfg.process)
    if (await until(visible, { timeoutMs: 4_000, intervalMs: 400 })) return true
    showWindow(cfg.process, { activate: true })
    return until(visible, { timeoutMs: 4_000, intervalMs: 400 })
  }

  const clickBox = async (box) => {
    const p = await ensure()
    for (const type of ['mousePressed', 'mouseReleased']) {
      await p.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
    }
  }

  async function newConversation() {
    const s0 = await read()
    if (!s0.hasNew) throw Object.assign(new Error('找不到「新建任务」按钮'), { code: 'GUI_TIMEOUT' })
    await clickBox(s0.newBox)
    const ok = await until(async () => {
      const s = await read()
      return s.turnCount === 0 && s.hasEditable
    }, { timeoutMs: 15_000, intervalMs: 500 })
    if (!ok) throw Object.assign(new Error('新建任务没反应'), { code: 'GUI_TIMEOUT' })
    await sleep(600)
    return true
  }

  async function openConversation(label) {
    if (!label) return false
    const s0 = await read()
    const idx = matchTaskIndex(s0.tasks, label)
    if (idx < 0) return false
    const box = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const el = [...document.querySelectorAll(${JSON.stringify(STEPCODE_SELECTORS.session)})].filter(vis)[${idx}];
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) return false
    await clickBox(box)
    await sleep(1200)
    return true
  }

  async function currentModel() {
    return (await read()).model
  }

  async function listModels() {
    const s = await read()
    // 按钮文案形如 "step-5 中"，只取前面那段
    return String(s.model || '').split(/\s+/).filter(Boolean).slice(0, 1).map(t => parseModelLabel(t))
  }

  async function ensureModel(name = cfg.model) {
    if (!name) return true
    return (await currentModel()).includes(name)
  }

  async function ask(prompt, { signal } = {}) {
    const t0 = Date.now()
    await ensureVisible()
    let s = await read()
    if (!s.hasEditable) {
      await newConversation()
      s = await read()
    }
    if (s.running) {
      const idle = await until(async () => !(await read()).running, { timeoutMs: cfg.replyTimeoutMs, intervalMs: 1500 })
      if (!idle) throw Object.assign(new Error('StepCode 还在跑别的会话'), { code: 'CHANNEL_NOT_IDLE' })
      s = await read()
    }

    const baseTurns = s.turnCount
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

    let sawRunning = false
    let fresh = false
    let answer = ''
    let calm = 0
    const baseAnswer = s.answer || ''
    const baseAssistants = s.assistantCount ?? 0
    let deadline = Date.now() + cfg.replyTimeoutMs
    while (Date.now() < deadline) {
      if (signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' })
      await sleep(cfg.stepMs)
      // 授权弹窗挂着时 GUI 不亮"运行中"，不能当成答完；顺延 deadline 等于暂停计时
      if (approvalBusy()) { deadline += cfg.stepMs; calm = 0; continue }
      const cur = await read()
      const text = (cur.answer || '').trim()
      if (cur.running) sawRunning = true
      // 只认"多出来的一条助手回答"，用户消息不算；文本变了也算
      if (!fresh) {
        if ((cur.assistantCount ?? 0) > baseAssistants || (text && text !== baseAnswer)) {
          fresh = true
          answer = text
          calm = 0
        } else {
          continue
        }
      }
      // 文本稳定就算答完；"运行中"状态偶尔不回落，跑着时给更长的静默窗口
      if (text && text === answer) {
        calm += 1
        if (calm >= (cur.running ? 20 : 2)) break
      } else {
        answer = text || answer
        calm = 0
      }
    }
    if (!fresh) throw Object.assign(new Error('StepCode 没有产生新的回答（这条可能没发出去）'), { code: 'NO_NEW_REPLY' })

    const end = await read()
    const text = cleanStepcodeReply(end.answer || answer)
    const selected = end.tasks.find(t => t.selected)
    return {
      text: text || '（StepCode 没有返回文字，可能只改了文件，去产物目录看）',
      conversationLabel: selected?.label ?? end.tasks[0]?.label ?? '',
      minutes: (Date.now() - t0) / 60_000,
    }
  }

  /** 登录情况：左侧底部「账号：已登录」按钮 */
  async function loginStatus() {
    const raw = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const el = [...document.querySelectorAll(${JSON.stringify(STEPCODE_SELECTORS.account)})].find(vis) || null;
      return { text: el ? (el.getAttribute('aria-label') || el.innerText || '') : '' };
    })()`)
    const text = String(raw?.text ?? '').trim()
    if (!text) return { ok: false, signedIn: false, account: '', plan: '' }
    const signedIn = /已登录/.test(text)
    const account = text.replace(/^账号[：:]\s*/, '').replace(/^已登录$/, '').trim()
    return { ok: true, signedIn, account: signedIn && account !== '已登录' ? account : '', plan: '' }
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
