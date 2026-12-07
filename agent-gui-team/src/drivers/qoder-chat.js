/**
 * Qoder CN 的会话级驱动：对外接口和 workbuddy-chat.js / trae-chat.js 一致。
 *
 * 真机摸出来的桩（Qoder CN 0.6.2 / Electron 43 / CDP 9225）：
 *   页面     主窗口 URL 带 workbenchScope=primary；同端口还有个 36x268 的 Dock 页，别连错
 *   输入框   DIV.loop-rich-editor[contenteditable="true"]（必须 Input.insertText）
 *   发送      button[aria-label="发送消息"] —— 打字之后才出现
 *   运行中    button[aria-label="停止生成"] 同时出现（旁边还有「编辑并重新发送」）
 *   回复      .markdown-presentation 块；最后一个就是本轮回答
 *   新任务    button[aria-label="新的任务"]（侧栏顶部那个）
 *   任务列表  [data-sidebar-session-link]（href="#/chat/<id>"，选中态 aria-current=page）
 *   模型      button[aria-label="模型: MiniMax-M4, 低"] → [role="menuitem"][data-model-value]
 *   登录态    未登录时左下按钮 aria-label="登录"；登录后是「打开用户菜单」
 */
import { connectPage, waitForPort, until } from './cdp.js'
import { approvalBusy } from './approval.js'
import { showWindow } from './win-focus.js'
import { parseModelLabel } from './model-label.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export const QODER_SELECTORS = {
  editable: '.loop-rich-editor[contenteditable="true"]',
  send: 'button[aria-label="发送消息"]',
  stop: 'button[aria-label="停止生成"]',
  newTask: 'button[aria-label="新的任务"]',
  sessionLink: '[data-sidebar-session-link]',
  reply: '.markdown-presentation',
  modelTrigger: 'button[aria-label^="模型:"]',
  modelItem: '[role="menuitem"][data-model-value]',
  loginBtn: 'button[aria-label="登录"]',
  userMenu: 'button[aria-label="打开用户菜单"]',
}

