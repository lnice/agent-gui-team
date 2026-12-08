/**
 * Marvis（腾讯「马维斯」AI 管家）驱动。
 *
 * 和别的 GUI 不一样：它的主进程是被 V8 字节码保护的 Electron 应用，
 * `--remote-debugging-port` 传进去不生效（监听表里根本没有那个口），
 * 只有 `--inspect=<port>` 能把主进程的调试口打开。
 *
 * 所以这里不走 CDP 的 Page 域，而是连主进程的 Node inspector，借
 * `BrowserWindow.getAllWindows()[0].webContents.executeJavaScript()` 在页面里跑 JS。
 * 对上层来说仍然是「读页面 / 点按钮 / 发消息」，只是通道换了。
 *
 * 页面（https://marvis-client.yyb.qq.com/）用的是 Semi Design：
 *   输入框   .ProseMirror（tiptap 富文本，execCommand('insertText') 能写进去）
 *   发送     button[class*="footer-action-send"]
 *   助手消息 .semi-ai-chat-dialogue-content-no-bubble
 *   会话项   ._conversationTitle_*（点父级切换）
 *   新建     ._newChatRow_*
 */
import { approvalBusy } from './approval.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

/** inspector 口没有 /json/version，只有 /json/list，所以自己轮询 */
const waitInspect = async (port, timeoutMs = 15_000) => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })
      if (res.ok) return await res.json()
    } catch { /* 还没起来 */ }
    if (Date.now() > deadline) return null
    await sleep(500)
  }
}

export const CHAT_SELECTORS = {
  editor: '.ProseMirror',
  send: 'button[class*="footer-action-send"]',
  assistant: '.semi-ai-chat-dialogue-content-no-bubble',
  user: '.semi-ai-chat-dialogue-content-userBubble',
  conversationTitle: '[class*="_conversationTitle_"] [class*="_conversationTitleText_"]',
  newChat: '[class*="_newChatRow_"]',
  modelSelector: '.ModelSelector',
}

