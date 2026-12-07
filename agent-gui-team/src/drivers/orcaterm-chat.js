/**
 * OrcaTerm（腾讯云终端，Tauri + WebView2）的会话级驱动。
 *
 * 它不是 Electron：调试口只能靠环境变量开
 *   WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9235
 * （见 targets.js 的 env，gui-launch 会代传）。开了之后 CDP 和 Chrome 一样用。
 *
 * 要驱动的是右侧「OrcaTerm Agent」面板（运维执行型 Agent），选择器：
 *   输入框   .chat-ui-sender [data-slate-editor="true"]（Slate）
 *   发送     button.chat-ui-sender-btn-send（空内容时挂 is-disabled）
 *   用户消息 .orcaterm-user-prompt__text
 *   助手消息 .agent-msg--assistant，正文 .agent-msg__bubble .chat-streaming-markdown
 *   状态     .orcaterm-task-execution-status__label（「深度思考中…」→「任务已完成」）
 *   会话行   .orcaterm-conversation-item，标题 .orcaterm-conversation-item__title，
 *            选中态类名含 agent-menu-item--active
 *   新会话   .orcaterm-left-pane__new-chat
 *   模型     .orcaterm-model-selector__trigger-label；下拉项 .orcaterm-model-switcher__item
 *            （含 .orcaterm-model-switcher__tag.is-free 的标「限时免费」）
 *
 * 注意：这份 Agent 会真的执行终端命令，默认权限是「请求批准」——驱动只负责投递与读答案，
 * 不会替它点批准。
 */
import { connectPage, waitForPort, until } from './cdp.js'
import { approvalBusy } from './approval.js'
import { blockerAt, blockedMessage } from './overlay.js'
import { showWindow } from './win-focus.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export const ORCA_SELECTORS = {
  editor: '.chat-ui-sender [data-slate-editor="true"]',
  send: 'button.chat-ui-sender-btn-send',
  user: '.orcaterm-user-prompt__text',
  assistant: '.agent-msg--assistant',
  answer: '.agent-msg__bubble .chat-streaming-markdown',
  status: '.orcaterm-task-execution-status__label',
  taskItem: '.orcaterm-conversation-item',
  taskTitle: '.orcaterm-conversation-item__title',
  newChat: '.orcaterm-left-pane__new-chat',
  modelLabel: '.orcaterm-model-selector__trigger-label',
  modelTrigger: '.orcaterm-model-selector__trigger',
  modelItem: '.orcaterm-model-switcher__item',
  modelFree: '.orcaterm-model-switcher__tag.is-free',
}

