/**
 * 千问办公（QwenWorkCN）的会话级驱动。
 *
 * 真机摸出来的桩（QwenWorkCN 2.4.4 / Electron 38.8.6 / Chrome 140，CDP 9230）：
 *   输入框   中间输入区里的 contenteditable（Tailwind 类名，按"视口里最宽"取）
 *   发送     button[aria-label="发送消息"]，空了 disabled
 *   运行中   button[aria-label="停止生成"]
 *   助手回答 [class*="session-turn-reply"]（纯文本节点）
 *   用户消息 [class*="session-user"]
 *   任务行   左侧「任务」区里 class 含 h-qw-space-height 的按钮，aria-label = 标题
 *   新任务   button[aria-label="新任务"]
 *   模型     底部 aria-label 即模型名的按钮（如 MiniMax-M4）；点开是 z-[54] 那个浮层
 *   账号     首页问候语「晚上好，4217」里的昵称
 *
 * 注意：它的模型菜单只有"速度档位（极低/较低/适中/较高）"，没有倍率，所以 note 取档位。
 */
import { connectPage, waitForPort, until } from './cdp.js'
import { approvalBusy } from './approval.js'
import { showWindow } from './win-focus.js'
import { parseModelLabel } from './model-label.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export const QWENWORK_SELECTORS = {
  send: 'button[aria-label="发送消息"]',
  stop: 'button[aria-label="停止生成"]',
  newTask: 'button[aria-label="新任务"]',
  reply: '[class*="session-turn-reply"]',
  user: '[class*="session-user"]',
  taskItem: 'button[aria-label].h-qw-space-height-item-label',
}

const NOT_TASK = /^(项目|任务|创建项目|新建任务|新任务|技能 · 扩展|自动任务|远程控制|项目排序|任务排序方式|创建项目)$/