export function createChatGui(options = {}) {
  const cfg = {
    port: 9237,
    stepMs: 900,
    replyTimeoutMs: 30 * 60_000,
    ...options,
  }

  let conn = null

  const ensure = async () => {
    if (conn) return conn
    let list = await waitInspect(cfg.port, 15_000)
    if (list === null) {
      throw Object.assign(new Error(`连不上 Marvis 的调试口 127.0.0.1:${cfg.port}（要先带 --inspect=${cfg.port} 冷启动）`), { code: 'NO_DRIVER' })
    }
    const target = (Array.isArray(list) ? list : []).find(t => t.webSocketDebuggerUrl)
    if (!target) throw Object.assign(new Error('Marvis 调试口没有可用的 target'), { code: 'NO_DRIVER' })

    const ws = new WebSocket(target.webSocketDebuggerUrl)
    let seq = 0
    const pending = new Map()
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
    ws.addEventListener('message', (event) => {
      const m = JSON.parse(event.data)
      if (!m.id || !pending.has(m.id)) return
      const { resolve, reject } = pending.get(m.id)
      pending.delete(m.id)
      m.error ? reject(new Error(m.error.message)) : resolve(m.result)
    })
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', () => reject(Object.assign(new Error('Marvis 调试口握手失败'), { code: 'NO_DRIVER' })), { once: true })
    })
    await send('Runtime.enable')
    conn = { ws, send }
    return conn
  }

  /** 在渲染进程里跑一段 JS：借主进程的 executeJavaScript 过去 */
  const evaluate = async (code) => {
    const { send } = await ensure()
    const wrapped = `(async () => {
      const { BrowserWindow } = process.mainModule.require('electron')
      const wins = BrowserWindow.getAllWindows()
      const win = wins.find(w => String(w.webContents.getURL()).includes('marvis-client')) || wins.find(w => w.isVisible()) || wins[0]
      if (!win) throw new Error('Marvis 没有窗口')
      return await win.webContents.executeJavaScript(${JSON.stringify(code)})
    })()`
    const res = await send('Runtime.evaluate', { expression: wrapped, returnByValue: true, awaitPromise: true })
    if (res.exceptionDetails) {
      const detail = res.exceptionDetails.exception?.description ?? res.exceptionDetails.text
      throw new Error(`页面执行失败：${String(detail).split('\n')[0]}`)
    }
    return res.result?.value
  }

  /** 在主进程上下文里直接跑一段 JS（要碰 BrowserWindow 时用） */
  const mainEval = async (code) => {
    const { send } = await ensure()
    const res = await send('Runtime.evaluate', { expression: code, returnByValue: true, awaitPromise: true })
    if (res.exceptionDetails) {
      const detail = res.exceptionDetails.exception?.description ?? res.exceptionDetails.text
      throw new Error(`主进程执行失败：${String(detail).split('\n')[0]}`)
    }
    return res.result?.value
  }

  /** 定位 Marvis 那个窗口（主进程侧） */
  const WIN_OF = `const { BrowserWindow } = process.mainModule.require('electron')
const __wins = BrowserWindow.getAllWindows()
const win = __wins.find(w => String(w.webContents.getURL()).includes('marvis-client')) || __wins.find(w => w.isVisible()) || __wins[0]`

  /**
   * 把窗口亮出来并聚焦。
   *
   * 这一步不能省：窗口被最小化或隐藏时（"发完缩回任务栏"就会造成），页面处于
   * 不可见状态，DOM 的 focus() 不生效、activeElement 根本不是输入框，
   * execCommand 和 insertText 都会被直接吞掉——表现就是
   * "Marvis 的输入框没找到或写不进去"。真机上 visible=false 时必然复现。
   */
  const ensureVisible = () => mainEval(`(async () => {
  ${WIN_OF}
  if (!win) throw new Error('Marvis 没有窗口')
  if (win.isMinimized()) win.restore()
  if (!win.isVisible()) win.show()
  win.focus()
  win.webContents.focus()
  await new Promise(r => setTimeout(r, 400))
  return win.isVisible()
})()`)

  /** 页面内：点一下编辑器、聚焦、把光标放到末尾 */
  const FOCUS_EDITOR = `(() => {
  const ed = document.querySelector('.ProseMirror');
  if (!ed) return false;
  ed.click();
  ed.focus();
  const sel = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(ed);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
  return document.activeElement === ed;
})()`

  const EDITOR_LEN = `(document.querySelector('.ProseMirror')?.innerText || '').trim().length`

  const READ_CHAT = `(() => {
  const q = ${JSON.stringify(CHAT_SELECTORS)};
  const textOf = el => (el ? (el.innerText || '').trim() : '');
  // 一条回答会被拆成几块（思考过程、正文，还夹着空块），只看最后一块非空的
  const blocks = [...document.querySelectorAll(q.assistant)].map(textOf).filter(Boolean);
  // 按文档顺序排一遍，定位「最后一条用户消息」：只有它之后的助手块才属于本轮答题。
  // 整体取「最后一块」会踩一个坑——切会话时历史是异步重渲染的，读早了看到的是上一轮的
  // 答案，等历史画完文本"变了"，就被当成新回答返回（16:06 那个 TapTap 问题就是这样）。
  const ordered = [...document.querySelectorAll(q.assistant + ',' + q.user)];
  let lastUserAt = -1;
  ordered.forEach(function (el, i) { if (el.matches(q.user)) lastUserAt = i; });
  const afterUser = lastUserAt >= 0
    ? ordered.slice(lastUserAt + 1).filter(function (el) { return el.matches(q.assistant); }).map(textOf).filter(Boolean)
    : [];
  const cards = [...document.querySelectorAll(q.conversationTitle)].map(function (el) {
    const row = el.closest('[class*="_conversationItem_"]') || el.parentElement;
    return { label: textOf(el), selected: row ? /(?:^|\\s)_active_/.test(String(row.className || '')) : false };
  });
  const sendBtn = document.querySelector(q.send);
  // 有用户消息就只认它之后那一块；没有用户消息（空会话/新对话）才退回整体最后一块
  const round = lastUserAt >= 0
    ? (afterUser.length ? afterUser[afterUser.length - 1] : '')
    : (blocks.length ? blocks[blocks.length - 1] : '');
  return {
    text: round,
    allText: (document.body.innerText || ''),
    cards: cards,
    busy: sendBtn ? !/send-disabled/.test(String(sendBtn.className || '')) : false,
    hasEditor: !!document.querySelector(q.editor),
    userCount: document.querySelectorAll(q.user).length,
    afterLen: afterUser.reduce(function (n, s) { return n + s.length; }, 0),
  };
})()`

  const read = async () => evaluate(READ_CHAT)

  /**
   * 等界面静下来：连续两次采样（用户消息数 + 本轮文本长度）一致才返回。
   * 切会话之后历史是异步画的，静睡固定毫秒数迟早会被更慢的一次打脸——
   * ask 开头取基准前必须先过这一道，否则会读到空串。
   */
  const settled = async (maxMs = 3_000) => {
    const t0 = Date.now()
    let prev = await read().catch(() => null)
    let same = 0
    while (Date.now() - t0 < maxMs) {
      await sleep(400)
      const now = await read().catch(() => null)
      const keyOf = s => (s ? `${s.userCount}|${s.text.length}|${s.afterLen}` : '')
      if (now && keyOf(now) === keyOf(prev)) same += 1
      else same = 0
      prev = now
      if (same >= 1 && now?.hasEditor) return now
    }
    return prev
  }

  /**
   * 点完会话卡不等于切完了。等「选中的卡变成目标 label」且内容不再跳动，
   * 最多等 8 秒；等不到就把当前状态交回去，由上层按原逻辑继续。
   */
  const waitOpened = async (label, maxMs = 8_000) => {
    const t0 = Date.now()
    let prevKey = ''
    let same = 0
    for (;;) {
      const s = await read().catch(() => null)
      const active = (s?.cards ?? []).find(c => c.selected)?.label ?? ''
      const key = `${active}|${s?.userCount ?? 0}|${s?.text.length ?? 0}|${s?.afterLen ?? 0}`
      if (active === label) {
        if (key === prevKey) same += 1
        else same = 0
        prevKey = key
        if (same >= 1) return s
      } else {
        same = 0
        prevKey = key
      }
      if (Date.now() - t0 > maxMs) return s
      await sleep(400)
    }
  }

  /**
   * 往输入框写一句话。走主进程的 webContents.insertText —— 它是真实输入通道，
   * ProseMirror 认；页面里的 execCommand('insertText') 在窗口不可见时会被吞掉。
   * 写之前先确保窗口可见并聚焦，否则 activeElement 不是编辑器，写了也白写。
   */
  const typeInto = async (text) => {
    await ensureVisible()
    return mainEval(`(async () => {
  ${WIN_OF}
  if (!win) return false
  const focused = await win.webContents.executeJavaScript(${JSON.stringify(FOCUS_EDITOR)})
  if (!focused) return false
  win.webContents.insertText(${JSON.stringify(String(text ?? ''))})
  await new Promise(r => setTimeout(r, 350))
  return (await win.webContents.executeJavaScript(${JSON.stringify(EDITOR_LEN)})) > 0
})()`)
  }

  const clickSend = async () => {
    await ensureVisible()
    return evaluate(`(() => {
    const b = document.querySelector(${JSON.stringify(CHAT_SELECTORS.send)});
    if (!b) return 'no-button';
    if (/send-disabled/.test(String(b.className || ''))) return 'disabled';
    b.click();
    return 'ok';
  })()`)
  }

  const newConversation = async () => {
    const ok = await evaluate(`(() => {
      const row = document.querySelector(${JSON.stringify(CHAT_SELECTORS.newChat)});
      if (!row) return false;
      row.click();
      return true;
    })()`)
    if (ok) await sleep(600)
    return !!ok
  }

  const conversations = async () => (await read()).cards

  const openConversation = async (label) => {
    if (!label) return false
    // 已经是它就别点了（点一下会把历史滚动条重置）
    const current = await conversations().catch(() => [])
    if (current.some(c => c.selected && c.label === label)) return true
    const ok = await evaluate(`(() => {
      const want = ${JSON.stringify(String(label))};
      const nodes = [...document.querySelectorAll(${JSON.stringify(CHAT_SELECTORS.conversationTitle)})];
      const hit = nodes.find(function (e) { return (e.innerText || '').trim() === want; })
        || nodes.find(function (e) { return (e.innerText || '').trim().indexOf(want) >= 0; });
      if (!hit) return false;
      const row = hit.closest('[class*="_conversationItem_"]') || hit.parentElement || hit;
      row.click();
      return true;
    })()`)
    if (ok) await waitOpened(String(label))
    return !!ok
  }

  const currentModel = async () => evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(CHAT_SELECTORS.modelSelector)});
    return el ? (el.innerText || '').replace(/\\s+/g, ' ').trim() : '';
  })()`)

  /**
   * Marvis 只让选「省心组合」（后台自己挑 Hy4 / DeepSeek V4.1 flash），
   * 其它要自己去"配置自定义模型"，没有可枚举的清单 —— 所以不切换，只报一项。
   */
  const listModels = async () => [{ id: 'auto', name: '省心组合' }]
  const ensureModel = async () => true

  const loginStatus = async () => {
    const info = await evaluate(`(() => {
      const nick = document.querySelector('[class*="_nickname_"]');
      const profile = document.querySelector('[class*="_userProfile_"]');
      const loginForm = !!document.querySelector('input[type="password"], [class*="loginForm"], [class*="qrLogin"]');
      return { name: nick ? (nick.innerText || '').trim() : '', hasProfile: !!profile, loginForm: loginForm };
    })()`)
    if (!info || info.loginForm) return { ok: true, signedIn: false, account: '', plan: '' }
    return { ok: true, signedIn: !!(info.hasProfile || info.name), account: info.name || '', plan: '' }
  }

  /**
   * 等这一轮答完：本轮的助手消息非空，且连续两次采样不变。
   *
   * `baseUsers` 是提问前的用户气泡数，是这里唯一的硬门槛：新问题没进会话之前，
   * 页面上的字全是历史，无论怎么"变化"都不算答题（切会话时历史重渲染会让文本
   * 从空变成上一轮答案，正是靠这一条挡住的）。
   */
  const waitReply = async (before, { signal, timeoutMs, baseUsers = 0 }) => {
    let deadline = Date.now() + timeoutMs
    let last = ''
    let stable = 0
    for (;;) {
      if (signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' })
      // 授权弹窗挂着时它在等人，不是在跑：别让"文字不变"被判成答完
      if (approvalBusy()) { deadline += 2_000; stable = 0 }
      const state = await read().catch(() => null)
      const text = state?.text ?? ''
      const users = state?.userCount ?? 0
      if (users > baseUsers && text && text !== before) {
        if (text === last) stable += 1
        else { stable = 0; last = text }
        if (stable >= 2) return { text, cards: state.cards }
      }
      if (Date.now() > deadline) {
        if (last && users > baseUsers) return { text: last, cards: state?.cards ?? [] }
        throw Object.assign(new Error('Marvis 超时未答完'), { code: 'GUI_TIMEOUT' })
      }
      await sleep(2000)
    }
  }

  const ask = async (prompt, { signal, timeoutMs = cfg.replyTimeoutMs } = {}) => {
    const t0 = Date.now()
    // 先等界面静下来再取基准。切会话之后历史还在画，这时读到的可能是空串，
    // 于是后面「文本变了就算答完」会把随后渲染出来的上一轮答案当成新回答。
    const pre = await settled(3_000)
    const before = pre?.text ?? ''
    const baseUsers = pre?.userCount ?? 0
    const typed = await typeInto(prompt)
    if (!typed) throw Object.assign(new Error('Marvis 的输入框没找到或写不进去'), { code: 'NO_DRIVER' })
    await sleep(cfg.stepMs)
    const sent = await clickSend()
    if (sent !== 'ok') throw Object.assign(new Error(`Marvis 没能发送（${sent}）`), { code: 'SEND_FAILED' })

    const { text, cards } = await waitReply(before, { signal, timeoutMs, baseUsers })
    // Marvis 会拿首条消息自动给会话起名，名字在答完之后还会再改一次，
    // 所以等一拍再读列表，取「当前会话（_active_）」那一项的标题，
    // 上层下次靠它切回这张会话才不会错位。
    await sleep(1200)
    const after = await conversations().catch(() => cards ?? [])
    const active = (after ?? []).find(c => c.selected)
    const label = active?.label ?? cards?.[0]?.label ?? ''
    return {
      text: text || '（Marvis 没有返回文字）',
      conversationLabel: label,
      minutes: (Date.now() - t0) / 60_000,
    }
  }

  return {
    read,
    raw: () => ensure(),
    newConversation,
    openConversation,
    conversations,
    /** 让上层 ACP 按这一轮的真实预算等，而不是写死 10 分钟 */
    replyTimeoutMs: cfg.replyTimeoutMs,
    currentModel,
    listModels,
    ensureModel,
    loginStatus,
    ask,
    close() {
      try { conn?.ws.close() } catch { /* ignore */ }
      conn = null
    },
  }
}
