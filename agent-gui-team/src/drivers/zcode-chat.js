/**
 * ZCode 的会话级驱动（@zcode/desktop，Electron + React 渲染层）。
 *
 * 真机摸出来的桩（ZCode 1.x / CDP 9227）：
 *   输入框   中间输入区里的 contenteditable（Tailwind 类名，没有稳定 class，按"视口里最靠下、最宽"挑）
 *   发送     button[aria-label="发送"]，空了 disabled
 *   新建任务 button[aria-label="新建任务"]
 *   任务行   左侧「任务列表」里的按钮（文本=标题）
 *   模型     底部「管理模型」按钮
 *   账号     左下角按钮，aria-label 就是用户名（如 wybemets）
 *   提示     「当前没有可用模型。请开通编程套餐或配置自定义模型。」
 *
 * 注意：本机账号目前没有可用模型，能连上、能读界面，但发不出话；ask() 会在检测到
 * 该提示条时直接抛 NO_MODEL，让上层显示"受限"而不是干等。
 */
import { connectPage, waitForPort, until } from './cdp.js'
import { approvalBusy } from './approval.js'
import { showWindow } from './win-focus.js'
import { parseModelLabel } from './model-label.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export const ZCODE_SELECTORS = {
  send: 'button[aria-label="发送"]',
  stop: 'button[aria-label="停止"]',
  newTask: 'button[aria-label="新建任务"]',
  manageModel: 'button[aria-label="管理模型"]',
}

const NO_MODEL_RE = /当前没有可用模型|请开通编程套餐|配置自定义模型/