/** 一屏读全 */
const READ_QODER = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const q = ${JSON.stringify(QODER_SELECTORS)};
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };
  const txt = el => (el.innerText || '').replace(/\\s+/g, ' ').trim();

  const tasks = [...document.querySelectorAll(q.sessionLink)].filter(vis).map(el => ({
    label: txt(el).slice(0, 80),
    href: el.getAttribute('href') || '',
    selected: el.getAttribute('aria-current') === 'page',
  }));

  const editable = [...document.querySelectorAll(q.editable)].find(vis) || null;
  const send = [...document.querySelectorAll(q.send)].find(vis) || null;
  const stop = [...document.querySelectorAll(q.stop)].find(vis) || null;
  const newBtn = [...document.querySelectorAll(q.newTask)].find(vis) || null;

  const blocks = [...document.querySelectorAll(q.reply)].filter(vis);
  const last = blocks[blocks.length - 1] || null;
  const trigger = [...document.querySelectorAll(q.modelTrigger)].find(vis) || null;
  const hash = location.hash || '';
  // 新建任务时 URL 是 #/?workspace_mode=none&draft=<uuid>，发出第一条才变成 #/chat/<id>
  const draft = /[?&]draft=/.test(hash);

  return {
    tasks,
    hash,
    draft,
    inChat: /#\\/chat\\//.test(hash) || draft,
    hasEditable: !!editable,
    editing: editable ? box(editable) : null,
    editorText: editable ? (editable.innerText || '').trim().slice(0, 200) : null,
    hasNew: !!newBtn,
    newBox: newBtn ? box(newBtn) : null,
    sendBox: send ? box(send) : null,
    running: !!stop,
    replyCount: blocks.length,
    answer: last ? (last.innerText || '').trim() : '',
    model: trigger ? (trigger.getAttribute('aria-label') || '').replace(/^模型:\\s*/, '') : '',
  };
})()`

/** 剔掉 Qoder 自己的界面文案（"已处理"、时间戳、"由 AI 生成"） */
export function cleanQoderReply(text) {
  const lines = String(text ?? '').split('\n')
  const junk = [
    /^由\s*AI\s*生成/,
    /^\s*\d{1,2}:\d{2}\s*$/,
    /^\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s*$/,
    /^\s*已处理\s*$/,
    /^\s*Qoder\s*$/i,
  ]
  return lines.filter(l => !junk.some(re => re.test(l))).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** 按标题找任务行：先全等，再"互相包含 + 公共前缀"打分 */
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
    const contains = t.label.includes(want) || want.includes(t.label)
    if (c < 4 && !contains) return
    const score = c * 10 - Math.abs(t.label.length - want.length)
    if (score > bestScore) { bestScore = score; best = idx }
  })
  return best
}

export function createQoderChat(options = {}) {
  const cfg = {
    port: 9225,
    match: ['workbenchScope=primary', 'renderer/index.html'],
    stepMs: 800,
    replyTimeoutMs: 30 * 60_000,
    model: '',
    process: 'Qoder CN',
    ...options,
  }
  let page = null

  const ensure = async () => {
    if (page) return page
    await waitForPort(cfg.port, 15_000).catch(() => null)
    page = await connectPage({ port: cfg.port, match: cfg.match })
    if (!page) throw Object.assign(new Error('找不到 Qoder CN 的页面 target'), { code: 'NO_DRIVER' })
    return page
  }

  const read = async () => (await ensure()).evaluate(READ_QODER)

  const visible = async () => (await (await ensure()).evaluate(`(() => document.visibilityState)()`)) === 'visible'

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

  async function clickBy(selector, contains = '') {
    const box = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const list = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(vis)
        .filter(el => !${JSON.stringify(contains)} || (el.innerText || '').includes(${JSON.stringify(contains)}));
      const el = list[0];
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) return false
    await clickBox(box)
    return true
  }

  const escape = async () => {
    const p = await ensure()
    for (const type of ['rawKeyDown', 'keyUp']) {
      await p.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' })
    }
    await sleep(250)
  }

  /** 模型清单是否已经展开 */
  const modelsOpen = async () => (await (await ensure()).evaluate(
    `(() => [...document.querySelectorAll(${JSON.stringify(QODER_SELECTORS.modelItem)})].filter(e => e.offsetHeight).length > 0)()`,
  )) === true

  /** 切到指定模型（名可以带「上新」之类备注，按前缀匹配） */
  async function ensureModel(name = cfg.model) {
    if (!name) return true
    await ensureVisible()
    const cur = await currentModel()
    if (cur.includes(name)) return true
    const opened = await modelsOpen()
    if (!opened && !(await clickBy(QODER_SELECTORS.modelTrigger))) return false
    const ready = await until(modelsOpen, { timeoutMs: 6_000, intervalMs: 300 })
    if (!ready) return false

    const box = await (await ensure()).evaluate(`(() => {
      const name = ${JSON.stringify(name)};
      const items = [...document.querySelectorAll(${JSON.stringify(QODER_SELECTORS.modelItem)})].filter(e => e.offsetHeight);
      const txt = e => (e.innerText || '').replace(/\\s+/g, ' ').trim();
      const el = items.find(e => { const t = txt(e); return t === name || t.startsWith(name + ' ') || t.startsWith(name + '\\u00a0'); });
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) { if (!opened) await escape(); return false }
    await clickBox(box)
    const ok = await until(async () => (await currentModel()).includes(name), { timeoutMs: 8_000, intervalMs: 400 })
    if (!ok && !opened) await escape()
    return ok
  }

  /** 当前模型名（不含思考强度），例如 "MiniMax-M4" */
  async function currentModel() {
    const raw = (await read()).model
    return String(raw || '').split(',')[0].trim()
  }

  /** 读模型清单（只读不改）；含倍率 */
  async function listModels() {
    await ensureVisible()
    const opened = await modelsOpen()
    if (!opened && !(await clickBy(QODER_SELECTORS.modelTrigger))) return []
    const ready = await until(modelsOpen, { timeoutMs: 6_000, intervalMs: 300 })
    if (!ready) return []
    const p = await ensure()
    const seen = new Map()
    for (let i = 0; i < 10; i += 1) {
      const rows = await p.evaluate(`(() => [...document.querySelectorAll(${JSON.stringify(QODER_SELECTORS.modelItem)})]
        .filter(e => e.getAttribute('data-model-value'))
        .map(e => ({ raw: (e.innerText || '').replace(/\\s+/g, ' ').trim(), value: e.getAttribute('data-model-value') })))()`)
      rows.forEach(r => { if (r.raw) seen.set(r.raw, r.value) })
      const moved = await p.evaluate(`(() => {
        const items = [...document.querySelectorAll(${JSON.stringify(QODER_SELECTORS.modelItem)})];
        if (!items.length) return false;
        const scroller = items[0].closest('[class*="overflow"]') || items[0].parentElement;
        if (!scroller) return false;
        const before = scroller.scrollTop;
        scroller.scrollTop = Math.min(scroller.scrollHeight, scroller.scrollTop + Math.max(80, scroller.clientHeight - 40));
        return scroller.scrollTop > before;
      })()`)
      await sleep(320)
      if (!moved) break
    }
    if (!opened) await escape()
    return [...seen.entries()].map(([raw, value]) => ({ ...parseModelLabel(raw), value }))
  }

  /** 新建任务：点「新的任务」后先落到草稿页（#/?draft=…），发第一条才变成 #/chat/<id> */
  async function newConversation() {
    const s0 = await read()
    if (!s0.hasNew) throw Object.assign(new Error('找不到「新的任务」按钮'), { code: 'GUI_TIMEOUT' })
    await clickBox(s0.newBox)
    const ok = await until(async () => {
      const s = await read()
      return s.inChat && s.replyCount === 0 && s.hasEditable && s.hash !== s0.hash
    }, { timeoutMs: 15_000, intervalMs: 400 })
    if (!ok) throw Object.assign(new Error('新建任务没反应'), { code: 'GUI_TIMEOUT' })
    await sleep(500)
    return true
  }

  /** 按标题切任务 */
  async function openConversation(label) {
    if (!label) return false
    const s0 = await read()
    const idx = matchTaskIndex(s0.tasks, label)
    if (idx < 0) return false
    if (s0.tasks[idx].selected) return true
    const box = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const el = [...document.querySelectorAll(${JSON.stringify(QODER_SELECTORS.sessionLink)})].filter(vis)[${idx}];
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) return false
    await clickBox(box)
    return until(async () => {
      const s = await read()
      return s.tasks[idx]?.selected === true
    }, { timeoutMs: 12_000, intervalMs: 400 })
  }

  /** 投递一句话，等它说完 */
  async function ask(prompt, { signal } = {}) {
    const t0 = Date.now()
    await ensureVisible()
    let s = await read()
    if (!s.hasEditable) {
      // 可能停在登录页/启动页，先试试新任务
      await newConversation().catch(() => null)
      s = await read()
    }
    if (!s.inChat) {
      await newConversation()
      s = await read()
    }
    if (s.running) {
      const idle = await until(async () => !(await read()).running, { timeoutMs: 300_000, intervalMs: 1000 })
      if (!idle) throw Object.assign(new Error('Qoder 一直在跑，别的会话还没结束'), { code: 'CHANNEL_NOT_IDLE' })
      s = await read()
    }

    await ensureModel().catch(() => false)

    const baseCount = s.replyCount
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
      inserted = await until(async () => !!(await read()).sendBox, { timeoutMs: 4_000, intervalMs: 250 })
    }
    if (!inserted) throw Object.assign(new Error('插入后「发送消息」没出现'), { code: 'GUI_TIMEOUT' })

    const s2 = await read()
    if (!s2.sendBox) throw Object.assign(new Error('发送按钮不可点'), { code: 'GUI_TIMEOUT' })
    await clickBox(s2.sendBox)

    // 等它说完：先看到「停止生成」，再等它消失、且回复块计数超过基线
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

      if (!sawRunning && Date.now() - t0 > 10_000 && cur.replyCount === baseCount && !(await visible())) {
        await ensureVisible()
        continue
      }
      if (cur.running) {
        sawRunning = true
        still = 0
        // running 偶尔不回落：文本几十秒没动就别等了
        if (cur.answer && cur.answer === answer) { quiet += 1; if (quiet >= 20) break }
        else { quiet = 0; answer = cur.answer || answer }
        continue
      }
      if (cur.replyCount > baseCount) {
        const now = cur.answer
        if (now && now === answer) {
          still += 1
          if (still >= 2) break
        } else {
          answer = now
          still = 0
        }
      }
      if (!sawRunning && cur.replyCount > baseCount && cur.answer && Date.now() - t0 > 4_000) {
        if (cur.answer === answer) { still += 1; if (still >= 4) break } else { answer = cur.answer; still = 0 }
      }
    }

    const end = await read()
    const text = cleanQoderReply(end.answer || answer)
    const selected = end.tasks.find(t => t.selected)
    return {
      text: text || '（Qoder 没有返回文字，可能只改了文件，去产物目录看）',
      conversationLabel: selected?.label ?? end.tasks[0]?.label ?? '',
      minutes: (Date.now() - t0) / 60_000,
    }
  }

  /**
   * 登录情况：直接问 Qoder 自己的桌面接口（最准）。
   *   window.qoderDesktop.getAuthState()    → { status: 'signed-in' | …, user: { name, phone, email } }
   *   window.qoderDesktop.getAccountPlan()  → { planTierName: 'Pro Trial', userType: … }
   * 接口不可用（版本变了）才退回 DOM：左下角出现 aria-label="登录" 就是没登录。
   */
  async function loginStatus() {
    const raw = await (await ensure()).evaluate(`(async () => {
      const out = { api: false, status: '', name: '', plan: '', loginBtn: false, menuBtn: false };
      try {
        const d = window.qoderDesktop;
        if (d && typeof d.getAuthState === 'function') {
          const st = await d.getAuthState();
          out.api = true;
          out.status = String(st?.status || '');
          out.name = String(st?.user?.name || st?.user?.nickname || st?.user?.email || st?.user?.phone || '');
          if (typeof d.getAccountPlan === 'function') {
            try {
              const plan = await d.getAccountPlan();
              out.plan = String(plan?.planTierName || plan?.userType || '');
            } catch { /* 套餐读不到不影响登录判定 */ }
          }
          return out;
        }
      } catch { /* 落到 DOM 兜底 */ }
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      out.loginBtn = !!([...document.querySelectorAll('button[aria-label="登录"]')].find(vis));
      out.menuBtn = !!([...document.querySelectorAll('button[aria-label="打开用户菜单"]')].find(vis));
      return out;
    })()`)

    if (raw?.api) {
      const signedIn = raw.status === 'signed-in'
      return { ok: true, signedIn, account: signedIn ? raw.name || '' : '', plan: signedIn ? raw.plan || '' : '' }
    }
    // 兜底：登录页/「登录」按钮在 = 没登录；有用户菜单 = 已登录（拿不到昵称）
    if (raw?.loginBtn) return { ok: true, signedIn: false, account: '', plan: '' }
    return { ok: true, signedIn: !!raw?.menuBtn, account: '', plan: '' }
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
