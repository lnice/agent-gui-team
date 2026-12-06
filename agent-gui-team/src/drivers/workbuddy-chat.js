/**
 * 会话级的 WorkBuddy 驱动：把 GUI 当成"一个会聊天的执行者"，
 * 而不是"一个产出文件的任务机"（那是 workbuddy.js 的活）。
 *
 * 能力：
 *   conversations()        列出左侧会话卡片（标题 + 是否选中）
 *   newConversation()      点「新建任务」，开一个干净会话
 *   openConversation(label) 按标题切过去
 *   ask(text)              投递一段话，等它说完，返回回复正文 + 当前会话标题
 *
 * 关键决定：**按会话隔离上下文**。每个 Bot 绑一个会话，切过去再说话，
 * 这样 GUI 那边的历史天然分开，不会互相污染。
 */
import { connectPage, waitForPort, until } from './cdp.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

export const CHAT_SELECTORS = {
  editable: '[contenteditable="true"]',
  sendButton: 'button[aria-label="发送"]',
  document: '.cr-document',
  card: '.cb-agent-card',
  approvalDialog: '[role="dialog"]',
}

const STOP_WORDS = ['停止', 'Stop']
const NEW_WORDS = ['新建任务']

/** 一屏读全：会话列表、输入框、运行态、正文 */
const READ_CHAT = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const q = ${JSON.stringify(CHAT_SELECTORS)};
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) } };
  const strip = t => t.replace(/\\s+/g, ' ').replace(/\\s*(刚刚|\\d+\\s*秒前|\\d+\\s*分钟前|\\d+\\s*小时前|\\d+\\s*天前)\\s*$/, '').trim();

  const cards = [...document.querySelectorAll(q.card)].filter(vis).map(el => ({
    label: strip(el.innerText || ''),
    selected: /_selected_/.test((el.className || '').toString()),
  }));

  // 「新建任务」有两个入口：左侧会话栏顶部的 tab（真正开新会话），
  // 和侧栏几个同名小图标（点它没反应）。优先取 tab。
  const isNewLabel = b => ${JSON.stringify(NEW_WORDS)}.some(k =>
    ((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '')).includes(k));
  const newBtn = [...document.querySelectorAll('button')].filter(vis).find(b =>
      isNewLabel(b) && /conversation-list-tab-button/.test((b.className || '').toString()))
    || [...document.querySelectorAll('button')].filter(vis).find(b =>
      isNewLabel(b) && /wb-button/.test((b.className || '').toString()));

  const editable = [...document.querySelectorAll(q.editable)].find(vis) || null;
  const send = [...document.querySelectorAll(q.sendButton)].find(vis) || null;
  const stop = [...document.querySelectorAll('button')].filter(vis).find(b =>
    ${JSON.stringify(STOP_WORDS)}.some(k =>
      (b.getAttribute('aria-label') || '').includes(k) || (b.innerText || '').includes(k)));

  const doc = [...document.querySelectorAll(q.document)].find(vis);
  const text = doc ? (doc.innerText || '') : '';

  const dialogs = [...document.querySelectorAll(q.approvalDialog)].filter(vis)
    .map(d => (d.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 200))
    .filter(t => /授权|允许访问|权限|确认|文件夹/.test(t));

  return {
    cards,
    hasNew: !!newBtn,
    newBox: newBtn ? box(newBtn) : null,
    hasEditable: !!editable,
    sendEnabled: !!(send && !send.disabled),
    sendBox: send && !send.disabled ? box(send) : null,
    editing: editable ? box(editable) : null,
    editorText: editable ? (editable.innerText || '').trim().slice(0, 200) : null,
    running: !!stop,
    chars: text.length,
    text: text.slice(-12000),
    dialogs,
  };
})()`

/**
 * 在卡片里找目标会话。标题会变（首条消息 → 模型生成的短标题），
 * 所以按 精确 → 前缀 → 双向包含 三级退化，太短的串不做模糊。
 *
 * 但会话多了以后会出现"很像"的标题（实测：同一段话生成了
 * 「记住暗号 青柠 并回复确认」和「记住暗号青柠并确认收到」两张卡），
 * 模糊命中多个时不能随手挑第一个——那会把话说到别人的会话里。
 * 命中多个时按前缀重合长度挑最像的，仍然分不出（并列）就返回 -1，
 * 宁可新开一个会话，也不污染别人的上下文。
 */
const commonHead = (a, b) => {
  let i = 0
  const n = Math.min(a.length, b.length)
  while (i < n && a[i] === b[i]) i += 1
  return i
}

function pickBest(list, hits, want) {
  if (hits.length === 1) return hits[0]
  if (!hits.length) return -1
  let best = -1
  let bestScore = -1
  let tie = false
  for (const i of hits) {
    const cand = list[i].label || ''
    // 前缀越长越像；长度差越小越像（"记住暗号 青柠…" vs "记住暗号青柠…" 靠长度拉开）
    const score = commonHead(cand, want) * 10 - Math.abs(cand.length - want.length)
    if (score > bestScore) { bestScore = score; best = i; tie = false }
    else if (score === bestScore) tie = true
  }
  return tie ? -1 : best
}

export function matchCardIndex(cards, label) {
  const list = Array.isArray(cards) ? cards : []
  const want = String(label || '').trim()
  if (!want) return -1
  const exact = list.findIndex(c => c.label === want)
  if (exact >= 0) return exact

  const pref = []
  list.forEach((c, i) => {
    if (c.label.startsWith(want) || want.startsWith(c.label)) pref.push(i)
  })
  if (pref.length) return pickBest(list, pref, want)

  if (want.length < 4) return -1
  const inc = []
  list.forEach((c, i) => {
    if (c.label.includes(want) || want.includes(c.label)) inc.push(i)
  })
  return pickBest(list, inc, want)
}

/**
 * UI 自己的痕迹行：投递前的时间戳、状态词、模型名、消耗数字、标语……
 * 判定"这行不是人说的话"。
 */
const JUNK_LINE_RES = [
  // 注意：这里不能把空行也当垃圾——回答里的分段全靠它，空行交给后面的折叠处理
  /^\s*\d{1,2}:\d{2}\s*$/,                          // 时间戳
  /^\s*WorkBuddy\s*$/i,
  /^\s*(Hy\d*\s*)?(flash|pro|max)\s*$/i,            // 模型徽标
  // 纯数字这一条**故意不放这里**：回答本身可能就是"1"，剔除会把它吃成空。
  // 消耗数字只会在回答末尾成串出现，交给 trimStatTail 处理。
  /^\s*<\s*DONE\s*>\s*$/i,
  /^\s*<<DONE>>\s*$/,
  /^\s*<>?\s*$/,
  /^\s*已完成(\s*\d+(\.\d+)?\s*[s秒])?\s*$/i,
  /^\s*已处理(\s*\d+(\.\d+)?\s*[s秒])?\s*$/i,
  /^\s*(思考中|准备中|等待模型响应|正在输入|已消耗)\s*$/,
  /^\s*写入\s+.+$/,
  /^\s*不再显示\s*$/,
  /^\s*[|｜]\s*$/,
  /答案不是吹的，是慢慢酿的/,
]

/**
 * 回答末尾常粘着消耗统计（0 / 0.62 / 6.3K）。只在**结尾**把这串数字剥掉，
 * 中间的数字（包括整条回答就是"1"这种）原样保留。
 */
function trimStatTail(text) {
  const lines = String(text ?? '').split('\n')
  const isNum = l => /^\d+(\.\d+)?\s*[kKmM]?$/.test(l.trim())
  let end = lines.length
  while (end > 0 && lines[end - 1].trim() === '') end -= 1

  // 从尾部往前数连续数字行
  let start = end
  while (start > 0 && isNum(lines[start - 1])) start -= 1
  const run = end - start

  // 只有一串（≥2 行）才当统计。单行数字不算——回答本身可能就是"1""7"，
  // 剥掉它会把答案变成空。
  if (run < 2) return lines.slice(0, end).join('\n').trim()
  // 顺带吃掉数字前面的空行
  while (start > 0 && lines[start - 1].trim() === '') start -= 1
  return lines.slice(0, start).join('\n').trim()
}

function stripJunkLines(text) {
  const kept = String(text ?? '')
    .split('\n')
    .filter(line => !JUNK_LINE_RES.some(re => re.test(line)))
    .join('\n')
  return kept.replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * 从增量文本里收拾出"助手说了什么"（回显定位法）。
 * 真机上的原文长这样（实测）：
 *   只回一句话：通道已就绪…\n\n02:07\nWorkBuddy\n已完成 7s\n\n通道已就绪。\n\n共消耗\n0\n0.61\nHy4 flash\n02:07
 * 回显很长、或者被折叠时不好使，优先用 extractReply。
 */
export function cleanReply(delta, prompt = '') {
  let out = delta
  const p = String(prompt || '').trim()

  // 1. 用户回显：投递正文会被原样显示一遍，最稳的切点是正文最后一行（我们自己加的收尾语），
  //    切到它之后就是模型的回答。没有收尾语再退回"找用户原话"。
  if (p) {
    const lines = p.split('\n').map(l => l.trim()).filter(Boolean)
    const lastLine = lines[lines.length - 1]
    let cutAt = -1
    if (lastLine && lastLine.length >= 4) {
      const idx = out.lastIndexOf(lastLine)
      if (idx >= 0) cutAt = idx + lastLine.length
    }
    if (cutAt < 0) {
      // 退路：从用户原话的前 20 字往后找，吃掉回显那一行
      const anchor = p.slice(0, Math.min(20, p.length))
      const at = out.indexOf(anchor)
      if (at >= 0) {
        const rest = out.slice(at + anchor.length)
        const nl = rest.indexOf('\n')
        cutAt = at + anchor.length + (nl >= 0 ? nl : 0)
      }
    }
    if (cutAt > 0) out = out.slice(cutAt)
  }

  // 2. 尾部统计
  const tail = out.search(/共消耗|已消耗/)
  if (tail > 0) out = out.slice(0, tail)

  // 有统计块就切掉了；没有的话，末尾可能挂着几个孤零零的消耗数字，再剥一次
  return tail > 0 ? stripJunkLines(out) : trimStatTail(stripJunkLines(out))
}

/**
 * 稳定版：按结构定位回答。
 *
 * 一条回复在界面上的骨架是固定的（实测三段对话都一样）：
 *   <用户消息回显>
 *   HH:MM / WorkBuddy / 已完成 Ns
 *   <助手的回答>
 *   共消耗 / 0 / 0.61 / Hy4 flash / HH:MM
 *
 * 所以"最后一条已完成"之后、"共消耗"之前，就是这一轮的回答。
 * 这比"发送前后做差"稳得多：新会话里可能还挂着上一段对话的节点，
 * 差值法会把别人的话算进来——这正是"回复是错的"的根源。
 */
export function extractReply(docText, prompt = '') {
  const text = String(docText ?? '')
  const at = text.lastIndexOf('已完成')
  if (at >= 0) {
    let rest = text.slice(at).replace(/^已完成[^\n]*(?:\n|$)/, '')
    const stop = rest.search(/共消耗|已消耗/)
    if (stop >= 0) rest = rest.slice(0, stop)
    // 结构在，就算这段是空的也照实返回空——那是真的没说话，
    // 不能退回去把回显/上一轮当成回答。
    // 注意：切到了统计块就不再剥尾部数字，否则回答本身是"1"时会被吃成空
    return stop >= 0 ? stripJunkLines(rest) : trimStatTail(stripJunkLines(rest))
  }
  // 结构没出现（还在跑 / 没有完成标记）：退回回显定位法
  return cleanReply(text, prompt)
}

/** 界面上一共出现过几次「已完成」——用来判断"这一轮说完了没有" */
export const countDone = text => (String(text ?? '').match(/已完成/g) ?? []).length

export function createChatGui(options = {}) {
  const cfg = {
    port: 9222,
    match: 'WorkBuddy',
    stepMs: 700,
    replyTimeoutMs: 10 * 60_000,
    ...options,
  }
  let page = null

  const ensure = async () => {
    if (page) return page
    await waitForPort(cfg.port, 15_000).catch(() => null)
    page = await connectPage({ port: cfg.port, match: cfg.match })
    if (!page) throw Object.assign(new Error('找不到 WorkBuddy 页面 target'), { code: 'NO_DRIVER' })
    return page
  }

  const read = async () => (await ensure()).evaluate(READ_CHAT)

  const clickBox = async (box) => {
    const p = await ensure()
    for (const type of ['mousePressed', 'mouseReleased']) {
      await p.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
    }
  }

  const assertNoDialog = s => {
    if (s.dialogs?.length) {
      throw Object.assign(new Error(`GUI 弹了授权框：${s.dialogs[0]}`), { code: 'APPROVAL_STUCK' })
    }
  }

  /** 下拉是否开着（`.cr-model-selector__popover`） */
  const modelOpen = async () => (await ensure()).evaluate(`(() => !!document.querySelector('.cr-model-selector__popover'))()`)

  const clickSelector = async (selector) => {
    const box = await (await ensure()).evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) return false
    await clickBox(box)
    return true
  }

  /** 现在用的哪款模型（触发按钮上就写着，读它不用点开面板） */
  async function currentModel() {
    return (await ensure()).evaluate(`(() => {
      const el = document.querySelector('.cr-model-selector__trigger-label');
      return el ? (el.innerText || '').replace(/\\s+/g, ' ').trim() : '';
    })()`)
  }

  /**
   * 把 GUI 切到指定模型（已经是它就不动）。
   * 列表 79 条、虚拟滚动，所以是"边滚边找 → 找到滚进可视区 → 重新取坐标再点"。
   * 名字按精确匹配优先，其次包含（工作台里 "Hy4" 和 "Hy4 flash" 同时存在，不能瞎包含）。
   */
  async function ensureModel(name) {
    if (!name) return true
    if ((await currentModel()) === name) return true

    const p = await ensure()
    if (!(await clickSelector('.cr-model-selector__trigger'))) return false
    if (!(await until(modelOpen, { timeoutMs: 6_000, intervalMs: 300 }))) return false
    await sleep(300)

    const find = (exact) => p.evaluate(`(() => {
      const items = [...document.querySelectorAll('.cr-model-selector__item')];
      const nameOf = e => ((e.querySelector('.cr-model-selector__item-name') || {}).innerText || '').trim();
      const el = items.find(e => ${exact ? `nameOf(e) === ${JSON.stringify(name)}` : `nameOf(e).includes(${JSON.stringify(name)})`});
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), got: nameOf(el) };
    })()`)

    let hit = null
    for (let i = 0; i < 18 && !hit; i += 1) {
      hit = await find(true)
      if (!hit) {
        const moved = await p.evaluate(`(() => {
          const l = document.querySelector('.cr-model-selector__list');
          if (!l) return false;
          const before = l.scrollTop;
          l.scrollTop = Math.min(l.scrollHeight, l.scrollTop + Math.max(80, l.clientHeight - 40));
          return l.scrollTop > before;
        })()`)
        await sleep(300)
        if (!moved) break
      }
    }
    if (!hit) hit = await find(false)

    if (!hit) {
      // 找不到就别把下拉开着
      if (await modelOpen()) await clickSelector('.cr-model-selector__trigger')
      return false
    }

    await sleep(350)
    // 滚过之后几何会变，重新取一次
    const box = await p.evaluate(`(() => {
      const items = [...document.querySelectorAll('.cr-model-selector__item')];
      const nameOf = e => ((e.querySelector('.cr-model-selector__item-name') || {}).innerText || '').trim();
      const el = items.find(e => nameOf(e) === ${JSON.stringify(name)}) || items.find(e => nameOf(e).includes(${JSON.stringify(name)}));
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) return false
    await clickBox(box)
    return until(async () => (await currentModel()) === name, { timeoutMs: 8_000, intervalMs: 400 })
  }

  /**
   * 读可选模型清单：点开下拉 → 边滚边收（列表有 79 条、可视区只有 ~9 条）→ 再点一次收起。
   * 返回 [{ name, note, price, raw }]，比如
   *   { name: 'Hy4 flash', note: '限时免费', price: '0.00x' }
   * 只读，不动选择。
   */
  async function listModels() {
    const p = await ensure()
    const opened = await modelOpen()
    if (!opened) {
      if (!(await clickSelector('.cr-model-selector__trigger'))) return []
      const ready = await until(modelOpen, { timeoutMs: 6_000, intervalMs: 300 })
      if (!ready) return []
      await sleep(300)
    }

    const seen = new Map()
    for (let i = 0; i < 16; i += 1) {
      // 条目内部是分字段的：名字 / 徽标（限时免费）/ 消耗 / 选中勾，别整条 innerText 拼着解析
      const items = await p.evaluate(`(() => [...document.querySelectorAll('.cr-model-selector__item')].map(e => {
        const q = s => e.querySelector(s);
        const t = el => el ? (el.innerText || '').replace(/\\s+/g, ' ').trim() : '';
        const name = t(q('.cr-model-selector__item-name'));
        const note = t(q('.cr-model-selector__item-badge'));
        const price = t(q('.cr-model-selector__item-credits'));
        const selected = /cr-model-selector__item--selected/.test((e.className || '').toString());
        return name ? { name, note, price, selected, raw: [name, note, price].filter(Boolean).join(' ') } : null;
      }).filter(Boolean))()`)
      items.forEach(m => seen.set(`${m.name}|${m.price}`, m))
      const moved = await p.evaluate(`(() => {
        const l = document.querySelector('.cr-model-selector__list');
        if (!l) return false;
        const before = l.scrollTop;
        l.scrollTop = Math.min(l.scrollHeight, l.scrollTop + Math.max(80, l.clientHeight - 40));
        return l.scrollTop > before;
      })()`)
      await sleep(320)
      if (!moved) break
    }

    if (!opened) {
      // Esc 对 WorkBuddy 不生效（实测弹层还在），只能再点一次触发器
      await clickSelector('.cr-model-selector__trigger')
      await until(async () => !(await modelOpen()), { timeoutMs: 3_000, intervalMs: 200 })
    }
    return [...seen.values()]
  }

  /** 新建一个干净会话 */
  async function newConversation() {
    const s0 = await read()
    assertNoDialog(s0)
    if (!s0.hasNew) throw Object.assign(new Error('找不到「新建任务」按钮'), { code: 'GUI_TIMEOUT' })
    await clickBox(s0.newBox)
    // 真机上点完会切到「新建任务」页：会话文档整个消失（chars = -1），卡片不增加。
    // 所以判据看"页面变了"，别看卡片数。
    const changed = await until(async () => {
      const s = await read()
      return s.chars < 0 || s.chars !== s0.chars || s.cards.length > s0.cards.length
    }, { timeoutMs: 20_000, intervalMs: 400 })
    if (!changed) throw Object.assign(new Error('新建会话没反应'), { code: 'GUI_TIMEOUT' })
    await sleep(600)
    return true
  }

  /** 按标题切会话；找不到返回 false */
  async function openConversation(label) {
    if (!label) return false
    const s0 = await read()
    const idx = matchCardIndex(s0.cards, label)
    if (idx < 0) return false
    const hit = s0.cards[idx]
    if (hit.selected) return true
    const box = await (await ensure()).evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const cards = [...document.querySelectorAll(${JSON.stringify(CHAT_SELECTORS.card)})].filter(vis);
      const el = cards[${idx}];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) };
    })()`)
    if (!box) return false
    await clickBox(box)
    const ok = await until(async () => (await read()).cards[idx]?.selected === true, { timeoutMs: 15_000, intervalMs: 400 })
    return ok
  }

  /** 投递一句话，等它说完，返回 { text, conversationLabel, minutes } */
  async function ask(prompt, { signal } = {}) {
    const t0 = Date.now()
    let s = await read()
    assertNoDialog(s)
    const beforeLabels = new Set(s.cards.map(c => c.label))
    let fresh = false
    if (!s.hasEditable) {
      // 停在列表页：开一个新会话再说话
      await newConversation()
      fresh = true
      s = await read()
    }
    if (s.running) {
      const idle = await until(async () => !(await read()).running, { timeoutMs: 120_000, intervalMs: 800 })
      if (!idle) throw Object.assign(new Error('GUI 一直被占用'), { code: 'CHANNEL_NOT_IDLE' })
      s = await read()
    }

    const before = s.text
    const p = await ensure()

    // 切完会话输入框还在挂载/动画，坐标会漂；插入失败就重新取几何再试
    let inserted = false
    for (let attempt = 0; attempt < 3 && !inserted; attempt += 1) {
      const cur = await read()
      if (!cur.editing) { await sleep(900); continue }
      await clickBox(cur.editing)
      await sleep(300)
      // 清掉残留草稿（可能是上一次失败留下的半句）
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
    const baseDone = countDone(before)
    await clickBox(s2.sendBox)

    // 等它说完。判据不能只看"文字不变"：新会话里可能还挂着上一段对话的节点，
    // 刚开始那一刻文字就是"稳定"的。所以要有实证：
    //   ① 界面上的「已完成」比投递前多了一个（这一轮确实收尾了），或
    //   ② 明确看到它跑过（停止按钮出现过）并且现在闲着。
    let sawRunning = false
    let last = ''
    let still = 0
    const startedAt = Date.now()
    let finished = false
    const deadline = startedAt + cfg.replyTimeoutMs
    while (Date.now() < deadline) {
      if (signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' })
      await sleep(cfg.stepMs)
      const cur = await read()
      assertNoDialog(cur)

      if (cur.running) {
        sawRunning = true
        still = 0
        last = cur.text
        continue
      }
      const done = countDone(cur.text)
      if (done > baseDone) { finished = true; break }
      // 没有新的「已完成」（界面改版/极快回复）：文字确实动过 + 连续静止，也算说完
      if (cur.text === last) {
        still += 1
        const moved = cur.text !== before
        const quietEnough = sawRunning ? still >= 3 : (moved && still >= 4 && Date.now() - startedAt > 3_000)
        if (quietEnough) { finished = true; break }
      } else {
        still = 0
        last = cur.text
      }
    }
    if (!finished) throw Object.assign(new Error('GUI 超时未答完'), { code: 'GUI_TIMEOUT' })

    const end = await read()
    const text = extractReply(end.text, prompt)
    const selected = end.cards.find(c => c.selected)

    // 新开的会话此刻可能还没被标成选中（卡片是发出去之后才出现的，
    // 界面上仍留着上一个会话的高亮）。这时候别信 selected，
    // 用"发送前没有、现在还多出来"的卡片当这一轮的会话名。
    let label = selected?.label ?? ''
    if (fresh) {
      const added = end.cards.filter(c => !beforeLabels.has(c.label))
      if (added.length) label = added[0].label
    }

    return {
      text: text || '（GUI 没有返回文字，可能只改了文件，去产物目录看）',
      conversationLabel: label,
      minutes: (Date.now() - t0) / 60_000,
    }
  }

  /**
   * 登录情况：账号快照挂在 window.__initialAccount（页面 URL 里也有一份，但那个是加载时快照，
   * 登出/换号后不一定刷新，所以优先读全局对象）。读不到就当"没登录/没开"。
   */
  async function loginStatus() {
    const raw = await (await ensure()).evaluate(`(() => {
      try {
        const a = window.__initialAccount;
        if (!a || !a.uid) return null;
        return { uid: String(a.uid), nickname: String(a.nickname || ''), edition: String(a.editionType || '') };
      } catch (e) { return null }
    })()`)
    if (!raw) return { ok: false, signedIn: false, account: '', plan: '' }
    const plan = /pro|enterprise|team|vip/i.test(raw.edition) ? (raw.edition || 'Pro') : '免费'
    return { ok: true, signedIn: true, account: raw.nickname || raw.uid.slice(0, 8), plan }
  }

  /**
   * 账户里的积分余额：点开左下角的账户菜单，读「套餐 / 积分余额」，读完把那菜单点回去。
   * 只在界面问的时候才跑，不进定时轮询 —— 点一下菜单会闪一下，没必要每分钟闪。
   * 读不到返回 null（没登录、菜单结构改了、超时都算）。
   */
  let quotaMemo = { at: 0, value: null }
  async function quota({ maxAgeMs = 60_000 } = {}) {
    if (quotaMemo.value && Date.now() - quotaMemo.at < maxAgeMs) return quotaMemo.value
    const p = await ensure()
    if (!(await clickSelector('.user-menu-trigger'))) return null

    const readMenu = async () => {
      const lines = await p.evaluate(`(() => (document.body.innerText || '').split('\\n').map(s => s.trim()).filter(Boolean))()`)
      const at = lines.lastIndexOf('积分余额')
      if (at < 0 || at + 1 >= lines.length) return null
      const raw = lines[at + 1]
      if (!/^[\d.,]+$/.test(raw)) return null
      const planAt = lines.lastIndexOf('套餐')
      const plan = planAt >= 0 && planAt + 1 < lines.length ? lines[planAt + 1] : ''
      return { credits: Number(raw.replace(/,/g, '')), text: raw, plan }
    }

    let info = null
    for (let i = 0; i < 15 && !info; i += 1) {
      await sleep(200)
      info = await readMenu().catch(() => null)
    }
    // 不管读没读到都把菜单收起来，别把用户的界面停在下拉上
    await clickSelector('.user-menu-trigger').catch(() => {})
    if (info) quotaMemo = { at: Date.now(), value: info }
    return info
  }

  return {
    read,
    // 探针/调试用：拿到底层 CDP 页面
    raw: () => ensure(),
    newConversation,
    openConversation,
    conversations: async () => (await read()).cards,
    currentModel,
    listModels,
    ensureModel,
    loginStatus,
    quota,
    ask,
    close() { page?.close(); page = null },
  }
}