const READ_ZCODE = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };
  const txt = el => (el.innerText || '').replace(/\\s+/g, ' ').trim();

  const editables = [...document.querySelectorAll('[contenteditable="true"], textarea')].filter(vis)
    .map(el => ({ el, r: el.getBoundingClientRect() }))
    .filter(x => x.r.width > 200)
    .sort((a, b) => (b.r.y - a.r.y) || (b.r.width - a.r.width));
  const editable = editables[0] ? editables[0].el : null;

  const send = [...document.querySelectorAll(${JSON.stringify(ZCODE_SELECTORS.send)})].find(vis) || null;
  const stop = [...document.querySelectorAll(${JSON.stringify(ZCODE_SELECTORS.stop)})].find(vis) || null;
  const newBtn = [...document.querySelectorAll(${JSON.stringify(ZCODE_SELECTORS.newTask)})].find(vis) || null;
  const modelBtn = [...document.querySelectorAll(${JSON.stringify(ZCODE_SELECTORS.manageModel)})].find(vis) || null;

  // 账号：左下角按钮，aria-label 与自身文本相同、且不是动作词
  const ACTIONS = /^(新建任务|自动化|插件市场|搜索|筛选视图|项目|任务|新项目|移动端远程控制|设置|帮助|切换终端|展开侧边面板|最小化窗口|最大化或还原窗口|关闭窗口|升级|配置|关闭错误提示|选择项目|添加上下文|切换模式|管理模型|语音输入|发送|周报总结|报错修复|收起侧栏|展开侧栏)$/;
  const accountBtn = [...document.querySelectorAll('button[aria-label]')].filter(vis).find(b => {
    const a = (b.getAttribute('aria-label') || '').trim();
    return a && !ACTIONS.test(a) && /^[\\w.@\\-]{2,40}$/.test(a) && txt(b) === a;
  }) || null;

  const body = document.body.innerText || '';

  // 轮次与回答：一轮 = 一个 div.history-message[data-slot="collapsible"]，
  // 里面 .group/user-row 是用户消息、.group/assistant-row 是回答。
  // 别用 [class*="markdown"] 数轮次——ZCode 只在外层滚动容器上有这个类，
  // 数出来恒等于 1，会让 ask() 永远看不到新轮次、一直转。
  const turns = [...document.querySelectorAll('div[class*="history-message"][data-slot="collapsible"]')].filter(vis);
  const lastTurn = turns.length ? turns[turns.length - 1] : null;
  const aid = lastTurn ? lastTurn.querySelector('[class*="assistant-row"]') : null;
  const uid = lastTurn ? lastTurn.querySelector('[class*="user-row"]') : null;

  // 会话行：左侧列表里的按钮，排除固定动作
  const rows = [...document.querySelectorAll('button, [role="button"], [class*="session"], [class*="task"]')].filter(vis)
    .filter(el => { const r = el.getBoundingClientRect(); return r.x < 340 && r.width > 140 && r.height >= 18 && r.height <= 56; })
    .map(el => ({ label: txt(el).slice(0, 80), selected: /active|selected|current/i.test(String(el.className)) }))
    .filter(x => x.label && !ACTIONS.test(x.label));

  return {
    tasks: rows.slice(0, 30),
    hasNew: !!newBtn,
    newBox: newBtn ? box(newBtn) : null,
    hasEditable: !!editable,
    editing: editable ? box(editable) : null,
    editorText: editable ? (editable.innerText || '').trim().slice(0, 200) : null,
    sendEnabled: !!(send && !send.disabled),
    sendBox: send ? box(send) : null,
    running: !!stop,
    turnCount: turns.length,
    answer: aid ? txt(aid) : '',
    // 最后一条用户消息的正文：用来看这次到底有没有真的发出去
    userText: uid ? txt(uid).slice(-200) : '',
    model: modelBtn ? txt(modelBtn) : '',
    noModel: ${NO_MODEL_RE}.test(body),
    account: accountBtn ? (accountBtn.getAttribute('aria-label') || '') : '',
  };
})()`

export function cleanZcodeReply(text) {
  const lines = String(text ?? '').split('\n')
  const junk = [/^由\s*AI\s*生成/, /^\s*\d{1,2}:\d{2}\s*$/, /^复制$/, /^重新生成$/, /^编辑$/, /^赞$/, /^踩$/, /^分叉$/, /^已工作.*秒$/, /^复制到剪贴板$/]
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

export function createZcodeChat(options = {}) {
  const cfg = {
    port: 9227,
    match: ['renderer/index.html'],
    stepMs: 900,
    replyTimeoutMs: 30 * 60_000,
    // 发送后多久还没有新轮次就判"没开始回答"（ZCode 有时不回，干等 20 分钟没意义）
    startTimeoutMs: 120_000,
    // 新轮次已出现、但 assistant-row 一直为空时的宽限
    replyIdleMs: 180_000,
    model: '',
    process: 'ZCode',
    ...options,
  }
  let page = null

  const ensure = async () => {
    if (page) return page
    await waitForPort(cfg.port, 15_000).catch(() => null)
    page = await connectPage({ port: cfg.port, match: cfg.match })
    if (!page) throw Object.assign(new Error('找不到 ZCode 的页面 target'), { code: 'NO_DRIVER' })
    return page
  }

  const read = async () => (await ensure()).evaluate(READ_ZCODE)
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
    await sleep(1500)
    return true
  }

  async function openConversation(label) {
    if (!label) return false
    const s0 = await read()
    const idx = matchTaskIndex(s0.tasks, label)
    if (idx < 0) return false
    const box = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const txt = el => (el.innerText || '').replace(/\\s+/g, ' ').trim();
      const ACTIONS = /^(新建任务|自动化|插件市场|搜索|筛选视图|项目|任务|新项目|移动端远程控制|设置|帮助|切换终端|展开侧边面板|最小化窗口|最大化或还原窗口|关闭窗口|升级|配置|关闭错误提示|选择项目|添加上下文|切换模式|管理模型|语音输入|发送|周报总结|报错修复)$/;
      const rows = [...document.querySelectorAll('button, [role="button"], [class*="session"], [class*="task"]')].filter(vis)
        .filter(el => { const r = el.getBoundingClientRect(); return r.x < 340 && r.width > 140 && r.height >= 18 && r.height <= 56; })
        .filter(el => { const t = txt(el); return t && !ACTIONS.test(t); });
      const el = rows[${idx}];
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) return false
    await clickBox(box)
    await sleep(1500)
    return true
  }

  const currentModel = async () => (await read()).model
  const listModels = async () => {
    const s = await read()
    return s.model ? [parseModelLabel(s.model)] : []
  }
  const ensureModel = async () => {
    // 目前只有「管理模型」入口，没有快速切换；有模型时沿用当前选择
    return true
  }

  async function ask(prompt, { signal } = {}) {
    const t0 = Date.now()
    await ensureVisible()
    const s = await read()
    if (s.noModel) {
      throw Object.assign(new Error('ZCode 当前没有可用模型：请开通编程套餐或配置自定义模型'), { code: 'NO_MODEL' })
    }
    if (!s.hasEditable) throw Object.assign(new Error('找不到 ZCode 输入框'), { code: 'GUI_TIMEOUT' })

    const p = await ensure()
    const baseTurns = s.turnCount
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
    await clickBox(s2.sendBox)

    let answer = ''
    let still = 0
    let quiet = 0
    let lastGrowAt = Date.now()
    let sawTurn = false
    let deadline = Date.now() + cfg.replyTimeoutMs
    while (Date.now() < deadline) {
      if (signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' })
      await sleep(cfg.stepMs)
      // 授权弹窗挂着时 GUI 不亮"运行中"，不能当成答完；顺延 deadline 等于暂停计时
      if (approvalBusy()) { deadline += cfg.stepMs; still = 0; quiet = 0; continue }
      const cur = await read()
      const now = cur.answer
      const nextTurn = cur.turnCount > baseTurns
      if (nextTurn) sawTurn = true
      // ZCode 4.1 的「停止」不是 aria-label=停止 的按钮，running 基本恒 false，
      // 所以主判据只能是"有没有新轮次 + 回答文本停没停下来"。
      if (cur.running) {
        still = 0
        lastGrowAt = Date.now()
        // running 偶尔不回落（停止按钮残留、状态滞后）：文本已经几十秒没动就别等了
        if (now && now === answer) { quiet += 1; if (quiet >= 20) break }
        else { quiet = 0; if (now) answer = now }
        continue
      }
      if (now && now !== answer) { answer = now; still = 0; lastGrowAt = Date.now(); continue }
      if (now && now === answer) {
        still += 1
        // 新轮次已出现：约 3.6 秒不动就收（ZCode 思考时会有几秒停顿，别收早了）；
        // 没有新轮次（回答接在当前轮里）：再多等一轮
        if (still >= (nextTurn ? 4 : 6)) break
        continue
      }
      // 发出去以后界面长时间毫无动静：别干等到 20 分钟超时
      if (!sawTurn && Date.now() - lastGrowAt > cfg.startTimeoutMs) {
        throw Object.assign(new Error('ZCode 没有开始回答：消息已发出，但界面 2 分钟内没有任何变化'), { code: 'GUI_TIMEOUT' })
      }
      // 新轮次在跑、assistant-row 却一直是空的（回答只写在折叠的思考区里）：宽限后收工
      if (sawTurn && Date.now() - lastGrowAt > cfg.replyIdleMs) break
    }

    const end = await read()
    return {
      text: cleanZcodeReply(end.answer || answer) || '（ZCode 没有返回文字）',
      conversationLabel: end.tasks.find(t => t.selected)?.label ?? end.tasks[0]?.label ?? '',
      minutes: (Date.now() - t0) / 60_000,
    }
  }

  /** 登录：左下角账号按钮；没有就找登录页的字（「登录 Z.AI」「等待浏览器完成认证」） */
  async function loginStatus() {
    const s = await read()
    const body = await (await ensure()).evaluate('document.body.innerText || ""')
    const loginWall = /等待浏览器完成认证|登录 Z\.AI|扫码登录|使用手机号登录/.test(body)
    if (s.account && !loginWall) return { ok: true, signedIn: true, account: s.account, plan: '' }
    const hasLogin = loginWall || await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      return [...document.querySelectorAll('button')].filter(vis).some(b => /^(登录|Sign in|Log in)( |$)/i.test((b.innerText || '').trim()));
    })()`)
    return { ok: true, signedIn: !hasLogin, account: '', plan: '' }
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
