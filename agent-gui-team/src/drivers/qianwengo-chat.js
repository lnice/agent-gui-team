/**
 * 千问 GO（Qianwen 桌面版 5.4.0.318 / Chromium 144，CDP 9233）的会话级驱动。
 *
 * 它和「千问办公」不是一份东西：千问办公是 QwenWorkCN（Electron + file:// 渲染），
 * 这份是阿里自家的 Chromium 壳，页面直接就是 https://www.qianwen.com/chat/workbench
 * 那个网页版工作台。所以选择器全是网页版那套 data-* 属性，比类名稳：
 *   输入框   div[data-slate-editor="true"]（Slate 编辑器，不是 textarea）
 *   发送     button[data-workbench-primary-action="true"]，空闲时 aria-label="发送消息"
 *   运行中   同一个按钮换成「停止…」，或最后一条回答的 [data-complete="false"]
 *   助手回答 div[data-role="assistant"][data-message-id]，正文在 [class*="timeline-"]
 *            里，状态行（「已完成工作 用时3秒」）在 [class*="header-"]，要剥掉
 *   用户消息 [class*="userBubble"]
 *   任务行   侧栏 div[data-task-id]，标题取 innerText 首行
 *   新任务   button[aria-label="新建任务"]
 *   模型     底部工具条上 aria-label 即模型名的按钮；点开是 [role="dialog"] 里的浮层
 *   账号     左下角那个纯文本按钮（如「Qwen4217」）
 *
 * 模型清单带倍率（高级 0.5x / 标准 0.3x / 极速 0.1x），所以直接走共用的 parseModelLabel。
 */
import { connectPage, waitForPort, until } from './cdp.js'
import { approvalBusy } from './approval.js'
import { blockerAt, blockedMessage } from './overlay.js'
import { showWindow } from './win-focus.js'
import { parseModelLabel } from './model-label.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export const QIANWENGO_SELECTORS = {
  editor: '[data-slate-editor="true"]',
  send: 'button[data-workbench-primary-action="true"]',
  newTask: 'button[aria-label="新建任务"]',
  reply: '[data-role="assistant"][data-message-id]',
  user: '[class*="userBubble"]',
  taskItem: '[data-task-id]',
  modelDialog: '[role="dialog"]',
}

/** 工具条上那些"看着像模型名"的动作按钮，别当模型 */
const ACTIONS = /^(发送消息|停止生成|停止回答|上传|连接|技能|自动|语音聊天|新建任务|新定时任务|连接手机|我的能力范围|展开预览窗口|收起预览窗口)$/

