/**
 * WorkBuddy 驱动（v1）——把 CDP 通路包成 exec / review 两个动作。
 *
 * 三条已实测事实（2026-12-06，WorkBuddy 5.12.3 / Electron 37 / CDP 9222）：
 *   1. 输入框是 Slate：必须 Input.insertText，合成 input 事件无效。
 *   2. 运行中 = 出现「停止」按钮；完成 = 「停止」消失且消息区出现「已完成」。
 *   3. 产物不需要固定会话工作区：提示里给绝对路径，它能直接写过去（实测 20s 落盘）。
 *      所以「每任务一个工作区」的方案可以废弃，一个通道复用一个会话即可。
 *
 * 选择器全部集中在 SELECTORS，版本升级时只改这一处（对应 V-3）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { connectPage, waitForPort, until } from './cdp.js'

export const id = 'workbuddy'

export const SELECTORS = {
  editable: '[contenteditable="true"]',
  sendButton: 'button[aria-label="发送"]',
  document: '.cr-document',
  approvalDialog: '[role="dialog"]',
}

const STOP_WORDS = ['停止', 'Stop']
const DONE_MARK = '<<DONE>>'
const TONE = '不回显指令，不要解释过程；只有做不了时才说明原因。'

/** 一屏状态：够驱动做所有判断，不必再问 DOM */
const READ_STATE = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const q = ${JSON.stringify(SELECTORS)};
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
    hasEditable: !!editable,
    sendEnabled: !!(send && !send.disabled),
    running: !!stop,
    docChars: text.length,
    doneCount: (text.match(/已完成/g) || []).length,
    dialogs,
    tail: text.slice(-4000),
  };
})()`

const sleep = ms => new Promise(r => setTimeout(r, ms))

/** 目录指纹：文件名 + 大小 + 修改时间，用来判断产物有没有真的变 */
export function fingerprint(dir) {
  const out = {}
  if (!fs.existsSync(dir)) return out
  for (const f of fs.readdirSync(dir)) {
    if (f.startsWith('.')) continue
    const p = path.join(dir, f)
    try {
      const st = fs.statSync(p)
      out[f] = st.isDirectory() ? 'dir' : `${st.size}:${st.mtimeMs}`
    } catch { /* 竞态忽略 */ }
  }
  return out
}

const diffFiles = (before, after) => Object.keys(after).filter(f => before[f] !== after[f])

/** 从消息流尾部截出最后一条回复正文：切到「已完成…」之后、「共消耗」之前 */
export function extractReply(tail) {
  let body = tail
  const cut = body.lastIndexOf('共消耗')
  if (cut > 0) body = body.slice(0, cut)
  const m = [...body.matchAll(/已完成[^\n]{0,20}/g)].pop()
  if (m) body = body.slice(m.index + m[0].length)
  return body.trim()
}

/**
 * 执行的投递正文。
 * 结构固定为：角色行 → 常驻要求（前置提示词）→ 产物约束 → 具体工作 → 收尾标记。
 * 前置提示词每次原样带上，是这个"人"的稳定行为约束；任务正文只换最后一段。
 */
export function buildExecPromptText({ brief, outputDir, format, bot, taskId }) {
  const lines = [`【任务 ${taskId}】你是「${bot?.identity || '执行员'}」，只做下面这一件事。`, '']
  if (bot?.prompt) lines.push('【常驻要求】', String(bot.prompt).trim(), '')
  lines.push(
    '产物要求：' + format + ' 格式，全部写进这个目录（绝对路径）：',
    outputDir,
    '文件名自己起，语义清晰即可；不要写到别的目录，不要改动已有文件。',
    '',
    '【具体工作】',
    brief,
    '',
    `完成后，最后单独一行输出 ${DONE_MARK}。${TONE}`,
  )
  return lines.join('\n')
}

/** 审查的投递正文，结构同上；审查员的常驻要求单独一套，避免和执行的偏好打架 */
export function buildReviewPromptText({ taskId, outputDir, reviewDir, format, title, bot }) {
  const files = fs.existsSync(outputDir)
    ? fs.readdirSync(outputDir).filter(f => !f.startsWith('.'))
    : []
  const lines = [`【审查任务 ${taskId}】你是「${bot?.identity || '审查员'}」，只审 ${format}，不要改任何文件。`, '']
  if (bot?.prompt) lines.push('【常驻要求】', String(bot.prompt).trim(), '')
  lines.push(
    '待审目录（绝对路径）：' + outputDir,
    files.length ? '规定产物：' + files.join(', ') : '目录为空，直接判不通过。',
    '任务标题：' + (title || '（未提供）'),
    '',
    '审三件事：① 文件存在且能打开 ② 结构完整（有标题/正文/结论） ③ 内容没有空占位。',
    '把结论写进这个文件（绝对路径）：' + path.join(reviewDir, `${taskId}.review.md`),
    '然后在回复里单独一行输出 JSON，不要加代码块：',
    '{ "pass": true, "fixHint": "" }',
    `最后一行输出 ${DONE_MARK}。${TONE}`,
  )
  return lines.join('\n')
}

export function createWorkBuddyGui(options = {}) {
  const cfg = {
    port: 9222,
    match: 'WorkBuddy',
    stepMs: 1500,
    maxTaskMinutes: 10,
    doneMarker: DONE_MARK,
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

  const state = async () => (await ensure()).evaluate(READ_STATE)

  /** 往当前会话投递一段文字 */
  async function sendPrompt(text) {
    const p = await ensure()
    const s0 = await state()
    if (!s0.hasEditable) throw Object.assign(new Error('输入框不在（可能停在列表页）'), { code: 'GUI_TIMEOUT' })
    if (s0.running) {
      // 上一跳可能还有尾巴（收尾渲染），等它停，别硬塞造成串任务（V-6）
      const idle = await until(async () => !(await state()).running, { timeoutMs: 60_000, intervalMs: 800 })
      if (!idle) throw Object.assign(new Error('通道一直被占用，拒绝投递'), { code: 'CHANNEL_NOT_IDLE' })
    }

    const box = await p.evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const el = [...document.querySelectorAll(${JSON.stringify(SELECTORS.editable)})].find(vis);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!box) throw new Error('输入框几何取不到')

    for (const type of ['mousePressed', 'mouseReleased']) {
      await p.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
    }
    await sleep(200)
    await p.send('Input.insertText', { text })

    const ready = await until(async () => (await state()).sendEnabled, { timeoutMs: 8_000, intervalMs: 200 })
    if (!ready) throw Object.assign(new Error('插入后发送按钮仍不可点'), { code: 'GUI_TIMEOUT' })

    const btn = await p.evaluate(`(() => {
      const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const b = [...document.querySelectorAll(${JSON.stringify(SELECTORS.sendButton)})].find(vis);
      if (!b || b.disabled) return null;
      const r = b.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`)
    if (!btn) throw Object.assign(new Error('发送按钮不可点'), { code: 'GUI_TIMEOUT' })
    for (const type of ['mousePressed', 'mouseReleased']) {
      await p.send('Input.dispatchMouseEvent', { type, x: btn.x, y: btn.y, button: 'left', clickCount: 1 })
    }
    return s0
  }

  /**
   * 等一次任务收尾。
   *
   * 判定不能靠「已完成」计数：消息流是虚拟列表（.cr-document），老节点会卸载，
   * 计数会原地不动甚至倒退（实测踩过）。也不能靠结束标记——模型经常不吐。
   * 也不能用「发送按钮可用」当空闲信号：输入框空时它本来就是 disabled（实测踩过）。
   * 所以只认两个客观信号：
   *   ① 「停止」按钮出现→消失，且消失后稳定 2 拍
   *   ② 目标目录的指纹真的变了
   * ①成立但②不成立 = PARSE_SUSPECT，交人工，不自动重试。
   */
  async function waitFinish({ dir, before, timeoutMs }) {
    const started = Date.now()
    let sawRunning = false
    let idleStreak = 0
    let confirm = false // 已看到「有产物 + 不在运行」，再拍一次确认没又跑起来

    for (;;) {
      const s = await state()
      if (s.dialogs.length) return { status: 'blocked', code: 'APPROVAL_STUCK', detail: s.dialogs[0] }

      const changed = diffFiles(before, fingerprint(dir))
      if (s.running) {
        sawRunning = true
        idleStreak = 0
        confirm = false
      } else if (changed.length) {
        // 不在运行 + 产物已变：再确认一拍就收工。
        // 不要求「连续两拍空闲」——这个 GUI 在思考/等待之间会短暂收起「停止」，
        // 凑连续两拍会一直凑不齐（实测踩过）。
        if (confirm) {
          return { status: 'done', reply: extractReply(s.tail), files: changed, seconds: (Date.now() - started) / 1000 }
        }
        confirm = true
      } else {
        confirm = false
        idleStreak += 1
        // 起来过、又连续 4 拍（约 6s）没有产物：判可疑，交人工
        if (sawRunning && idleStreak >= 4) {
          return { status: 'suspect', code: 'PARSE_SUSPECT', detail: 'GUI 回到空闲，但目标目录没有变化', reply: extractReply(s.tail) }
        }
      }

      if (Date.now() - started > timeoutMs) {
        return {
          status: 'timeout',
          code: 'GUI_TIMEOUT',
          detail: `${(timeoutMs / 60000).toFixed(1)} 分钟未结束（${sawRunning ? '曾进入运行态' : '始终未启动'}）`,
        }
      }
      await sleep(cfg.stepMs)
    }
  }

  const buildExecPrompt = props => buildExecPromptText(props)
  const buildReviewPrompt = props => buildReviewPromptText(props)

  return {
    id,
    state,
    sendPrompt,
    close() { page?.close(); page = null },

    async exec({ bot, taskId, outputDir, brief, format, log }) {
      const t0 = Date.now()
      fs.mkdirSync(outputDir, { recursive: true })
      const before = fingerprint(outputDir)
      const s0 = await state()
      log?.(`  [workbuddy/${bot?.name ?? '?'}] 投递 ${format}，基线 已完成×${s0.doneCount}`)

      await sendPrompt(buildExecPrompt({ brief, outputDir, format, bot, taskId }))

      const r = await waitFinish({ dir: outputDir, before, timeoutMs: cfg.maxTaskMinutes * 60_000 })
      const minutes = (Date.now() - t0) / 60_000
      if (r.status === 'done') {
        log?.(`  [workbuddy] 完成 ${r.files.join(', ')}（${r.seconds.toFixed(0)}s）`)
        return { ok: true, files: r.files, minutes, reply: r.reply }
      }
      log?.(`  [workbuddy] 失败 ${r.code} ${r.detail ?? ''}`)
      return { ok: false, error: r.code, detail: r.detail, minutes, reply: r.reply }
    },

    async review({ bot, taskId, outputDir, reviewDir, format, title, log }) {
      const t0 = Date.now()
      fs.mkdirSync(reviewDir, { recursive: true })
      const before = fingerprint(reviewDir)
      const prompt = buildReviewPrompt({ taskId, outputDir, reviewDir, format, title, bot })

      await sendPrompt(prompt)
      const r = await waitFinish({ dir: reviewDir, before, timeoutMs: cfg.maxTaskMinutes * 60_000 })
      const minutes = (Date.now() - t0) / 60_000
      if (r.status !== 'done' && r.status !== 'suspect') {
        return { pass: false, items: [{ check: '审查执行', pass: false, detail: r.detail }], fixHint: '审查未完成', error: r.code, minutes }
      }

      const reply = r.reply ?? ''
      const m = reply.match(/\{[\s\S]*?"pass"[\s\S]*?\}/)
      let verdict = null
      try { verdict = m ? JSON.parse(m[0]) : null } catch { verdict = null }
      if (!verdict) {
        log?.('[workbuddy] 审查结论不可解析，按不通过处理')
        return { pass: false, items: [{ check: '结论可解析', pass: false, detail: '没有合法 JSON' }], fixHint: '审查输出格式不对，重新给出 JSON 结论', minutes, raw: reply.slice(0, 500) }
      }
      return {
        pass: !!verdict.pass,
        items: [{ check: '文件与结构', pass: !!verdict.pass, detail: verdict.pass ? '' : verdict.fixHint }],
        fixHint: verdict.pass ? undefined : (verdict.fixHint ?? '未说明'),
        minutes,
      }
    },
  }
}
