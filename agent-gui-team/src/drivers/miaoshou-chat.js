/**
 * 妙手（catpaw-moon）的会话级驱动，接口和其它 GUI 驱动一致。
 *
 * 真机摸出来的桩（妙手 2026.1116 / Electron 148 / CDP 9228）：
 *   输入框   DIV.catpaw-editor__content[contenteditable="true"]（Lexical，必须 Input.insertText）。
 *            同一套类名也用来渲染已发出的消息，那些是 contenteditable="false" 且撑满整列，
 *            不过滤就会插到只读消息里，发送按钮永远停在「请输入内容后再发送」。
 *            注意页面上有两个同名节点，要取"在视口里"的那个（另一个 y 是负的）
 *   发送     button[aria-label="发送"]；空了会变成 aria-label="请输入内容后再发送" 且 disabled
 *   运行中   button[aria-label="停止"]
 *   消息     每条一个 .catpaw-chatview-message，回答正文在里面的 .catpaw-ui-markdown
 *   任务行   .session-list-row（左侧列表）
 *   新任务   侧栏「新任务」按钮
 *   模型     输入区右下那个按钮，文案就是模型名（例如 LongCat-2.5），没有 aria-label
 *   账号     左下角头像旁那行（例如「ln七月」）
 */
import { connectPage, waitForPort, until } from './cdp.js'
import { approvalBusy } from './approval.js'
import { showWindow } from './win-focus.js'
import { parseModelLabel } from './model-label.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export const MIAOSHOU_SELECTORS = {
  // 只有 contenteditable="true" 的那个才是输入框。妙手拿同一套 Lexical 类名渲染
  // 已发出的消息（contenteditable="false"、撑满整列），不加这个限定会取到那条只读
  // 消息，往里插字什么也不会发生，发送按钮永远停在「请输入内容后再发送」。
  editable: '.catpaw-editor__content[contenteditable="true"]',
  // 空输入时按钮的 aria-label 是「请输入内容后再发送」，有内容才变「发送…」。
  // 只认「发送」的话，空态下根本找不到按钮，插入成功的判定也就恒为 false。
  send: 'button[aria-label^="发送"], button[aria-label="请输入内容后再发送"]',
  stop: 'button[aria-label="停止"]',
  message: '.catpaw-chatview-message',
  markdown: '.catpaw-ui-markdown',
  row: '.session-list-row',
  newTask: 'button',
}