const READ_QWENG = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };
  const txt = el => (el.innerText || '').replace(/\\s+/g, ' ').trim();
  const ACTIONS = ${ACTIONS};

  const editable = [...document.querySelectorAll(${JSON.stringify(QIANWENGO_SELECTORS.editor)})].filter(vis)[0] || null;
  const primary = document.querySelector(${JSON.stringify(QIANWENGO_SELECTORS.send)});
  const newBtn = document.querySelector(${JSON.stringify(QIANWENGO_SELECTORS.newTask)});
  const stop = [...document.querySelectorAll('button[aria-label]')].filter(vis).find(b => /^停止/.test(b.getAttribute('aria-label') || '')) || null;
  const busyTrace = [...document.querySelectorAll('[data-complete="false"]')].filter(vis).length > 0;
  const sendLabel = primary ? (primary.getAttribute('aria-label') || '') : '';

  const tasks = [...document.querySelectorAll(${JSON.stringify(QIANWENGO_SELECTORS.taskItem)})]
    .filter(vis)
    .map(el => {
      const label = ((el.innerText || '').split('\\n').map(s => s.trim()).filter(Boolean)[0] || '').slice(0, 80);
      return { label, selected: /Selected|selected|active/i.test(String(el.className)) };
    })
    .filter(t => t.label);

  const replies = [...document.querySelectorAll(${JSON.stringify(QIANWENGO_SELECTORS.reply)})].filter(vis);
  const users = [...document.querySelectorAll(${JSON.stringify(QIANWENGO_SELECTORS.user)})].filter(vis);

  const answerOf = (node) => {
    const head = node.querySelector('[class*="header-"]');
    let text = node.innerText || '';
    const h = head ? (head.innerText || '').trim() : '';
    if (h) text = text.split(h).join(' ');
    return text.replace(/\\s+\\n/g, '\\n').trim();
  };

  const modelBtn = [...document.querySelectorAll('button[aria-label]')].filter(vis).find(b => {
    const a = (b.getAttribute('aria-label') || '').trim();
    const r = b.getBoundingClientRect();
    return a && !ACTIONS.test(a) && r.y > window.innerHeight - 190 && r.x > window.innerWidth * 0.45;
  }) || null;

  // 账号：左下角纯文本按钮（如 Qwen4217）
  const accountBtn = [...document.querySelectorAll('button')].filter(vis).find(b => {
    const t = (b.innerText || '').trim();
    const r = b.getBoundingClientRect();
    return t && t.length <= 24 && r.y > window.innerHeight - 110 && r.x < 260 && !/^(连接手机|订阅会员|我的能力范围)$/.test(t);
  }) || null;

  return {
    tasks,
    hasNew: !!newBtn,
    newBox: newBtn ? box(newBtn) : null,
    hasEditable: !!editable,
    editing: editable ? box(editable) : null,
    editorText: editable ? (editable.innerText || '').trim().slice(0, 200) : null,
    running: !!stop || busyTrace || (sendLabel !== '' && sendLabel !== '发送消息'),
    sendEnabled: !!(primary && !primary.disabled && sendLabel === '发送消息'),
    sendBox: primary ? box(primary) : null,
    stopBox: stop ? box(stop) : null,
    turnCount: replies.length,
    answer: replies.length ? answerOf(replies[replies.length - 1]) : '',
    userCount: users.length,
    model: modelBtn ? (modelBtn.getAttribute('aria-label') || '').trim() : '',
    account: accountBtn ? (accountBtn.innerText || '').trim() : '',
  };
})()`

export function cleanQianwengoReply(text) {
  const lines = String(text ?? '').split('\n')
  const junk = [
    /^已完成工作/,
    /^内容由\s*AI\s*生成/,
    /^\s*\d{1,2}:\d{2}\s*$/,
    /^(复制|重新生成|点赞|不喜欢|分享|展开)$/,
  ]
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

export function createQianwengoChat(options = {}) {
  const cfg = {
    port: 9233,
    match: ['qianwen.com/chat'],
    stepMs: 900,
    replyTimeoutMs: 20 * 60_000,
    model: '',
    process: 'qianwen',
    ...options,
  }
  let page = null

  const ensure = async () => {
    if (page) return page
    await waitForPort(cfg.port, 15_000).catch(() => null)
    page = await connectPage({ port: cfg.port, match: cfg.match })
    if (!page) throw Object.assign(new Error('找不到千问 GO 的页面 target'), { code: 'NO_DRIVER' })
    return page
  }

  const read = async () => (await ensure()).evaluate(READ_QWENG)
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
      const el = [...document.querySelectorAll(${JSON.stringify(QIANWENGO_SELECTORS.taskItem)})].filter(vis)[${idx}];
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

  /** 点开模型浮层，返回 [role="dialog"] 里那串可见选项 */
  const menuOpen = async () => !!(await (await ensure()).evaluate(`(() => {
    const d = [...document.querySelectorAll(${JSON.stringify(QIANWENGO_SELECTORS.modelDialog)})].find(e => (e.innerText || '').includes('添加自定义模型'));
    return !!d;
  })()`))

  async function openModelMenu() {
    // 上一轮没收干净的话，再点一下反而会把它关掉
    if (await menuOpen()) return true
    const s0 = await read()
    if (!s0.model) return false
    const btn = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const b = [...document.querySelectorAll('button[aria-label]')].filter(vis).find(x => (x.getAttribute('aria-label') || '').trim() === ${JSON.stringify(s0.model)});
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!btn) return false
    await clickBox(btn)
    return until(menuOpen, { timeoutMs: 6_000, intervalMs: 250 })
  }

  const MENU_ROWS = `(() => {
    const d = [...document.querySelectorAll(${JSON.stringify(QIANWENGO_SELECTORS.modelDialog)})].find(e => (e.innerText || '').includes('添加自定义模型'));
    if (!d) return [];
    return [...d.querySelectorAll('div,button,li')]
      .filter(e => !e.children.length || (e.innerText || '').trim().length < 30)
      .map(e => (e.innerText || '').replace(/\\s+/g, ' ').trim())
      .filter(t => t && t.length < 30);
  })()`

  async function listModels() {
    await ensureVisible()
    if (!(await openModelMenu())) return []
    const items = await (await ensure()).evaluate(MENU_ROWS)
    await esc()
    await sleep(300)
    const seen = new Set()
    return items
      .filter(t => !/^(获取更多额度|添加自定义模型|自动匹配最合适的模型)$/.test(t))
      .map(parseModelLabel)
      .filter(m => {
        if (!m.name || seen.has(m.name)) return false
        seen.add(m.name)
        return true
      })
  }

  async function ensureModel(name = cfg.model) {
    if (!name) return true
    const cur = await currentModel()
    if (cur.includes(name)) return true
    await ensureVisible()
    if (!(await openModelMenu())) return false
    const box = await (await ensure()).evaluate(`(() => {
      const d = [...document.querySelectorAll(${JSON.stringify(QIANWENGO_SELECTORS.modelDialog)})].find(e => (e.innerText || '').includes('添加自定义模型'));
      if (!d) return null;
      const name = ${JSON.stringify(name)};
      const hits = [...d.querySelectorAll('div,button,li')]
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
    return until(async () => (await currentModel()).includes(name), { timeoutMs: 8_000, intervalMs: 400 })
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
      if (!idle) throw Object.assign(new Error('千问 GO 还在跑别的任务'), { code: 'CHANNEL_NOT_IDLE' })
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

    // 窗口隐藏时那次点击会被吞掉：核对输入框有没有清空，没清就补点一次、再不行回车兜底
    const sent = async () => {
      const cur = await read()
      return !cur.editorText || cur.turnCount > baseTurns || cur.userCount > baseUsers || cur.running
    }
    if (!(await until(sent, { timeoutMs: 6_000, intervalMs: 400 }))) {
      const again = await read()
      if (again.sendBox) await clickBox(again.sendBox)
      if (!(await until(sent, { timeoutMs: 4_000, intervalMs: 400 }))) {
        for (const type of ['rawKeyDown', 'keyUp']) {
          await p.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: 13, key: 'Enter', code: 'Enter' })
        }
        const ok = await until(sent, { timeoutMs: 5_000, intervalMs: 400 })
        // 发不出去要当场报，否则 GUI 里任务没开始、Bot 却干等到超时
        if (!ok) {
          const blocker = await blockerAt(p, (await read()).sendBox)
          throw Object.assign(new Error(blockedMessage('千问 GO', blocker)), { code: 'SEND_FAILED' })
        }
      }
    }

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
    if (!fresh) throw Object.assign(new Error('千问 GO 没有产生新的回答（这条可能没发出去）'), { code: 'NO_NEW_REPLY' })

    const end = await read()
    return {
      text: cleanQianwengoReply(end.answer || answer) || '（千问 GO 没有返回文字，可能只产出了文件）',
      conversationLabel: end.tasks.find(t => t.selected)?.label ?? end.tasks[0]?.label ?? '',
      minutes: (Date.now() - t0) / 60_000,
    }
  }

  /** 登录：左下角账号名在就是登录了；出现扫码/手机号墙就是没登录 */
  async function loginStatus() {
    const s = await read()
    const wall = await (await ensure()).evaluate(`(() => {
      const body = document.body.innerText || '';
      return { loginWall: /扫码登录|手机号登录|登录\\/注册|立即登录/.test(body) };
    })()`)
    if (s.account) return { ok: true, signedIn: true, account: s.account, plan: '' }
    if (wall.loginWall) return { ok: true, signedIn: false, account: '', plan: '' }
    return { ok: true, signedIn: false, account: '', plan: '' }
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
