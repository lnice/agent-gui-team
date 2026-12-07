/**
 * 豆包工作（Doubao 2.38.20，Chromium 147，Electron，CDP 9236）的会话级驱动。
 *
 * 和别的 GUI 最大的不同：这是用户日常在用的主应用，办公模式本身就跑在里面。
 * 所以驱动不碰主窗口，只连「独立配置目录」另起的那个实例（见 targets.js 的 doubao.killBy）。
 *
 * 界面是 Tailwind + tiptap/ProseMirror，选择器优先用 data-testid，类名里带 hash 的一律不用：
 *   输入框  .guidance-input-editor-wrapper .tiptap.ProseMirror（contenteditable）
 *   发送    button[aria-label="发送"]（空内容时禁用）
 *   消息    [data-testid="union_message"]，角色看内部 [data-message-role] = user / assistant
 *           用户正文 [data-testid="message_content"]，助手正文 [data-testid="message_text_content"]
 *           助手正文节点上有 data-streaming="true|false"，这是判"还在跑"最可靠的信号
 *   会话行  a[class*="conversation-item"]，选中态挂 e2e-test-active
 *   新对话  侧栏 .sidebar_nav_item 里文案以「新对话」开头那个
 *   模型    [data-testid="chat_input_action_model"]，点开是 [role="menu"] 里的 [role="menuitem"]，
 *           文案形如「豆包 2.1 Pro 0.65x」「豆包 2.1 Lite 限时优惠 0.01x」
 *   账号    左下角「Mine / 免费体验」
 *
 * 踩过的坑：
 *   1. 这个应用同时有 background / launcher / chat 三个 page target，只能连 chat（targets.match 已限定）
 *   2. page 在 hide 状态下也能读 innerText、也能 insertText，但截图是空的；
 *      模型下拉在 hide 状态下 el.click() 点不开，必须发真实的 Input.dispatchMouseEvent
 *   3. 发完消息 URL 会从 /chat 变成 /chat/<id>，会话标题由服务端回填，要等标题自己变
 */
import { connectPage, waitForPort, until } from './cdp.js'
import { approvalBusy } from './approval.js'
import { blockerAt, blockedMessage } from './overlay.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export const DOUBAO_SELECTORS = {
  editor: '.guidance-input-editor-wrapper .tiptap.ProseMirror',
  send: 'button[aria-label="发送"]',
  item: '[data-testid="union_message"]',
  userText: '[data-testid="message_content"]',
  reply: '[data-testid="message_text_content"]',
  convItem: 'a[class*="conversation-item"]',
  newChat: '[class*="sidebar_nav_item"]',
  modelTrigger: '[data-testid="chat_input_action_model"]',
  modelMenu: '[role="menu"]',
  modelItem: '[role="menu"] [role="menuitem"]',
}

