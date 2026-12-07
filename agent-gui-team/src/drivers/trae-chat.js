/**
 * Trae CN 的会话级驱动：和 workbuddy-chat.js 对外接口一致，
 * 上层（LLM 适配器 / ACP / 通道池）不需要知道底下是哪个 GUI。
 *
 * 真机摸出来的桩（Trae CN 1.107.1 / Electron 39 / Chrome 142，CDP 9224）：
 *   输入框   [contenteditable="true"]（.chat-input-v2-input-box-editable，必须 Input.insertText）
 *   发送     button.chat-input-v2-send-button
 *   新建任务  button[aria-label="新建任务"]
 *   任务列表  .taskItem（.taskText 是标题，选中态 class 含 taskItemSelected）
 *   一轮消息  .turn（里面 .turn__user-message + 若干 [data-item-type]）
 *   正在跑    [data-item-type="task:tail"]（界面上就是"思考中"那一行）
 *   回答      [data-item-type="plan-item:toolcall"][data-toolcall-type="finish"]
 *             里的 .markdown-renderer
 *   排队提醒   [data-item-type="agent:notification"] 里出现"排队提醒/请求量较高"
 *  模型选择  .core-model-select-trigger → .core-model-select-model-list 里点条目
 *
 * 与 WorkBuddy 的最大不同：Trae 是码农向 IDE，回答不是"聊天气泡"而是
 * "任务计划条目"，还夹着工具调用；所以只认 toolcall-type=finish 的那条。
 */
import { connectPage, waitForPort, until } from './cdp.js'
import { approvalBusy } from './approval.js'
import { showWindow } from './win-focus.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export const TRAE_SELECTORS = {
  editable: '[contenteditable="true"]',
  send: '.chat-input-v2-send-button',
  newTask: 'button[aria-label="新建任务"]',
  taskItem: '.taskItem',
  taskText: '.taskText',
  turn: '.turn',
  tail: '[data-item-type="task:tail"]',
  finish: '[data-toolcall-type="finish"]',
  notice: '[data-item-type="agent:notification"]',
  modelTrigger: '.core-model-select-trigger',
  modelList: '.core-model-select-model-list',
  modelItem: '.core-model-select-model-item',
}

/**
 * TRAE 国际版（Solo 页）与 Trae CN 共用一部分类名，但：
 *   · 任务行还是 .taskItem / .taskText / taskItemSelected
 *   · 消息还是 .turn，但回答不在 `toolcall=finish` 里，而是在
 *     .turn__agent-message（.turn__agent-row--response）里
 *   · 同端口还挂着 floatingButton.html，match 必须收到 'solo/solo'
 */
export const TRAE_SOLO_SELECTORS = {
  ...TRAE_SELECTORS,
  answer: '.turn__agent-message',
}

/** 一屏读全 */
const buildReadTrae = (sel, answerSelector) => `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const q = ${JSON.stringify(sel)};
  const ANSWER = ${JSON.stringify(answerSelector || '')};
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };
  const txt = el => (el.innerText || '').replace(/\\s+/g, ' ').trim();

  const tasks = [...document.querySelectorAll(q.taskItem)].filter(vis).map(el => ({
    label: txt(el.querySelector(q.taskText) || el).slice(0, 80),
    selected: /taskItemSelected/.test((el.className || '').toString()),
  }));

  const editable = [...document.querySelectorAll(q.editable)].find(vis) || null;
  const send = [...document.querySelectorAll(q.send)].find(vis) || null;
  const newBtn = [...document.querySelectorAll(q.newTask)].find(vis) || null;

  const turns = [...document.querySelectorAll(q.turn)].filter(vis);
  const last = turns[turns.length - 1] || null;
  const tail = [...document.querySelectorAll(q.tail)].filter(vis);

  // 回答：CN 版只要"完成卡"；国际版 Solo 页直接读 agent-message
  const finishes = last ? (ANSWER
    ? [...last.querySelectorAll(ANSWER)].map(el => {
        // 去掉 "TRAE" 抬头、时间、操作栏
        const clone = el.cloneNode(true);
        clone.querySelectorAll(q.notice, '.agent-message__header, .latest-assistant-bar, .assistant-action-bar').forEach(n => n.remove());
        return (clone.innerText || '').trim();
      }).filter(Boolean)
    : [...last.querySelectorAll(q.finish)].map(el => {
        const md = el.querySelector('.markdown-renderer') || el;
        return (md.innerText || '').trim();
      }).filter(Boolean)) : [];

  const notices = last ? [...last.querySelectorAll(q.notice)].map(txt).filter(Boolean) : [];
  const model = document.querySelector(q.modelTrigger);

  return {
    tasks,
    hasNew: !!newBtn,
    newBox: newBtn ? box(newBtn) : null,
    hasEditable: !!editable,
    sendEnabled: !!(send && !send.disabled && send.getAttribute('aria-disabled') !== 'true'),
    sendBox: send ? box(send) : null,
    editing: editable ? box(editable) : null,
    editorText: editable ? (editable.innerText || '').trim().slice(0, 200) : null,
    running: tail.length > 0 || !!document.querySelector('button[aria-label*="停止"], button[aria-label*="中断"]'),
    turnCount: turns.length,
    lastTurnText: last ? (last.innerText || '').slice(-4000) : '',
    answer: finishes.join('\\n\\n'),
    notices,
    model: model ? (model.innerText || '').replace(/\\s+/g, ' ').trim() : '',
  };
})()`