const READ_QWENWORK = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };
  const txt = el => (el.innerText || '').replace(/\\s+/g, ' ').trim();
  const NOT_TASK = ${NOT_TASK};

  const editable = [...document.querySelectorAll('[contenteditable="true"]')].filter(vis).filter(e => e.getBoundingClientRect().width > 300).sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0] || null;
  const send = document.querySelector(${JSON.stringify(QWENWORK_SELECTORS.send)});
  const stop = document.querySelector(${JSON.stringify(QWENWORK_SELECTORS.stop)});
  const newBtn = document.querySelector(${JSON.stringify(QWENWORK_SELECTORS.newTask)});

  const tasks = [...document.querySelectorAll(${JSON.stringify(QWENWORK_SELECTORS.taskItem)})]
    .filter(vis)
    .filter(b => { const r = b.getBoundingClientRect(); return r.x < 360 && r.width > 120; })
    .map(b => ({ label: (b.getAttribute('aria-label') || txt(b)).slice(0, 80), selected: /active|selected|current/i.test(String(b.className)) }))
    .filter(t => t.label && !NOT_TASK.test(t.label));

  const replies = [...document.querySelectorAll(${JSON.stringify(QWENWORK_SELECTORS.reply)})].filter(vis);
  const users = [...document.querySelectorAll(${JSON.stringify(QWENWORK_SELECTORS.user)})].filter(vis);

  // 模型：底部 aria-label 即模型名、且不会是动作词
  const ACTIONS = /^(发送消息|停止生成|语音输入|自动审批|添加文件、技能、插件等|此电脑|创建项目|账号菜单|消息中心|最小化窗口|最大化窗口|关闭窗口|展开右侧栏|收起侧边栏|快捷键指引|问题反馈|下载手机 App|搜索项目和任务|筛选任务)$/;
  const modelBtn = [...document.querySelectorAll('button[aria-label]')].filter(vis).find(b => {
    const a = (b.getAttribute('aria-label') || '').trim();
    const r = b.getBoundingClientRect();
    return a && !ACTIONS.test(a) && r.y > window.innerHeight - 180 && r.x > window.innerWidth * 0.5;
  }) || null;

  const body = document.body.innerText || '';

  return {
    tasks,
    hasNew: !!newBtn,
    newBox: newBtn ? box(newBtn) : null,
    hasEditable: !!editable,
    editing: editable ? box(editable) : null,
    editorText: editable ? (editable.innerText || '').trim().slice(0, 200) : null,
    sendEnabled: !!(send && !send.disabled),
    sendBox: send ? box(send) : null,
    running: !!stop,
    turnCount: replies.length,
    answer: replies.length ? (replies[replies.length - 1].innerText || '').trim() : '',
    userCount: users.length,
    model: modelBtn ? (modelBtn.getAttribute('aria-label') || '').trim() : '',
    greeting: (body.match(/(?:晚上好|早上好|下午好|中午好|你好)[，,]\\s*([^\\s，,]{1,24})/) || [])[1] || '',
  };
})()`

export function cleanQwenworkReply(text) {
  const lines = String(text ?? '').split('\n')
  const junk = [
    /^由\s*AI\s*生成/,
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

export function createQwenworkChat(options = {}) {
  const cfg = {
    port: 9230,
    match: ['renderer/index.html'],
    stepMs: 900,
    replyTimeoutMs: 30 * 60_000,
    model: '',
    process: 'QwenWorkCN',
    ...options,
  }
  let page = null

  const ensure = async () => {
    if (page) return page
    await waitForPort(cfg.port, 15_000).catch(() => null)
    page = await connectPage({ port: cfg.port, match: cfg.match })
    if (!page) throw Object.assign(new Error('找不到千问办公的页面 target'), { code: 'NO_DRIVER' })
    return page
  }

  const read = async () => (await ensure()).evaluate(READ_QWENWORK)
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
      const el = [...document.querySelectorAll(${JSON.stringify(QWENWORK_SELECTORS.taskItem)})]
        .filter(vis).filter(b => { const r = b.getBoundingClientRect(); return r.x < 360 && r.width > 120; })[${idx}];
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

  /** 点开模型浮层 → 收清单（浮层是 z-[54] 那个 div） */
  async function openModelMenu() {
    const s0 = await read()
    if (!s0.model) return false
    const btn = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const ACTIONS = /^(发送消息|停止生成|语音输入|自动审批|添加文件、技能、插件等|此电脑|创建项目|账号菜单|消息中心|最小化窗口|最大化窗口|关闭窗口|展开右侧栏|收起侧边栏|快捷键指引|问题反馈|下载手机 App|搜索项目和任务|筛选任务)$/;
      const b = [...document.querySelectorAll('button[aria-label]')].filter(vis).find(x => {
        const a = (x.getAttribute('aria-label') || '').trim();
        const r = x.getBoundingClientRect();
        return a === ${JSON.stringify(s0.model)} && !ACTIONS.test(a) && r.y > window.innerHeight - 180;
      });
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!btn) return false
    await clickBox(btn)
    return until(async () => !!(await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      return [...document.querySelectorAll('div')].some(d => /z-\\[54\\]/.test(String(d.className)) && vis(d));
    })()`)), { timeoutMs: 5_000, intervalMs: 250 })
  }

  async function listModels() {
    await ensureVisible()
    if (!(await openModelMenu())) return []
    const items = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const menu = [...document.querySelectorAll('div')].filter(vis).find(d => /z-\\[54\\]/.test(String(d.className)));
      if (!menu) return [];
      return [...menu.querySelectorAll('div,button')].filter(vis)
        .map(e => (e.innerText || '').replace(/\\s+/g, ' ').trim())
        .filter(t => t && t.length < 26 && /^(标准|高级|Qwen|MiniMax|Step-|GLM|Ling|DeepSeek|Deepseek|Kimi|Auto)/.test(t))
        .filter(t => !/指定模型/.test(t))
        .filter((t, i, a) => a.indexOf(t) === i);
    })()`)
    await esc()
    await sleep(300)
    const seen = new Set()
    return items.map(parseModelLabel).filter((m) => {
      if (seen.has(m.name)) return false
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
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const menu = [...document.querySelectorAll('div')].filter(vis).find(d => /z-\\[54\\]/.test(String(d.className)));
      if (!menu) return null;
      const name = ${JSON.stringify(name)};
      const hits = [...menu.querySelectorAll('div,button')].filter(vis)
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
      if (!idle) throw Object.assign(new Error('千问办公还在跑别的会话'), { code: 'CHANNEL_NOT_IDLE' })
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
    if (!fresh) throw Object.assign(new Error('千问办公没有产生新的回答（这条可能没发出去）'), { code: 'NO_NEW_REPLY' })

    const end = await read()
    return {
      text: cleanQwenworkReply(end.answer || answer) || '（千问办公没有返回文字，可能只产出了文件）',
      conversationLabel: end.tasks.find(t => t.selected)?.label ?? end.tasks[0]?.label ?? '',
      minutes: (Date.now() - t0) / 60_000,
    }
  }

  /** 登录：首页问候语里的昵称；没有就问「账号菜单」按钮在不在 */
  async function loginStatus() {
    const s = await read()
    if (s.greeting) return { ok: true, signedIn: true, account: s.greeting, plan: '' }
    const wall = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const body = document.body.innerText || '';
      const loginWall = /扫码登录|手机号登录|登录\\/注册|未登录/.test(body);
      const hasAccount = [...document.querySelectorAll('button')].filter(vis).some(b => (b.getAttribute('aria-label') || '') === '账号菜单');
      return { loginWall, hasAccount };
    })()`)
    if (wall.loginWall) return { ok: true, signedIn: false, account: '', plan: '' }
    return { ok: true, signedIn: !!wall.hasAccount, account: '', plan: '' }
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