const READ_MIAOSHOU = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const q = ${JSON.stringify(MIAOSHOU_SELECTORS)};
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };
  const txt = el => (el.innerText || '').replace(/\\s+/g, ' ').trim();
  const inView = el => { const r = el.getBoundingClientRect(); return r.y > 0 && r.height > 0 && r.width > 100; };

  const rows = [...document.querySelectorAll(q.row)].filter(vis).map(el => ({
    label: (el.innerText || '').split('\\n').map(s => s.trim()).filter(Boolean)[0] || '',
    selected: /(^|[\\s-])(is-active|active|selected)([\\s-]|$)/.test(String(el.className)),
  }));

  const editables = [...document.querySelectorAll(q.editable)].filter(inView);
  const editable = editables[0] || null;
  const sendBtn = [...document.querySelectorAll(q.send)].find(vis) || null;
  const anyBtnWithSendDisabled = [...document.querySelectorAll('button[aria-label="请输入内容后再发送"]')].find(vis) || null;
  const stopBtn = [...document.querySelectorAll(q.stop)].find(vis) || null;

  const msgs = [...document.querySelectorAll(q.message)].filter(vis);
  // 只从"带 markdown 的消息"里取答案：最后一条往往正是刚发出去的用户消息，
  // 那时候它没有正文节点，拿 innerText 会把用户自己说的话当成回答返回。
  const answered = msgs.filter(m => m.querySelector(q.markdown));
  const last = answered[answered.length - 1] || null;
  const answer = last ? (last.querySelector(q.markdown).innerText || '').trim() : '';

  // 每条回答处理完，妙手会把「已处理 Xs」徽章挂在回答**前面**，文档顺序是：
  //   [用户消息] → [已处理 1m 29s] → [回答]
  // 所以「最后一条回答的前一个节点就是徽章」= 这一轮真的收尾了。只看「文本几秒没变」
  // 会把过渡语当答案——实测第 4 轮先吐一句"我补数据分析这块…"，检索 52 秒后才给正文，
  // 驱动 1.8 秒就交卷了；而徽章只在处理完才出现，是唯一权威信号。
  let sealed = false;
  if (answered.length) {
    const firstMsg = msgs[0];
    const lastAnswerMsg = answered[answered.length - 1];
    let root = firstMsg.parentElement;
    while (root && !root.contains(lastAnswerMsg)) root = root.parentElement;
    if (root) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      const items = [];
      while (walker.nextNode()) {
        const el = walker.currentNode;
        const isMsg = el.matches(q.message);
        const isBtn = el.tagName === 'BUTTON';
        if ((!isMsg && !isBtn) || !vis(el)) continue;
        if (isMsg) items.push(el.querySelector(q.markdown) ? 'A' : 'U');
        else if (/已处理\\s*[0-9.]+/.test((el.innerText || '').trim())) items.push('M');
      }
      const lastA = items.lastIndexOf('A');
      sealed = lastA > 0 && items[lastA - 1] === 'M';
    }
  }

  // 新任务按钮：侧栏第一项「新任务」
  const newBtn = [...document.querySelectorAll('button')].filter(vis).find(b => txt(b) === '新任务') || null;

  // 模型按钮：输入区那排里，文案短、没有 aria-label
  let modelEl = null;
  for (const b of [...document.querySelectorAll('button')].filter(vis)) {
    const t = (b.innerText || '').trim();
    const r = b.getBoundingClientRect();
    if (r.y > window.innerHeight - 120 && t && t.length <= 24 && /[A-Za-z]/.test(t) && !b.getAttribute('aria-label')) { modelEl = b; }
  }

  // 左下账号
  const nameEl = [...document.querySelectorAll('div,span')].filter(vis).find(el => {
    const r = el.getBoundingClientRect();
    return r.x < 280 && r.y > window.innerHeight - 120 && el.children.length === 0 && (el.innerText || '').trim().length > 0;
  });

  return {
    tasks: rows,
    hasNew: !!newBtn,
    newBox: newBtn ? box(newBtn) : null,
    hasEditable: !!editable,
    editing: editable ? box(editable) : null,
    editorText: editable ? (editable.innerText || '').trim().slice(0, 200) : null,
    // 按钮存在不等于可点：空输入时它是 disabled 的，得看 disabled 才算数
    sendEnabled: !!sendBtn && sendBtn.disabled !== true,
    sendBox: sendBtn ? box(sendBtn) : null,
    running: !!stopBtn,
    msgCount: msgs.length,
    answerCount: answered.length,
    sealed: sealed,
    answer,
    model: modelEl ? (modelEl.innerText || '').trim() : '',
    account: nameEl ? (nameEl.innerText || '').trim() : '',
    hasSendDisabledHint: !!anyBtnWithSendDisabled,
  };
})()`

export function cleanMiaoshouReply(text) {
  const lines = String(text ?? '').split('\n')
  const junk = [/^由\s*AI\s*生成/, /^\s*\d{1,2}:\d{2}\s*$/, /^已处理/]
  return lines.filter(l => !junk.some(re => re.test(l))).join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** 按标题找任务行 */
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

export function createMiaoshouChat(options = {}) {
  const cfg = {
    port: 9228,
    match: ['dist/index.html'],
    stepMs: 900,
    replyTimeoutMs: 30 * 60_000,
    model: '',
    process: '妙手',
    ...options,
  }
  let page = null

  const ensure = async () => {
    if (page) return page
    await waitForPort(cfg.port, 15_000).catch(() => null)
    page = await connectPage({ port: cfg.port, match: cfg.match })
    if (!page) throw Object.assign(new Error('找不到妙手的页面 target'), { code: 'NO_DRIVER' })
    return page
  }

  const read = async () => (await ensure()).evaluate(READ_MIAOSHOU)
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

  async function clickByText(text, { exact = true } = {}) {
    const box = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const el = [...document.querySelectorAll('button')].filter(vis).find(b => {
        const t = (b.innerText || '').trim();
        return ${exact} ? t === ${JSON.stringify(text)} : t.includes(${JSON.stringify(text)});
      });
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) return false
    await clickBox(box)
    return true
  }

  async function escape() {
    const p = await ensure()
    for (const type of ['rawKeyDown', 'keyUp']) {
      await p.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' })
    }
    await sleep(250)
  }

  function cleanEditorText(s) {
    return String(s || '').replace(/\s+/g, '')
  }

  /** 把输入框清空（Lexical：Ctrl+A + Backspace 在聚焦状态下有效） */
  async function clearEditor() {
    const p = await ensure()
    const s = await read()
    if (!s.hasEditable) return false
    await clickBox(s.editing)
    await sleep(200)
    if (!s.editorText) return true
    for (let i = 0; i < Math.min(3, Math.ceil(cleanEditorText(s.editorText).length / 20) + 1); i += 1) {
      await p.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 65, modifiers: 2, key: 'a', code: 'KeyA' })
      await p.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 65, modifiers: 2, key: 'a', code: 'KeyA' })
      await p.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 8, key: 'Backspace', code: 'Backspace' })
      await p.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 8, key: 'Backspace', code: 'Backspace' })
      await sleep(250)
      const now = await read()
      if (!now.editorText) return true
    }
    return true
  }

  async function newConversation() {
    const s0 = await read()
    if (!s0.hasNew) throw Object.assign(new Error('找不到「新任务」按钮'), { code: 'GUI_TIMEOUT' })
    await clickBox(s0.newBox)
    const ok = await until(async () => {
      const s = await read()
      return s.msgCount === 0 && s.hasEditable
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
      const el = [...document.querySelectorAll(${JSON.stringify(MIAOSHOU_SELECTORS.row)})].filter(vis)[${idx}];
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

  /** 当前模型名（界面上那个按钮的文案） */
  async function currentModel() {
    return (await read()).model
  }

  /** 模型清单：点开下拉，把看到的条目全捞一遍 */
  async function listModels() {
    await ensureVisible()
    const p = await ensure()
    const s0 = await read()
    if (!s0.model) return []
    const marker = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      let el = null;
      for (const b of [...document.querySelectorAll('button')].filter(vis)) {
        const t = (b.innerText || '').trim(); const r = b.getBoundingClientRect();
        if (r.y > window.innerHeight - 120 && t && t.length <= 24 && /[A-Za-z]/.test(t) && !b.getAttribute('aria-label')) el = b;
      }
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!marker) return []
    await clickBox(marker)
    await sleep(1200)

    const seen = new Set()
    for (let i = 0; i < 8; i += 1) {
      const rows = await p.evaluate(`(() => {
        const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
        const out = [];
        for (const el of document.querySelectorAll('[role="menuitem"], [role="option"], [class*="model-item"], [class*="modelItem"], [class*="model-option"]')) {
          if (!vis(el)) continue;
          const t = (el.innerText || '').replace(/\\s+/g, ' ').trim();
          if (t && t.length < 60) out.push(t);
        }
        return out;
      })()`)
      rows.forEach(t => seen.add(t))
      const moved = await p.evaluate(`(() => {
        const el = [...document.querySelectorAll('[role="listbox"], [class*="model-list"], [class*="modelList"]')].find(e => e.offsetHeight);
        if (!el) return false;
        const before = el.scrollTop;
        el.scrollTop = el.scrollTop + Math.max(80, el.clientHeight - 40);
        return el.scrollTop > before;
      })()`)
      await sleep(300)
      if (!moved) break
    }
    await escape()
    return [...seen].map(parseModelLabel)
  }

  /** 切模型：按名字点；名字对不上就不动（妙手的模型清单是账号级配置） */
  async function ensureModel(name = cfg.model) {
    if (!name) return true
    const cur = await currentModel()
    if (cur && cur.includes(name)) return true
    return false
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
      if (!idle) throw Object.assign(new Error('妙手还在跑别的会话'), { code: 'CHANNEL_NOT_IDLE' })
      s = await read()
    }

    const baseCount = s.msgCount
    const baseAnswers = s.answerCount ?? 0
    const baseAnswer = s.answer || ''
    const p = await ensure()

    await clearEditor()
    let inserted = false
    for (let attempt = 0; attempt < 3 && !inserted; attempt += 1) {
      const cur = await read()
      if (!cur.editing) { await sleep(800); continue }
      await clickBox(cur.editing)
      await sleep(250)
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
    let deadline = Date.now() + cfg.replyTimeoutMs
    while (Date.now() < deadline) {
      if (signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' })
      await sleep(cfg.stepMs)
      // 授权弹窗挂着时 GUI 不亮"运行中"，不能当成答完；顺延 deadline 等于暂停计时
      if (approvalBusy()) { deadline += cfg.stepMs; calm = 0; continue }
      const cur = await read()
      const text = (cur.answer || '').trim()
      if (cur.running) sawRunning = true
      // 只认"多出来的一条助手回答"。以前用 msgCount（含用户消息）判断，用户消息
      // 一渲染就开始比文本，连续发消息时会拿着上一轮的答案收工。
      if (!fresh) {
        if ((cur.answerCount ?? 0) > baseAnswers || (text && text !== baseAnswer)) {
          fresh = true
          answer = text
          calm = 0
        } else {
          continue
        }
      }
      // 收工只认妙手自己的完成信号：本轮多了一条回答，且这条回答前面挂着「已处理」徽章。
      // 光看文本静止不收工——检索阶段界面本来就是静的，那 1.8 秒静止正好会把
      // 「我补数据分析这块…」这种过渡语当答案交出去（真答案 52 秒后才到）。
      // 个别情况徽章不出现，用 60 秒无变化兜底，免得干等到总超时。
      if (text && text === answer) {
        calm += 1
        const sealed = !!cur.sealed && (cur.answerCount ?? 0) > baseAnswers
        if (sealed && calm >= 2) break
        if (calm >= 67) break
      } else {
        answer = text || answer
        calm = 0
      }
    }
    if (!fresh) throw Object.assign(new Error('妙手没有产生新的回答（这条可能没发出去）'), { code: 'NO_NEW_REPLY' })

    const end = await read()
    const text = cleanMiaoshouReply(end.answer || answer)
    const selected = end.tasks.find(t => t.selected)
    return {
      text: text || '（妙手没有返回文字，可能只改了文件，去产物目录看）',
      conversationLabel: selected?.label ?? end.tasks[0]?.label ?? '',
      minutes: (Date.now() - t0) / 60_000,
    }
  }

  /** 登录情况：左下角头像旁的名字（例如「ln七月」） */
  async function loginStatus() {
    const raw = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const texts = [...document.querySelectorAll('div,span')].filter(vis).filter(e => {
        const r = e.getBoundingClientRect();
        return r.x < 280 && r.y > window.innerHeight - 120 && e.children.length === 0 && (e.innerText || '').trim().length > 0;
      }).map(e => (e.innerText || '').trim());
      return { texts };
    })()`)
    // 左下角那一片里可能还有图标字母（如 "l"、头像首字），取最长的那个才是昵称
    const texts = (raw?.texts ?? []).filter(t => t.length >= 2)
    const text = texts.sort((a, b) => b.length - a.length)[0] || ''
    if (!text || /登录|Sign in|Log in/i.test(text)) return { ok: false, signedIn: false, account: '', plan: '' }
    return { ok: true, signedIn: true, account: text, plan: '' }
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