const QUEUE_RE = /排队|请求量较高|排在你前面|排队中/

/**
 * 模型条目原文 → { name, note, price }（实现放在 model-label.js，两份 GUI 共用）
 * 例："DeepSeek-V4.1-Flash 闲时折扣 0.06x" → { name: 'DeepSeek-V4.1-Flash', note: '闲时折扣', price: '0.06x' }
 */
import { parseModelLabel } from './model-label.js'
export { parseModelLabel }

/** 从回答里剔掉 Trae 自己的尾巴（"由 AI 生成 8%"之类）；空行要留着，它管分段 */
export function cleanTraeReply(text) {
  const lines = String(text ?? '').split('\n')
  const junk = [
    /^由\s*AI\s*生成/,
    /^\s*\d{1,2}:\d{2}\s*$/,
    /^\s*TRAE\s*$/,
    /^异常打断$/,
    // 纯数字不能当垃圾：回答本身可能就是"1"（WorkBuddy 那边踩过一次，这里别再踩）
  ]
  const kept = lines.filter(l => !junk.some(re => re.test(l)))
  // Solo 页的抬头/打断栏是行内的，会粘在正文前后
  return kept.join('\n')
    .replace(/^\s*TRAE\s*/, '')
    .replace(/异常打断/g, '')
    .replace(/由\s*AI\s*生成\s*$/, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 按标题找任务行（标题是 Trae 自动起的，可能被改写，所以有三级退化） */
export function matchTaskIndex(tasks, label) {
  const list = Array.isArray(tasks) ? tasks : []
  const want = String(label || '').trim()
  if (!want) return -1
  let i = list.findIndex(t => t.label === want)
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

export function createTraeChat(options = {}) {
  const cfg = {
    port: 9224,
    match: 'TRAE',
    stepMs: 700,
    replyTimeoutMs: 30 * 60_000,
    model: 'DeepSeek-V4.1-Flash',
    process: 'Trae CN',
    sel: TRAE_SELECTORS,
    ...options,
  }
  const sel = { ...TRAE_SELECTORS, ...(cfg.sel || {}) }
  const READ_TRAE = buildReadTrae(sel, sel.answer)
  let page = null

  const ensure = async () => {
    if (page) return page
    await waitForPort(cfg.port, 15_000).catch(() => null)
    page = await connectPage({ port: cfg.port, match: cfg.match })
    if (!page) throw Object.assign(new Error(`找不到 ${cfg.process} 的页面 target`), { code: 'NO_DRIVER' })
    return page
  }

  const read = async () => (await ensure()).evaluate(READ_TRAE)

  /**
   * 窗口被最小化/遮住时 don't 渲染新的消息条目（虚拟列表高度为 0），
   * 但消息其实已经发出去了 —— 会把"成功"误判成"没回应"。投递前先亮窗口。
   */
  const visible = async () => (await (await ensure()).evaluate(`(() => document.visibilityState)()`)) === 'visible'

  async function ensureVisible() {
    if (await visible()) return true
    // 先"恢复但不抢焦点"，用户正在别的窗口打字时不会被打断
    showWindow(cfg.process)
    if (await until(visible, { timeoutMs: 4_000, intervalMs: 400 })) return true
    // 还不行才退一步提到前台
    showWindow(cfg.process, { activate: true })
    return until(visible, { timeoutMs: 4_000, intervalMs: 400 })
  }

  const clickBox = async (box) => {
    const p = await ensure()
    for (const type of ['mousePressed', 'mouseReleased']) {
      await p.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
    }
  }

  /** 点页面里的某个元素（按选择器 + 文本） */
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

  /** 把模型切到指定款（只在当前不是它的时候动） */
  async function ensureModel(name = cfg.model) {
    if (!name) return true
    await ensureVisible()
    const s0 = await read()
    if (s0.model && s0.model.includes(name)) return true
    if (!(await clickBy(TRAE_SELECTORS.modelTrigger))) return false
    const p = await ensure()
    const ok = await until(async () => {
      const n = await p.evaluate(`(() => [...document.querySelectorAll(${JSON.stringify(TRAE_SELECTORS.modelItem)})].filter(e => e.offsetHeight).length)()`)
      return n > 0
    }, { timeoutMs: 5_000, intervalMs: 300 })
    if (!ok) return false

    // 列表行很多、盒子只有 276px 高，超出盒子的行虽然挂载了，但按坐标点会点到盒子外面
    // （真机上就点到了输入框/发送键）。所以每次都"滚到中心 → 重新量 → 确认在盒子里"。
    const probe = () => p.evaluate(`(() => {
      const items = [...document.querySelectorAll(${JSON.stringify(TRAE_SELECTORS.modelItem)})];
      const txt = e => (e.innerText || '').replace(/\\s+/g, ' ').trim();
      const name = ${JSON.stringify(name)};
      const el = items.find(e => { const t = txt(e); return t === name || t.startsWith(name + ' '); });
      if (!el) return { found: false };
      el.scrollIntoView({ block: 'center' });
      const list = document.querySelector(${JSON.stringify(TRAE_SELECTORS.modelList)});
      const lr = list ? list.getBoundingClientRect() : null;
      const r = el.getBoundingClientRect();
      const inside = !!lr && r.top >= lr.top - 2 && r.bottom <= lr.bottom + 2 && r.height > 0;
      return { found: true, inside, text: txt(el), x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), listTop: lr ? Math.round(lr.top) : -1, listBottom: lr ? Math.round(lr.bottom) : -1 };
    })()`)

    let hit = null
    for (let i = 0; i < 8; i += 1) {
      const r = await probe()
      if (r.found && r.inside) { hit = r; break }
      if (r.found && !r.inside) {
        // scrollIntoView 没把它弄进盒子（自定义滚动容器），手动挪一段再量
        await p.evaluate(`(() => {
          const list = document.querySelector(${JSON.stringify(TRAE_SELECTORS.modelList)});
          const items = [...document.querySelectorAll(${JSON.stringify(TRAE_SELECTORS.modelItem)})];
          const txt = e => (e.innerText || '').replace(/\\s+/g, ' ').trim();
          const el = items.find(e => { const t = txt(e); return t === ${JSON.stringify(name)} || t.startsWith(${JSON.stringify(name)} + ' '); });
          if (!list || !el) return false;
          const delta = el.getBoundingClientRect().top - (list.getBoundingClientRect().top + list.clientHeight / 2);
          list.scrollTop += delta;
          return true;
        })()`)
      } else {
        // 压根没挂载：往下滚一屏
        const moved = await p.evaluate(`(() => {
          const l = document.querySelector(${JSON.stringify(TRAE_SELECTORS.modelList)});
          if (!l) return false;
          const before = l.scrollTop;
          l.scrollTop = Math.min(l.scrollHeight, l.scrollTop + Math.max(80, l.clientHeight - 40));
          return l.scrollTop > before;
        })()`)
        if (!moved) break
      }
      await sleep(350)
    }
    if (!hit) {
      // 找不到就把下拉收起来，别留在屏幕上
      for (const type of ['rawKeyDown', 'keyUp']) {
        await p.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' })
      }
      return false
    }

    await sleep(300)
    const box = await p.evaluate(`(() => {
      const items = [...document.querySelectorAll(${JSON.stringify(TRAE_SELECTORS.modelItem)})];
      const txt = e => (e.innerText || '').replace(/\\s+/g, ' ').trim();
      const el = items.find(e => { const t = txt(e); return t === ${JSON.stringify(name)} || t.startsWith(${JSON.stringify(name)} + ' '); });
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) return false
    await clickBox(box)
    return until(async () => (await read()).model.includes(name), { timeoutMs: 8_000, intervalMs: 400 })
  }

  /**
   * 读现在用的是哪款模型（不用开面板，触发按钮上就写着）。
   * 返回原文，例如 "DeepSeek-V4.1-Flash"。
   */
  async function currentModel() {
    return (await read()).model
  }

  /**
   * 读可选的模型清单：点开下拉 → 边滚边收（列表是虚拟滚动，一次只能看到 7 条）→ 关掉。
   * 返回 [{ name, note, price, raw }]，例如
   *   { name: 'DeepSeek-V4.1-Flash', note: '闲时折扣', price: '0.06x' }
   * 只读不动选择；如果下拉本来就是开着的，读完不复原（本来就是开着的）。
   */
  async function listModels() {
    await ensureVisible()
    const p = await ensure()
    const opened = await p.evaluate(`(() => { const l = document.querySelector(${JSON.stringify(TRAE_SELECTORS.modelList)}); return !!(l && (l.offsetHeight || l.getClientRects().length)) })()`)
    if (!opened) {
      if (!(await clickBy(TRAE_SELECTORS.modelTrigger))) return []
      const ready = await until(async () => (await p.evaluate(`(() => [...document.querySelectorAll(${JSON.stringify(TRAE_SELECTORS.modelItem)})].filter(e => e.offsetHeight).length)()`)) > 0, { timeoutMs: 6_000, intervalMs: 300 })
      if (!ready) return []
    }

    const seen = new Map()
    for (let i = 0; i < 12; i += 1) {
      const items = await p.evaluate(`(() => [...document.querySelectorAll(${JSON.stringify(TRAE_SELECTORS.modelItem)})].map(e => (e.innerText || '').replace(/\\s+/g, ' ').trim()).filter(Boolean))()`)
      items.forEach(t => seen.set(t, 1))
      const moved = await p.evaluate(`(() => {
        const l = document.querySelector(${JSON.stringify(TRAE_SELECTORS.modelList)});
        if (!l) return false;
        const before = l.scrollTop;
        l.scrollTop = Math.min(l.scrollHeight, l.scrollTop + Math.max(80, l.clientHeight - 40));
        return l.scrollTop > before;
      })()`)
      await sleep(320)
      if (!moved) break
    }

    if (!opened) {
      for (const type of ['rawKeyDown', 'keyUp']) {
        await p.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' })
      }
      await sleep(300)
    }
    return [...seen.keys()].map(parseModelLabel)
  }

  /** 新建一个干净任务 */  async function newConversation() {
    const s0 = await read()
    if (!s0.hasNew) throw Object.assign(new Error('找不到「新建任务」按钮'), { code: 'GUI_TIMEOUT' })
    await clickBox(s0.newBox)
    const ok = await until(async () => {
      const s = await read()
      return s.turnCount === 0
    }, { timeoutMs: 15_000, intervalMs: 400 })
    if (!ok) throw Object.assign(new Error('新建任务没反应'), { code: 'GUI_TIMEOUT' })
    await sleep(500)
    return true
  }

  /** 按标题切任务；找不到返回 false */
  async function openConversation(label) {
    if (!label) return false
    const s0 = await read()
    const idx = matchTaskIndex(s0.tasks, label)
    if (idx < 0) return false
    if (s0.tasks[idx].selected) return true
    const box = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const el = [...document.querySelectorAll(${JSON.stringify(TRAE_SELECTORS.taskItem)})].filter(vis)[${idx}];
      if (!el) return null;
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
      await newConversation()
      s = await read()
    }
    if (s.running) {
      const idle = await until(async () => !(await read()).running, { timeoutMs: 300_000, intervalMs: 1000 })
      if (!idle) throw Object.assign(new Error('Trae 一直在跑，别的会话还没结束'), { code: 'CHANNEL_NOT_IDLE' })
      s = await read()
    }

    // 模型不在这里切：上层（ACP 的 deliver）已按 Bot 详情里选的那款切过。
    // 这里再拿 cfg.model 兜底一次，会把用户选的模型覆盖回默认
    // —— Trae 选好 Kuka-T，一投递又变回 DeepSeek-V4.1-Flash 就是这么来的。
    const baseTurns = s.turnCount
    const p = await ensure()

    // 输入框会随布局漂，插不进去就重新取几何再试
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
    if (!inserted) throw Object.assign(new Error('插入后发送按钮仍不可点'), { code: 'GUI_TIMEOUT' })

    const s2 = await read()
    if (!s2.sendBox) throw Object.assign(new Error('发送按钮不可点'), { code: 'GUI_TIMEOUT' })
    await clickBox(s2.sendBox)

    // 等它说完：先看到"思考中"（task:tail），再等它消失且完成卡出现
    let sawRunning = false
    let answer = ''
    let still = 0
    let quiet = 0
    let notices = []
    let deadline = Date.now() + cfg.replyTimeoutMs
    while (Date.now() < deadline) {
      if (signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' })
      await sleep(cfg.stepMs)
      // 授权弹窗挂着时 GUI 不亮"运行中"，不能当成答完；顺延 deadline 等于暂停计时
      if (approvalBusy()) { deadline += cfg.stepMs; still = 0; quiet = 0; continue }
      const cur = await read()
      // 发出去之后窗口被最小化了：内容在，但列表不渲染，重新亮一下窗口
      if (cur.turnCount === baseTurns && Date.now() - t0 > 8_000 && !(await visible())) {
        await ensureVisible()
        continue
      }

      notices = cur.notices
      const queued = notices.some(n => QUEUE_RE.test(n))
      if (queued) {
        throw Object.assign(new Error(`Trae 排队中：${notices.find(n => QUEUE_RE.test(n)).slice(0, 120)}`), { code: 'GUI_FAILED' })
      }

      if (cur.running) {
        sawRunning = true
        still = 0
        // running 偶尔不回落（停止按钮残留、状态滞后）：文本几十秒没动就别等了
        if (cur.answer && cur.answer === answer) { quiet += 1; if (quiet >= 20) break }
        else { quiet = 0; answer = cur.answer || answer }
        continue
      }
      if (cur.turnCount > baseTurns && !cur.running) {
        const now = cur.answer
        if (now && now === answer) {
          still += 1
          if (still >= 2) break
        } else {
          answer = now
          still = 0
        }
      }
      // 兜底：从没见过"思考中"，但回答已经出来并稳定
      if (!sawRunning && cur.answer && Date.now() - t0 > 4_000) {
        if (cur.answer === answer) { still += 1; if (still >= 4) break } else { answer = cur.answer; still = 0 }
      }
    }

    const end = await read()
    const text = cleanTraeReply(end.answer || answer)
    const selected = end.tasks.find(t => t.selected)
    return {
      text: text || '（Trae 没有返回文字，可能只改了文件，去产物目录看）',
      conversationLabel: selected?.label ?? end.tasks[0]?.label ?? '',
      minutes: (Date.now() - t0) / 60_000,
    }
  }

  /**
   * 登录情况：左下角账号区（`.account-host` 里那行"昵称+套餐"，例如「王胖胖免费」）。
   * 没登录时这块不渲染，或者写成"登录"，都当未登录。
   */
  async function loginStatus() {
    const raw = await (await ensure()).evaluate(`(() => {
      const el = document.querySelector('[class*="account-host"], [class*="accountTrigger"]');
      const text = el ? (el.innerText || '').replace(/\\s+/g, ' ').trim() : '';
      return { text };
    })()`)
    const text = String(raw?.text ?? '').trim()
    if (!text || /登录|Sign in|Log in/i.test(text)) return { ok: false, signedIn: false, account: '', plan: '' }
    const planMatch = text.match(/(免费|Pro|专业版|基础版|会员|Team|企业版)\s*$/i)
    const plan = planMatch ? planMatch[1] : ''
    const account = plan ? text.slice(0, text.length - plan.length).trim() : text
    return { ok: true, signedIn: true, account: account || text, plan }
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