const READ_DB = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };
  const first = (el) => ((el.innerText || '').split('\\n').map(s => s.trim()).filter(Boolean)[0] || '');

  const editable = [...document.querySelectorAll(${JSON.stringify(DOUBAO_SELECTORS.editor)})].filter(vis)[0] || null;
  const sendBtn = [...document.querySelectorAll(${JSON.stringify(DOUBAO_SELECTORS.send)})].filter(vis)[0] || null;

  const unions = [...document.querySelectorAll(${JSON.stringify(DOUBAO_SELECTORS.item)})].filter(vis);
  const users = unions.filter(u => u.querySelector('[data-message-role="user"]'));
  const assistants = unions.filter(u => u.querySelector('[data-message-role="assistant"]'));
  const last = assistants[assistants.length - 1] || null;
  const body = last ? last.querySelector(${JSON.stringify(DOUBAO_SELECTORS.reply)}) : null;

  const streaming = [...document.querySelectorAll('[data-streaming="true"]')].filter(vis).length > 0;
  const bodyText = document.body.innerText || '';
  const working = /正在工作中|正在思考|思考中|生成中/.test(bodyText);

  const trig = [...document.querySelectorAll(${JSON.stringify(DOUBAO_SELECTORS.modelTrigger)})].filter(vis)[0] || null;
  const tasks = [...document.querySelectorAll(${JSON.stringify(DOUBAO_SELECTORS.convItem)})]
    .filter(vis)
    .map(el => ({
      label: first(el).slice(0, 80),
      selected: /e2e-test-active/.test(String(el.className)),
      href: el.getAttribute('href') || '',
    }))
    .filter(t => t.label);

  const newEl = [...document.querySelectorAll(${JSON.stringify(DOUBAO_SELECTORS.newChat)})]
    .filter(vis)
    .find(el => /^新对话/.test(first(el)));

  const accountEl = [...document.querySelectorAll('button, div')]
    .filter(vis)
    .filter(el => {
      const t = (el.innerText || '').replace(/\\s+/g, ' ').trim();
      // 要「名字 + 套餐」两段，光一个「免费体验」是套餐标签本身
      return t.length <= 24 && /^\\S.*?(免费体验|专业版|标准版|企业版)/.test(t) && (t.match(/\\S+/g) || []).length >= 2;
    })
    // 旁边弹个 toast 会把文字并进来，取最短的那个
    .sort((a, b) => (a.innerText || '').length - (b.innerText || '').length)[0] || null;

  return {
    tasks,
    hasNew: !!newEl,
    newBox: newEl ? box(newEl) : null,
    hasEditable: !!editable,
    editing: editable ? box(editable) : null,
    editorText: editable ? (editable.innerText || '').trim().slice(0, 200) : null,
    running: streaming || working,
    streaming,
    sendEnabled: !!(sendBtn && sendBtn.disabled !== true && !streaming && !working),
    sendBox: sendBtn && sendBtn.disabled !== true ? box(sendBtn) : null,
    turnCount: assistants.length,
    userCount: users.length,
    answer: body ? (body.innerText || '').trim() : '',
    model: trig ? first(trig) : '',
    account: accountEl ? (accountEl.innerText || '').replace(/\\s+/g, ' ').trim() : '',
    modelMenuOpen: [...document.querySelectorAll(${JSON.stringify(DOUBAO_SELECTORS.modelMenu)})].filter(e => e.offsetWidth || e.offsetHeight).length > 0,
  };
})()`

export function cleanDoubaoReply(text) {
  const junk = [
    /^免费$/,
    /^限时优惠$/,
    /^新上线$/,
    /^\d{1,2}:\d{2}$/,
    /^今天\s*\d{1,2}:\d{2}$/,
    /^共用时\s*\d+\s*秒$/,
    /^内容由\s*AI\s*生成/,
    /^AI\s*生成可能有误/,
    /^(复制|重新生成|点赞|不喜欢|分享|展开|收起|编辑)$/,
    /^[\d.]+\s*tokens?$/i,
  ]
  return String(text ?? '')
    .split('\n')
    .map(l => l.trim())
    .filter(l => !(l && junk.some(re => re.test(l))))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 从「豆包 2.1 Pro 0.65x」「豆包 2.1 Lite 限时优惠 0.01x」里拆出名字和倍率 */
export function parseModelRow(text) {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim()
  const m = raw.match(/^(.*?)\s*(\d+(?:\.\d+)?x)$/i)
  const tail = m ? m[1] : raw
  const price = m ? m[2] : ''
  const note = (tail.match(/(限时优惠|限时免费|小额免费|新上线|即将下线)/g) || []).join(' ')
  const name = tail.replace(/(限时优惠|限时免费|小额免费|新上线|即将下线)/g, '').trim()
  return { name, note, price: price.toLowerCase() }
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

export function createDoubaoChat(options = {}) {
  const cfg = {
    port: 9236,
    match: ['doubao-chat/chat'],
    stepMs: 900,
    replyTimeoutMs: 20 * 60_000,
    model: '',
    ...options,
  }
  let page = null

  const ensure = async () => {
    if (page) return page
    await waitForPort(cfg.port, 15_000).catch(() => null)
    page = await connectPage({ port: cfg.port, match: cfg.match })
    if (!page) throw Object.assign(new Error('找不到豆包工作的页面 target'), { code: 'NO_DRIVER' })
    return page
  }

  const read = async () => (await ensure()).evaluate(READ_DB)

  /** 新装/新登录后会弹「手机控制电脑」引导层，盖住整页让所有点击落空，先点右上角关掉 */
  async function dismissOverlay() {
    const p = await ensure()
    const has = await p.evaluate(`[...document.querySelectorAll('div')].some(e => /fixed inset-0 bg-dbx-bg-mask/.test(String(e.className)))`)
    if (!has) return false
    const box = await p.evaluate(`(() => {
      const d = document.querySelector('[role="dialog"]');
      if (!d) return null;
      const r = d.getBoundingClientRect();
      return { x: Math.round(r.x + r.width - 22), y: Math.round(r.y + 22) };
    })()`)
    if (!box) return false
    await clickBox(box)
    await sleep(600)
    const gone = await p.evaluate(`![...document.querySelectorAll('div')].some(e => /fixed inset-0 bg-dbx-bg-mask/.test(String(e.className)))`)
    if (gone) return true
    // 有些弹层右上角不是关闭键，退一步按 Esc
    for (const type of ['rawKeyDown', 'keyUp']) {
      await p.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' })
    }
    await sleep(500)
    return true
  }

  const clickBox = async (b) => {
    const p = await ensure()
    await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x, y: b.y })
    for (const type of ['mousePressed', 'mouseReleased']) {
      await p.send('Input.dispatchMouseEvent', { type, x: b.x, y: b.y, button: 'left', clickCount: 1, buttons: type === 'mousePressed' ? 1 : 0 })
    }
  }

  async function newConversation() {
    await dismissOverlay()
    const s0 = await read()
    if (!s0.hasNew) throw Object.assign(new Error('找不到侧栏「新对话」'), { code: 'GUI_TIMEOUT' })
    await clickBox(s0.newBox)
    await sleep(1200)
    const ok = await until(async () => {
      const s = await read()
      return !!s.hasEditable && s.userCount === 0
    }, { timeoutMs: 6_000, intervalMs: 500 })
    if (!ok) throw Object.assign(new Error('点了「新对话」但没切过去'), { code: 'GUI_TIMEOUT' })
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
      const el = [...document.querySelectorAll(${JSON.stringify(DOUBAO_SELECTORS.convItem)})].filter(vis)[${idx}];
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) return false
    await clickBox(box)
    const ok = await until(async () => {
      const s = await read()
      const i = matchTaskIndex(s.tasks, label)
      return i >= 0 && s.tasks[i].selected
    }, { timeoutMs: 6_000, intervalMs: 400 })
    if (ok) await sleep(800)
    return ok
  }

  const esc = async () => {
    const p = await ensure()
    for (const type of ['rawKeyDown', 'keyUp']) {
      await p.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' })
    }
  }

  const boxOf = async (sel) => (await ensure()).evaluate(`(() => {
    const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const b = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(vis)[0];
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`)

  /** 模型下拉只能靠真实鼠标点开，而且页面藏起来时 Radix 不挂载菜单内容 → 先把窗口提到前面 */
  async function openModelMenu() {
    if ((await read()).modelMenuOpen) return true
    await dismissOverlay()
    const p = await ensure()
    await p.send('Page.bringToFront').catch(() => null)
    await sleep(400)
    const trigger = await boxOf(DOUBAO_SELECTORS.modelTrigger)
    if (!trigger) return false
    await clickBox(trigger)
    return until(async () => (await read()).modelMenuOpen, { timeoutMs: 5_000, intervalMs: 300 })
  }

  async function closeModelMenu() {
    if (!(await read()).modelMenuOpen) return
    await esc()
    await sleep(300)
    if ((await read()).modelMenuOpen) { await esc(); await sleep(300) }
  }

  async function listModels() {
    if (!(await openModelMenu())) return []
    const rows = await (await ensure()).evaluate(`(() => {
      // Radix 会给每次打开留一个空壳菜单，所以把所有 menu 里的 menuitem 摊平，取有内容的那些
      const out = [];
      for (const menu of document.querySelectorAll(${JSON.stringify(DOUBAO_SELECTORS.modelMenu)})) {
        if (!(menu.offsetWidth || menu.offsetHeight)) continue;
        for (const e of menu.querySelectorAll('[role="menuitem"]')) {
          const t = (e.innerText || '').replace(/\\s+/g, ' ').trim();
          if (t && t.length < 48) out.push(t);
        }
      }
      return out;
    })()`)
    await closeModelMenu()
    const seen = new Set()
    return rows
      .filter(t => !/^推理强度/.test(t))
      .map(parseModelRow)
      .filter(m => {
        // 「自动」也列出来：它是界面上真实存在的一档
        if (!m.name || seen.has(m.name)) return false
        seen.add(m.name)
        return true
      })
  }

  const currentModel = async () => (await read()).model

  async function ensureModel(name = cfg.model) {
    if (!name) return true
    const cur = await currentModel()
    if (cur === name) return true
    if (!(await openModelMenu())) return false
    const box = await (await ensure()).evaluate(`(() => {
      const name = ${JSON.stringify(String(name))};
      const parse = (t) => {
        const raw = String(t || '').replace(/\\s+/g, ' ').trim();
        const m = raw.match(/^(.*?)\\s*(\\d+(?:\\.\\d+)?x)$/i);
        const tail = m ? m[1] : raw;
        return tail.replace(/(限时优惠|限时免费|小额免费|新上线|即将下线)/g, '').trim();
      };
      // 名字里带空格（「豆包 2.1 Pro」），只能整名相等，不能用 startsWith，否则 Kimi K3 会命中 Kimi K3.1 Pro
      const menus = [...document.querySelectorAll(${JSON.stringify(DOUBAO_SELECTORS.modelMenu)})]
        .filter(m => m.offsetWidth || m.offsetHeight);
      const el = menus
        .flatMap(m => [...m.querySelectorAll('[role="menuitem"]')])
        .find(e => parse(e.innerText) === name);
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) { await closeModelMenu(); return false }
    await clickBox(box)
    const ok = await until(async () => (await currentModel()) === name, { timeoutMs: 6_000, intervalMs: 400 })
    if (!ok) {
      // 豆包 2.1 Pro 这类（免费体验账号）点了会弹套餐/说明弹层，模型并不会真的切过去
      await dismissOverlay()
      await closeModelMenu()
    }
    return ok
  }

  async function ask(prompt, { signal } = {}) {
    const t0 = Date.now()
    await dismissOverlay()
    let s = await read()
    if (!s.hasEditable) {
      await newConversation()
      await sleep(600)
      s = await read()
    }
    if (s.running) {
      const idle = await until(async () => !(await read()).running, { timeoutMs: cfg.replyTimeoutMs, intervalMs: 1500 })
      if (!idle) throw Object.assign(new Error('豆包工作还在跑别的任务'), { code: 'CHANNEL_NOT_IDLE' })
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
          throw Object.assign(new Error(blockedMessage('豆包', blocker)), { code: 'SEND_FAILED' })
        }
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
      if (cur.turnCount > baseTurns) {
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
    // 标题是服务端回填的，等一下再读
    await until(async () => {
      const now = await read()
      return !!now.tasks.find(t => t.selected)?.label && now.tasks.find(t => t.selected).label !== '新对话'
    }, { timeoutMs: 4_000, intervalMs: 500 }).catch(() => null)

    const end = await read()
    return {
      text: cleanDoubaoReply(end.answer || answer) || '（豆包工作没有返回文字，可能把结果放进了文件/云文档）',
      conversationLabel: end.tasks.find(t => t.selected)?.label ?? end.tasks[0]?.label ?? '',
      minutes: (Date.now() - t0) / 60_000,
      sawRunning,
    }
  }

  async function loginStatus() {
    const s = await read()
    if (s.account) {
      // 账号行右侧可能并进 toast（「Mine 免费体验 完成更新」），在套餐名处截断
      const m = s.account.match(/^(.*?)(免费体验|专业版|标准版|企业版)/)
      const plan = m ? m[2] : ''
      const account = m ? m[1].trim() : s.account
      return { ok: true, signedIn: true, account, plan }
    }
    const wall = await (await ensure()).evaluate(`(() => {
      const body = document.body.innerText || '';
      return /扫码登录|手机号登录|打开\\s*豆包\\/飞书\\s*App/.test(body);
    })()`)
    return { ok: true, signedIn: false, account: '', plan: '', wall }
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