const READ_ORCA = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };

  const editor = [...document.querySelectorAll(${JSON.stringify(ORCA_SELECTORS.editor)})].filter(vis)[0] || null;
  const sendBtn = [...document.querySelectorAll(${JSON.stringify(ORCA_SELECTORS.send)})].filter(vis)[0] || null;
  const newBtn = [...document.querySelectorAll(${JSON.stringify(ORCA_SELECTORS.newChat)})].filter(vis)[0] || null;
  const assistants = [...document.querySelectorAll(${JSON.stringify(ORCA_SELECTORS.assistant)})].filter(vis);
  const users = [...document.querySelectorAll(${JSON.stringify(ORCA_SELECTORS.user)})].filter(vis);
  const last = assistants[assistants.length - 1] || null;
  const body = last ? last.querySelector(${JSON.stringify(ORCA_SELECTORS.answer)}) : null;
  const statusEl = last ? last.querySelector(${JSON.stringify(ORCA_SELECTORS.status)}) : null;
  const status = statusEl ? (statusEl.innerText || '').replace(/\\s+/g, ' ').trim() : '';
  const pendingTrace = /思考中|执行中|处理中|生成中|分析中|规划中|正在/.test(status);
  const finished = !!last && !!status && !pendingTrace;

  const labels = [...document.querySelectorAll(${JSON.stringify(ORCA_SELECTORS.modelLabel)})].filter(vis);
  const model = labels.length ? (labels[0].innerText || '').trim() : '';

  const tasks = [...document.querySelectorAll(${JSON.stringify(ORCA_SELECTORS.taskItem)})]
    .filter(vis)
    .map(el => {
      const t = el.querySelector(${JSON.stringify(ORCA_SELECTORS.taskTitle)});
      return { label: ((t ? t.innerText : el.innerText) || '').trim().slice(0, 80), selected: /agent-menu-item--active/.test(String(el.className)) };
    })
    .filter(t => t.label);

  return {
    tasks,
    hasNew: !!newBtn,
    newBox: newBtn ? box(newBtn) : null,
    hasEditable: !!editor,
    editing: editor ? box(editor) : null,
    editorText: editor ? (editor.innerText || '').trim().slice(0, 200) : null,
    running: !!last && pendingTrace,
    finished,
    status,
    sendEnabled: !!(sendBtn && !/is-disabled/.test(String(sendBtn.className))),
    sendBox: sendBtn ? box(sendBtn) : null,
    turnCount: assistants.length,
    userCount: users.length,
    answer: body ? (body.innerText || '').trim() : '',
    model,
    account: '',
  };
})()`

export function cleanOrcaReply(text) {
  const junk = [
    /^深度思考$/,
    /^深度思考中/,
    /^任务已完成$/,
    /^任务已终止$/,
    /^内容由\s*AI\s*生成/,
    /^(复制|重新生成|点赞|不喜欢|分享|更多)$/,
    /^\s*\d{1,2}:\d{2}\s*$/,
  ]
  return String(text ?? '')
    .split('\n')
    .map(l => l.trim())
    // 空行留着（段落要分开），只丢纯噪声行
    .filter(l => !(l && junk.some(re => re.test(l))))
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
    if (c < 3 && !(t.label.includes(want) || want.includes(t.label))) return
    const score = c * 10 - Math.abs(t.label.length - want.length)
    if (score > bestScore) { bestScore = score; best = idx }
  })
  return best
}

export function createOrcatermChat(options = {}) {
  const cfg = {
    port: 9235,
    // 同一调试口下还有 dynamic-island.html 那个悬浮窗页面，必须只认根页（url 以 / 结尾）
    match: [/tauri\.localhost\/$/i],
    stepMs: 1200,
    replyTimeoutMs: 20 * 60_000,
    model: '',
    process: 'OrcaTerm',
    ...options,
  }
  let page = null

  const ensure = async () => {
    if (page) return page
    await waitForPort(cfg.port, 15_000).catch(() => null)
    page = await connectPage({ port: cfg.port, match: cfg.match })
    if (!page) throw Object.assign(new Error('找不到 OrcaTerm 的页面 target'), { code: 'NO_DRIVER' })
    return page
  }

  const read = async () => (await ensure()).evaluate(READ_ORCA)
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

  /** 右侧 Agent 面板被关掉时，从起始页的「OrcaTerm AI」重新打开 */
  async function openPanel() {
    const p = await ensure()
    const ok = await p.evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      if ([...document.querySelectorAll(${JSON.stringify(ORCA_SELECTORS.editor)})].filter(vis).length) return 'already';
      const cands = [...document.querySelectorAll('li, button, [role="button"], [role="menuitem"], .orcaterm-start-page__item')]
        .filter(e => /OrcaTerm\\s*AI/i.test((e.innerText || '').trim()) && vis(e));
      if (!cands.length) return 'none';
      cands[0].click();
      return 'clicked';
    })()`)
    if (ok === 'none') return false
    return until(async () => (await read()).hasEditable, { timeoutMs: 8_000, intervalMs: 500 })
  }

  async function newConversation() {
    await ensureVisible()
    if (!(await read()).hasEditable) await openPanel()
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // 左栏被起始页盖着，坐标点击会打在遮罩上，只能走 DOM click
      const hit = await (await ensure()).evaluate(`(() => {
        const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
        const el = [...document.querySelectorAll(${JSON.stringify(ORCA_SELECTORS.newChat)})].filter(vis)[0];
        if (!el) return false;
        el.click();
        return true;
      })()`)
      if (!hit) break
      // 新会话的标志：正文回到空态
      const fresh = await until(async () => {
        const s = await read()
        return !!s.hasEditable && s.turnCount === 0 && s.userCount === 0
      }, { timeoutMs: 5_000, intervalMs: 400 })
      if (fresh) return true
      await sleep(600)
    }
    if (!(await read()).hasNew) throw Object.assign(new Error('找不到「新会话」'), { code: 'GUI_TIMEOUT' })
    throw Object.assign(new Error('点了「新会话」但没切过去'), { code: 'GUI_TIMEOUT' })
  }

  async function openConversation(label) {
    if (!label) return false
    const s0 = await read()
    const idx = matchTaskIndex(s0.tasks, label)
    if (idx < 0) return false
    if (s0.tasks[idx].selected) return true
    // 同 newConversation：左栏在遮罩下面，坐标点击无效
    const hit = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const el = [...document.querySelectorAll(${JSON.stringify(ORCA_SELECTORS.taskItem)})].filter(vis)[${idx}];
      if (!el) return false;
      el.scrollIntoView({ block: 'nearest' });
      el.click();
      return true;
    })()`)
    if (!hit) return false
    const ok = await until(async () => {
      const s = await read()
      const i = matchTaskIndex(s.tasks, label)
      return i >= 0 && s.tasks[i].selected
    }, { timeoutMs: 6_000, intervalMs: 400 })
    // 选中态先翻，正文后到，等一下再返回
    if (ok) await sleep(1_000)
    return ok
  }

  const currentModel = async () => (await read()).model

  const menuOpen = async () => !!(await (await ensure()).evaluate(`(() => {
    const d = document.querySelector('.orcaterm-model-switcher__list');
    return !!(d && (d.offsetWidth || d.offsetHeight || d.getClientRects().length));
  })()`))

  async function openModelMenu() {
    if (await menuOpen()) return true
    const btn = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const t = [...document.querySelectorAll(${JSON.stringify(ORCA_SELECTORS.modelTrigger)})].filter(vis)[0];
      if (!t) return null;
      const r = t.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!btn) return false
    await clickBox(btn)
    return until(menuOpen, { timeoutMs: 6_000, intervalMs: 300 })
  }

  /** 收下拉：只能再点一次触发器 —— Escape 会把整个 Agent 面板一起关掉 */
  async function closeModelMenu() {
    if (!(await menuOpen())) return
    const btn = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const t = [...document.querySelectorAll(${JSON.stringify(ORCA_SELECTORS.modelTrigger)})].filter(vis)[0];
      if (!t) return null;
      const r = t.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (btn) await clickBox(btn)
    await sleep(500)
  }

  const MENU_ROWS = `(() => {
    const items = [...document.querySelectorAll(${JSON.stringify(ORCA_SELECTORS.modelItem)})];
    return items.map(el => ({
      raw: (el.innerText || '').replace(/\\s+/g, ' ').trim(),
      free: !!el.querySelector(${JSON.stringify(ORCA_SELECTORS.modelFree)}),
    }));
  })()`

  async function listModels() {
    await ensureVisible()
    if (!(await openPanel())) return []
    if (!(await openModelMenu())) return []
    const rows = await (await ensure()).evaluate(MENU_ROWS)
    await closeModelMenu()
    const seen = new Set()
    return rows
      .map(r => ({ name: String(r.raw).split(/\s+/)[0].replace(/(新|限时免费)$/g, '').trim(), price: r.free ? '免费' : '' }))
      .filter(m => {
        if (!m.name || seen.has(m.name)) return false
        seen.add(m.name)
        return true
      })
  }

  async function ensureModel(name = cfg.model) {
    if (!name) return true
    const cur = await currentModel()
    if (cur === name) return true
    await ensureVisible()
    if (!(await openPanel())) return false
    // 切两次以防第一次点空（下拉刚开、动画中、坐标被重排都会点空）
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!(await openModelMenu())) return false
      const box = await (await ensure()).evaluate(`(() => {
        const name = ${JSON.stringify(name)};
        const hits = [...document.querySelectorAll(${JSON.stringify(ORCA_SELECTORS.modelItem)})]
          .filter(el => ((el.innerText || '').replace(/\\s+/g, ' ').trim()).split(' ')[0] === name);
        const el = hits[0];
        if (!el) return null;
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      })()`)
      if (!box) { await closeModelMenu(); return false }
      await clickBox(box)
      const ok = await until(async () => (await currentModel()) === name, { timeoutMs: 5_000, intervalMs: 400 })
      if (ok) return true
      await closeModelMenu()
      await sleep(400)
    }
    return false
  }

  async function ask(prompt, { signal } = {}) {
    const t0 = Date.now()
    await ensureVisible()
    if (!(await read()).hasEditable) {
      const opened = await openPanel()
      if (!opened) throw Object.assign(new Error('OrcaTerm Agent 面板打不开'), { code: 'GUI_TIMEOUT' })
    }
    let s = await read()
    if (s.running) {
      const idle = await until(async () => !(await read()).running, { timeoutMs: cfg.replyTimeoutMs, intervalMs: 1500 })
      if (!idle) throw Object.assign(new Error('OrcaTerm Agent 还在跑别的任务'), { code: 'CHANNEL_NOT_IDLE' })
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
    if (!inserted) throw Object.assign(new Error('插入后发送键仍不可点'), { code: 'GUI_TIMEOUT' })

    const s2 = await read()
    if (!s2.sendBox) throw Object.assign(new Error('发送按钮不可点'), { code: 'GUI_TIMEOUT' })
    await clickBox(s2.sendBox)

    const sent = async () => {
      const cur = await read()
      return !cur.editorText || cur.turnCount > baseTurns || cur.userCount > baseUsers || cur.running
    }
    if (!(await until(sent, { timeoutMs: 8_000, intervalMs: 500 }))) {
      const again = await read()
      if (again.sendBox) await clickBox(again.sendBox)
      if (!(await until(sent, { timeoutMs: 5_000, intervalMs: 500 }))) {
        for (const type of ['rawKeyDown', 'keyUp']) {
          await p.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: 13, key: 'Enter', code: 'Enter' })
        }
        const ok = await until(sent, { timeoutMs: 6_000, intervalMs: 500 })
        // 发不出去要当场报，否则 GUI 里任务没开始、Bot 却干等到超时
        if (!ok) {
          const blocker = await blockerAt(p, (await read()).sendBox)
          throw Object.assign(new Error(blockedMessage('OrcaTerm', blocker)), { code: 'SEND_FAILED' })
        }
      }
    }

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
      if (cur.turnCount <= baseTurns) continue
      if (!cur.finished || cur.running) {
        still = 0
        // running 偶尔不回落：文本几十秒没动就别等了
        if (cur.answer && cur.answer === answer) { quiet += 1; if (quiet >= 20) break }
        else { quiet = 0; answer = cur.answer || answer }
        continue
      }
      const now = cur.answer
      if (now && now === answer) {
        still += 1
        if (still >= 2) break
      } else {
        answer = now
        still = 0
      }
    }

    const end = await read()
    return {
      text: cleanOrcaReply(end.answer || answer) || '（OrcaTerm 没有返回文字，可能只执行了命令）',
      conversationLabel: end.tasks.find(t => t.selected)?.label ?? end.tasks[0]?.label ?? '',
      minutes: (Date.now() - t0) / 60_000,
    }
  }

  /** 登录：面板里能开到输入框就算可用；出现扫码/登录墙算未登录 */
  async function loginStatus() {
    await ensureVisible()
    const has = (await read()).hasEditable
    const wall = await (await ensure()).evaluate(`(() => {
      const body = document.body.innerText || '';
      return /扫码登录|手机号登录|登录\\/注册|立即登录/.test(body);
    })()`)
    if (has) return { ok: true, signedIn: true, account: '', plan: '' }
    if (wall) return { ok: true, signedIn: false, account: '', plan: '' }
    await openPanel().catch(() => null)
    return { ok: true, signedIn: (await read()).hasEditable, account: '', plan: '' }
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
