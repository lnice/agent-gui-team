/**
 * ACP（Agent Client Protocol）服务端：让 WorkBuddy 在 ds-bot 眼里像一个"本地 Agent CLI"。
 *
 * 为什么要绕这一层：ds-bot 的「本地 Agent」列表只认它自己那套引擎（claude/codex/acp），
 * 自定义项的唯一入口是 **ACP 兼容 CLI**（`local-agent-add` → `local-acp:<id>`）。
 * 所以在「创建 Bot › 本地 Agent」里要看见 WorkBuddy，就必须有人以 CLI 的身份说 ACP。
 *
 * 协议（ndjson，一行一条 JSON-RPC；照 ds-bot 的 acp.js 客户端实现对齐）：
 *   → initialize        ← protocolVersion / agentCapabilities / agentInfo
 *   → session/new       ← { sessionId, modes: [], models: [] }
 *   → session/load      ← 同上（恢复已存会话）
 *   → session/prompt    ← 先流 session/update(agent_message_chunk)，再 { stopReason }
 *   → session/cancel    （通知）中断当前这轮
 *
 * 每个 ACP 会话 = 一张 WorkBuddy 会话卡，所以 ds-bot 里每个 Bot 的上下文天然分开。
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBotFolders } from './bot-folders.js'

const VERSION = '0.1.0'

const rpcError = (code, message, data) => Object.assign(new Error(message), { code, data })

/** 把长文本切成小段，前端看起来才像"正在说" */
/**
 * GUI 会话卡是不是 ds-bot 探活留下的。探活的 cwd 建在系统临时目录（probeCwd），
 * 它真的走了一遍 ACP，于是界面里多出一张以记忆审阅提示词开头的卡。这种卡不能当
 * 正式会话接回来：目录在 Temp，历史还长，取回复时最容易被拿错段。
 */
export function isProbeLabel(label) {
  const s = String(label ?? '')
  if (/dsb-probe-/i.test(s)) return true
  return /You keep the long-term memory of one Bot/i.test(s)
}

/**
 * 按 GUI 里的原名，在模型清单里找对应的那一项；找不到就返回空串。
 *
 * 注意不能"找不到就取第一项"：清单顺序只是排序结果，跟 GUI 当前用哪个模型
 * 毫无关系。Trae 的 Bot 显示成 Kuka-T 就是这么来的——读不到实况时拿了清单
 * 第一项（Kuka-T）当当前模型，而 GUI 实际跑的是 DeepSeek-V4.1-Flash。
 */
export function matchModelId(models, now) {
  const name = String(now ?? '')
  if (!name) return ''
  const hit = (models ?? []).find(m => {
    // model 是 GUI 原名；老缓存只有 name，而 name 带倍率（"Kuka-T · 免费"），
    // 得先把后缀切掉，否则永远比不上 GUI 触发器上的干净名字
    const raw = m?.model ?? String(m?.name ?? '').split(' · ')[0].trim()
    // GUI 触发器有时会多带一句备注（"DeepSeek-V4.1-Flash 闲时折扣"），所以要允许前缀
    return raw && (name === raw || name.startsWith(`${raw} `) || name.includes(raw))
  })
  return hit?.modelId ?? ''
}

export function chunkText(text, size = 80) {  const source = String(text ?? '')
  if (!source) return []
  const out = []
  let buf = ''
  for (const line of source.split('\n')) {
    // 单行本身就超长（比如一长串没有换行的正文）再硬切，保持"逐段冒出来"的手感
    const pieces = line.length <= size
      ? [line]
      : Array.from({ length: Math.ceil(line.length / size) }, (_, i) => line.slice(i * size, (i + 1) * size))
    for (const [i, piece] of pieces.entries()) {
      const body = i === 0 && buf ? `\n${piece}` : piece
      if (buf && buf.length + body.length > size) {
        out.push(buf)
        buf = piece
      } else {
        buf += body
      }
    }
  }
  if (buf) out.push(buf)
  return out
}

/** 从 ACP 的 prompt 块里取文字（图片块直接忽略：GUI 不吃粘贴图） */
export function promptTextOf(prompt) {
  if (typeof prompt === 'string') return prompt.trim()
  const blocks = Array.isArray(prompt) ? prompt : []
  return blocks
    .filter(b => b && (b.type === 'text' || typeof b.text === 'string') && typeof b.text === 'string')
    .map(b => b.text)
    .join('\n')
    .trim()
}

/**
 * @param {object} deps
 * @param {object} deps.chat      会话级 GUI 驱动（createChatGui 的返回，或测试替身）
 * @param {object} deps.sessions  createSessionMap 的返回（键用 ACP sessionId）
 * @param {Function} [deps.log]
 * @param {string} [deps.cwd]     默认工作目录（ACP 每会话会给 cwd，这里只做记录）
 * @param {Array}  [deps.models]  GUI 内部可选模型 [{ modelId, name, description }]。
 *   不上报的话，ds-bot 的 Bot 详情里"模型"只有一项「CLI 默认」——因为 ACP 侧没声明过别的。
 * @param {Function} [deps.readCurrentModel] 读 GUI 当前模型（可选，读不到就用 models[0]）
 */
export function createAcpServer({ chat, sessions, log = () => {}, write, defaultCwd = process.cwd(), agentName = 'WorkBuddy', models = [], readCurrentModel, botFolders, heartbeatMs = 60_000, approvalTimeoutMs = 20 * 60_000 }) {
  const send = message => write(message)
  // Bot 的「工作文件夹」只有 DS Bot 自己知道，且它不会随会话搬：换完目录，老会话的
  // cwd 还是旧的。所以每轮拿会话里认出的 Bot 名去它的状态文件对一次。
  const folders = botFolders ?? createBotFolders()

  // 排查用：ds-bot 每个会话报上来的 cwd 记一行（协议里没有其它地方能看）
  const cwdTrace = (kind, acpId, got, used) => {
    try {
      fs.appendFileSync(path.join(os.tmpdir(), 'agent-gui-acp-cwd.log'), `${new Date().toISOString()} ${kind} ${acpId} got=${got ?? '(none)'} used=${used}\n`)
    } catch {}
  }
  const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
  // JSON-RPC 要求 code 是整数：驱动抛的 'GUI_TIMEOUT' / 'NO_DRIVER' 这类字符串统一折成 -32000，
  // 原始 code 放进 data.kind，方便排查又不违反协议
  const fail = (id, code, message, data) => send({
    jsonrpc: '2.0',
    id,
    error: {
      code: Number.isInteger(code) ? code : -32000,
      message,
      ...(data ? { data } : {}),
    },
  })
  const notify = (method, params) => send({ jsonrpc: '2.0', method, params })

  /**
   * Agent → client 的反向请求（目前只有 session/request_permission 用得上）。
   *
   * ACP 是双向的：ds-bot 的 acp.js 在 onRequest 里处理 session/request_permission，
   * 把请求变成一张审批卡（任务状态转 waiting_approval），用户点完再把
   * { outcome: { outcome:'selected', optionId } } 作为响应回过来。
   *
   * 超时不是错误：人可能不在。返回 null，上层按"没人批"处理（点拒绝），
   * 不能让 GUI 一直挂在弹窗上。
   */
  let rpcSeq = 0
  const pendingReplies = new Map()
  function request(method, params, timeoutMs = 20 * 60_000) {
    const id = `srv-${++rpcSeq}`
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        pendingReplies.delete(id)
        log(`${method} 等待超时（${Math.round(timeoutMs / 60_000)} 分钟），按未答复处理`)
        resolve(null)
      }, timeoutMs)
      timer.unref?.()
      pendingReplies.set(id, { resolve, timer })
      send({ jsonrpc: '2.0', id, method, params })
    })
  }

  /** 客户端对我们的反向请求作出的响应 */
  function settleReply(message) {
    const entry = pendingReplies.get(message.id)
    if (!entry) return false
    pendingReplies.delete(message.id)
    clearTimeout(entry.timer)
    if (message.error) entry.resolve(null)
    else entry.resolve(message.result ?? null)
    return true
  }


  /** acpSessionId → { label, cwd, controller } */
  const live = new Map()
  let gate = Promise.resolve()
  const serial = fn => {
    const next = gate.then(fn, fn)
    gate = next.catch(() => {})
    return next
  }

  /** bot:<名字> → { text, at }：换了 ACP 会话也要认得出"同一句刚发过" */
  const recentSends = new Map()

  /** "WorkBuddy AI, 技术开发" 这种带角色后缀的名字，取前半段当 Bot 名 */
  const cleanBotName = name => String(name ?? '').split(',')[0].trim()

  /** 从 ds-bot 的文本里认出 Bot 名（认不出就空串，沿用 ACP 给的 cwd） */
  const botNameOf = text => {
    const source = String(text ?? '')
    // 系统提示的身份段：# Your identity / You are <名字>, a Bot on the user's team in DS Bot.
    const who = /You are (.+?), a Bot on the user's team in DS Bot\./.exec(source)
    if (who) return cleanBotName(who[1])
    // 记忆审阅那类轮次只写一行：The Bot: <名字>[, <角色>].
    const line = /^The Bot: (.+?)(?:,|\.)\s*$/m.exec(source)
    return line ? cleanBotName(line[1]) : ''
  }

  /**
   * ds-bot 的探活轮次（probeCwd 建在系统临时目录里）会真的走一遍 ACP，
   * 于是 GUI 里也多出一张以记忆审阅提示词开头的卡。那种卡是被拿来试通道的，
   * 一旦被当成正式会话接回来，后面的提问就落在临时目录里，历史还特别长
   * ——取回复时更容易拿错段。所以遇到就直接跳过，另起一张。
   */
  const isProbeCard = isProbeLabel

  /** 确保这个 ACP 会话有对应的 GUI 会话卡 */
  async function ensureConversation(acpId, cwd) {
    const entry = live.get(acpId)
    const remembered = sessions.get(acpId)?.label
    const known = remembered && !isProbeCard(remembered) ? remembered : ''
    if (known && await chat.openConversation(known)) return
    // 同一个 Bot 换了一条 ACP 会话（切配置、进程重建都会换 acpId）时，接着用它上次
    // 那张卡。否则每换一次配置就新建一张空卡、再往里发一条消息，看起来就是"切得太快
    // 会冒出好几条会话消息"。目录不同的不接：卡片的目录写死在 GUI 会话里，接错卡
    // 会让文件操作落回旧目录。
    const reused = entry?.botName ? sessions.findByBot?.(entry.botName, cwd) : ''
    if (reused && !isProbeCard(reused) && reused !== known && await chat.openConversation(reused)) {
      if (sessions.get(acpId)?.label !== reused) sessions.set(acpId, reused, cwd, entry.botName)
      if (entry) entry.cwd = cwd ?? entry.cwd
      log(`会话 ${acpId} 接回「${entry.botName}」原来的会话卡：${reused}`)
      return
    }
    await chat.newConversation()
    if (entry) entry.cwd = cwd ?? entry.cwd
  }

  /**
   * GUI 弹出授权框时，把它转成 ds-bot 的审批卡，等用户在 Bot 里选。
   *
   * 这是整条链路的中间一段，两头都不是我们：
   *   GUI 弹框 → 驱动层探测到 →（这里）发 session/request_permission
   *   → ds-bot 出审批卡、任务转 waiting_approval → 用户点 → 回 optionId
   *   → 驱动层按 optionId 点回 GUI
   *
   * 返回值是 GUI 侧的 optionId；null = 没批（超时/取消），驱动层会按拒绝处理。
   */
  let permSeq = 0
  // 关掉的方式：AGENT_GUI_APPROVAL=0 —— 退回旧行为（弹窗没人管，等超时）
  const approvalEnabled = process.env.AGENT_GUI_APPROVAL !== '0'
  /** 弹窗文字 → ACP 的 tool kind；ds-bot 用它决定要不要显示"会改动文件" */
  const kindOfPopup = text => {
    const t = String(text ?? '')
    if (/文件|文件夹|目录|写入|修改|编辑|保存|File|Edit|Write|Delete/i.test(t)) return 'edit'
    return 'execute'
  }

  async function askApproval(acpId, info) {
    const options = (info?.options ?? []).map(o => ({ optionId: o.optionId, name: o.label, kind: o.kind }))
    if (!options.length) return null
    log(`会话 ${acpId}：${chat.name ?? 'GUI'} 弹出授权框，转成 Bot 审批（${options.map(o => o.name).join(' / ')}）`)
    const res = await request('session/request_permission', {
      sessionId: acpId,
      toolCall: {
        toolCallId: `gui-perm-${++permSeq}`,
        title: `${chat.name ?? 'GUI'} 请求授权`,
        kind: kindOfPopup(info.text),
        status: 'pending',
        rawInput: { 弹窗: String(info.text ?? '').slice(0, 800) },
      },
      options,
    }, approvalTimeoutMs)
    const outcome = res?.outcome
    if (outcome?.outcome !== 'selected') {
      log(`会话 ${acpId}：审批未获答复，按拒绝处理`)
      return null
    }
    const picked = String(outcome.optionId ?? '')
    log(`会话 ${acpId}：审批结果 → ${picked || '(空)'}`)
    return picked || null
  }

  async function runPrompt(acpId, text, signal) {
    const entry = live.get(acpId)
    if (!entry) throw rpcError(-32002, 'Unknown session')
    if (!text) return { stopReason: 'end_turn' }

    // 同一条会话里 0.8 秒内出现一模一样的文本：连点/立刻重试，不是用户真要再说一遍
    if (entry.lastSent?.text === text && Date.now() - entry.lastSent.at < 800) {
      log(`会话 ${acpId} 0.8 秒内收到完全相同的消息，跳过重复投递`)
      return { stopReason: 'end_turn' }
    }

    // GUI 没开就先拉起来：下面的 ensureModel / openConversation / newConversation 都要碰窗口，
    // 只等 ask 再启动的话，前面这几步会先在 waitForPort 上磨 15 秒然后失败。
    // 心跳从这里就起，整段包住（启动 GUI / 切模型 / 新建会话 / 等回答都可能长时间不出声）。
    //
    // 两类看门狗都靠它续命：
    //   ① ds-bot 对本地 Agent 的 10 分钟空闲上限（adapter.js 的 IDLE_CLOSE_MS）——
    //      adapter 把 prompt 的 onProgress 绑到 scheduleIdle，acp.js 里任何
    //      sessionUpdate 是字符串的 update 都会回调它。
    //   ② 群聊里 4 分钟没进展就判"未响应"（groups.js 的 ROOM_REPLY_TIMEOUT_MS），
    //      它只认 assistant/message、tool/call、reasoning-delta 这一小撮进展事件。
    //      所以心跳必须走 agent_thought_chunk —— 自定义类型 acp.js 会直接丢掉，
    //      群聊那边一个字都收不到，任务跑久了就被当成没响应交给别人。
    // 内容写"还在执行 + 已用时"，看得见进度，也不占正文。
    const startedAt = Date.now()
    const beatTimer = setInterval(() => {
      if (signal?.aborted) return
      const minutes = Math.max(1, Math.round((Date.now() - startedAt) / 60_000))
      notify('session/update', {
        sessionId: acpId,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: `（${chat.name ?? 'GUI'} 仍在执行，已 ${minutes} 分钟；长任务请勿中断）` },
        },
      })
    }, heartbeatMs)
    beatTimer.unref?.()
    try {
      return await deliver(acpId, entry, text, signal)
    } finally {
      clearInterval(beatTimer)
    }
  }

  async function deliver(acpId, entry, text, signal) {
    await chat.ready?.(signal)

    // Bot 详情里选的模型，等会话卡定下来之后再切（见下面 ensureConversation 之后）。
    // 顺序不能反：新建会话会把 GUI 的模型重置回它自己的默认，先切后建等于白切。
    const wantName = entry.modelId ? guiNameOf(models.find(m => m.modelId === entry.modelId)) : ''

    // 先认人：DS Bot 每轮的身份段写着「You are <名字>, a Bot on the user's team in DS Bot.」。
    // 认出来之后，拿它当前的工作文件夹校正 cwd —— 用户在设置里换过目录时，会话头还是
    // 旧的，这里跟上来，并让下一条消息重新带一次「工作目录」约束。
    if (!entry.botName) entry.botName = botNameOf(text) || sessions.get(acpId)?.bot || ''
    const wanted = entry.botName ? folders.folderOf(entry.botName) : undefined
    if (wanted && wanted.toLowerCase() !== String(entry.cwd ?? '').toLowerCase()) {
      log(`Bot「${entry.botName}」的工作文件夹是 ${wanted}（会话原为 ${entry.cwd ?? '未定'}），这一轮起按新目录`)
      entry.cwd = wanted
      entry.scoped = false
    }
    // 认出来的 Bot 跟这张 GUI 会话卡一起存下来，ACP 重启后不必再认一次
    const kept = sessions.get(acpId)
    if (entry.botName && kept?.label && kept.bot !== entry.botName) sessions.set(acpId, kept.label, entry.cwd, entry.botName)

    // 按 Bot 再挡一次：切配置会让 ds-bot 换一条 ACP 会话，再把同一句话发一遍。
    // 只挡"换了会话的那种重发"——同一条会话里用户自己又说一遍相同的话，那是真要说。
    const sendKey = entry.botName ? `bot:${entry.botName}` : acpId
    const recent = recentSends.get(sendKey)
    if (recent && recent.acpId !== acpId && recent.text === text && Date.now() - recent.at < 5000) {
      log(`Bot「${entry.botName || acpId}」换了会话后 5 秒内重发同一句，跳过`)
      return { stopReason: 'end_turn' }
    }

    await ensureConversation(acpId, entry.cwd)
    // 会话卡确定之后再核对模型：已经是它就不动，不是才切。
    // 驱动内部不再自己 ensureModel()，否则会拿它自己的默认值把这里选好的模型盖掉
    // （Trae 选了 Kuka-T，下一轮 ask 又被切回 DeepSeek-V4.1-Flash）。
    if (wantName && typeof chat.ensureModel === 'function') {
      const ok = await chat.ensureModel(wantName).catch(error => { log(`切模型失败：${error?.message ?? error}`); return false })
      if (!ok) log(`切不到「${wantName}」，按 GUI 当前模型继续`)
    }
    // ACP 没有独立的 system 通道：ds-bot 会把团队指令、Bot 身份和本轮消息一起
    // 拼进这次 prompt 的文字里，所以这里原样交给 GUI，不再套我们自己的抬头。
    // GUI 不吃 system 通道：这条会话的第一条消息先带上「工作目录 + 权限」约束，
    // 之后不再重复（换模式会重启 ACP 会话，新会话会重新带一次）。
    let outText = text
    if (!entry.scoped) {
      entry.scoped = true
      const note = scopeNote(entry)
      if (note) outText = `${note}\n\n${text}`
    }
    // 排查用：AGENT_GUI_PROMPT_DUMP=<目录> 时把每次真实发出去的文字落盘（默认关）
    const dumpDir = process.env.AGENT_GUI_PROMPT_DUMP
    if (dumpDir) {
      try {
        fs.mkdirSync(dumpDir, { recursive: true })
        fs.appendFileSync(path.join(dumpDir, 'prompts.ndjson'), `${JSON.stringify({ at: Date.now(), session: acpId, mode: entry.modeId, cwd: entry.cwd, text: outText })}\n`)
      } catch (error) {
        log(`prompt 落盘失败：${error?.message ?? error}`)
      }
    }

    let res
    try {
      // 上限跟着驱动自己的 replyTimeoutMs 走，再留一分钟收尾；原来写死 10 分钟，
      // 跟 ds-bot 的空闲上限撞在一起，任务型 GUI 根本等不到回答就超时。
      const budget = (chat.replyTimeoutMs ?? 20 * 60_000) + 60_000
      // onApproval 让驱动层在 ask 期间监视授权弹窗（见 drivers/approval.js）。
      // 不支持（或没挂 raw）的驱动会忽略这个字段，行为不变。
      res = await chat.ask(outText, {
        signal,
        timeoutMs: budget,
        ...(approvalEnabled ? { onApproval: info => askApproval(acpId, info) } : {}),
      })
    } catch (error) {
      // 被取消不是故障：ds-bot 等着 cancelled 这个词
      if (signal?.aborted || error?.code === 'ABORTED') return { stopReason: 'cancelled' }
      throw error
    }

    // 先告诉它这张卡现在叫什么，再流式吐字
    entry.lastSent = { text, at: Date.now() }
    recentSends.set(sendKey, { text, at: entry.lastSent.at, acpId })
    if (res.conversationLabel) sessions.set(acpId, res.conversationLabel, live.get(acpId)?.cwd, live.get(acpId)?.botName)
    for (const piece of chunkText(res.text)) {
      if (signal?.aborted) break
      notify('session/update', {
        sessionId: acpId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: piece } },
      })
      await new Promise(r => setTimeout(r, 15))
    }
    return { stopReason: signal?.aborted ? 'cancelled' : 'end_turn', usage: { calls: 1 } }
  }

  /** presentModels() 的唯一出口：ACP 的 models 形状；没模型时保持老形状（空数组） */
  const modelPayload = (currentModelId) => (models.length
    ? { currentModelId: currentModelId || '', availableModels: models }
    : [])

  // name 是给人看的（可能带倍率），model 才是 GUI 里的原名
  const guiNameOf = m => m?.model ?? m?.name ?? ''

  async function currentModelIdSafe() {
    try {
      // 读 GUI 实况要过 CDP，慢的时候别把 session/new 拖黄（ds-bot 的探测有超时）
      const now = readCurrentModel
        ? await Promise.race([readCurrentModel(), new Promise(r => setTimeout(() => r(''), 3000))])
        : ''
      return matchModelId(models, now)
    } catch {
      return ''
    }
  }

  // ds-bot 把 Bot 的权限档映射到 ACP 的 mode（见 ds-bot's engines.js MODES）：
  //   read-only → ask ／ workspace-write → accept-edits ／ danger-full-access → bypass
  // id 必须用这几个名字，否则 ds-bot 认不出、档位静默失效。
  const MODES = [
    { id: 'ask', name: '只读', description: '只看不改：不写文件、不改系统状态' },
    { id: 'accept-edits', name: '可改工作区', description: '只在该 Bot 的工作目录内改文件' },
    { id: 'bypass', name: '完全访问', description: '不限目录与操作' },
  ]
  const DEFAULT_MODE = 'accept-edits'
  const modesPayload = (currentModeId) => ({ currentModeId: currentModeId || DEFAULT_MODE, availableModes: MODES })

  // GUI 那边不认 ACP 的 mode，也没有 system 通道：把「工作目录 + 权限」写成一段约束，
  // 跟这条会话的第一条消息一起过去。之后由 GUI 自己的模型遵守，我们拦不住它越界。
  function scopeNote(entry) {
    const out = []
    const cwd = entry.cwd || ''
    if (cwd) out.push(`[工作目录] ${cwd}。文件操作只用这个目录下的绝对路径，不要读写别处。`)
    if (entry.modeId === 'ask') out.push('[权限] 只读模式：不要创建、修改、删除任何文件，也不要执行会改变系统状态的命令。')
    else if (entry.modeId === 'bypass') out.push('[权限] 完全访问：按用户授权执行；破坏性操作先说明再动手。')
    else out.push(`[权限] 可改工作区：只允许修改 ${cwd || '该 Bot 的工作目录'} 内的文件，目录外不要动。`)
    return out.join('\n')
  }

  const handlers = {
    initialize(params) {
      return {
        protocolVersion: params?.protocolVersion ?? 1,
        agentCapabilities: {
          // GUI 不吃图片块、不接 MCP、不支持断线重连的会话重放
          promptCapabilities: { image: false, audio: false, embeddedContext: false },
          mcpCapabilities: { http: false, sse: false },
          sessionCapabilities: { close: {} },
        },
        agentInfo: { name: agentName, version: VERSION },
      }
    },

    async 'session/new'(params) {
      const acpId = `gui-${randomUUID()}`
      live.set(acpId, { label: '', cwd: params?.cwd ?? defaultCwd, controller: null, modelId: '', modeId: DEFAULT_MODE, scoped: false, botName: '' })
      cwdTrace('new', acpId, params?.cwd, params?.cwd ?? defaultCwd)
      log(`新会话 ${acpId}（cwd=${params?.cwd ?? defaultCwd}）`)
      return { sessionId: acpId, modes: modesPayload(DEFAULT_MODE), models: modelPayload(await currentModelIdSafe()) }
    },

    async 'session/load'(params) {
      const acpId = String(params?.sessionId ?? '')
      if (!acpId) throw rpcError(-32602, 'sessionId is required')
      const known = sessions.get(acpId)
      if (!known) throw rpcError(-32002, `Unknown session ${acpId}`)
      // ds-bot 恢复会话时可能不再带 cwd：先用手上记下的，再退回默认，不能一恢复就把
      // 工作目录重置成 ACP 进程自己的目录（那样 Bot 会一直报旧路径）。
      const cwd = params?.cwd || known.cwd || defaultCwd
      live.set(acpId, { label: known.label, cwd, controller: null, modelId: '', modeId: DEFAULT_MODE, scoped: false, botName: known.bot ?? '' })
      cwdTrace('load', acpId, params?.cwd, cwd)
      log(`恢复会话 ${acpId} → 「${known.label}」（cwd=${cwd}${params?.cwd ? '' : '，恢复未带 cwd'}）`)
      return { modes: modesPayload(DEFAULT_MODE), models: modelPayload(await currentModelIdSafe()) }
    },

    'session/prompt'(params) {
      const acpId = String(params?.sessionId ?? '')
      if (!live.has(acpId)) throw rpcError(-32002, 'Unknown session')
      const text = promptTextOf(params?.prompt)
      // 上一条刚成功、这条逐字相同 → 连点/上游立刻重试。在入队前就丢，
      // 别让它排在队尾等上一条跑完再被判掉。窗口只给 0.8 秒：
      // 再慢一点就是用户自己要说的第二遍，不能吞。
      const seen = live.get(acpId).lastSent
      if (text && seen?.text === text && Date.now() - seen.at < 800) {
        log(`会话 ${acpId} 0.8 秒内重复消息，入队前丢弃`)
        return { stopReason: 'end_turn' }
      }
      // 全局只有一个 GUI 窗口：排队
      return serial(async () => {
        const controller = new AbortController()
        live.get(acpId).controller = controller
        try {
          return await runPrompt(acpId, text, controller.signal)
        } finally {
          if (live.get(acpId)?.controller === controller) live.get(acpId).controller = null
        }
      })
    },

    'session/close'(params) {
      const acpId = String(params?.sessionId ?? '')
      live.get(acpId)?.controller?.abort()
      live.delete(acpId)
      return {}
    },

    'session/set_model'(params) {
      const acpId = String(params?.sessionId ?? '')
      const entry = live.get(acpId)
      const modelId = String(params?.modelId ?? '')
      if (!entry) throw rpcError(-32002, 'Unknown session')
      if (!modelId) return {}
      // ds-bot 的「CLI 默认」是 id=default 的合成条目：交还给 GUI 自己的选择，
      // 不能当成非法 id 报错，否则每一轮都会在这里把消息打挂。
      if (modelId === 'default') {
        entry.modelId = ''
        log(`会话 ${acpId} 模型交回 GUI 默认`)
        return {}
      }
      if (models.length && !models.some(m => m.modelId === modelId)) {
        // 缓存过期（GUI 里换过模型）时宁可退化成"用 GUI 当前那款"，也别让这一轮失败
        log(`会话 ${acpId} 选了未知模型 ${modelId}，按 GUI 当前模型继续`)
        return {}
      }
      entry.modelId = modelId
      log(`会话 ${acpId} 选模型 → ${modelId}`)
      return {}
    },
    'session/set_mode'(params) {
      const entry = live.get(String(params?.sessionId ?? ''))
      const modeId = String(params?.modeId ?? '')
      if (entry && MODES.some(m => m.id === modeId)) {
        if (entry.modeId !== modeId) entry.scoped = false
        entry.modeId = modeId
        log(`会话 ${params?.sessionId} 权限模式 → ${modeId}`)
      }
      return {}
    },
    'session/set_config_option': () => ({}),
  }

  function onNotification(method, params) {
    if (method === 'session/cancel') {
      const acpId = String(params?.sessionId ?? '')
      live.get(acpId)?.controller?.abort()
    }
  }

  function onLine(line) {
    let message
    try { message = JSON.parse(line) } catch { return }
    if (!message || typeof message !== 'object') return
    // 先认响应：它对我们的反向请求作答，没有 method 字段
    if (typeof message.method !== 'string') {
      if (message.id !== undefined && (message.result !== undefined || message.error !== undefined)) settleReply(message)
      return
    }

    const { id, method, params } = message
    if (id === undefined) { onNotification(method, params); return }

    const handler = handlers[method]
    if (!handler) { fail(id, -32601, `method not found: ${method}`); return }
    try {
      const out = handler(params)
      Promise.resolve(out).then(
        result => reply(id, result ?? {}),
        error => fail(id, error?.code, String(error?.message ?? error),
          typeof error?.code === 'string' ? { kind: error.code } : undefined),
      )
    } catch (error) {
      fail(id, error?.code, String(error?.message ?? error),
        typeof error?.code === 'string' ? { kind: error.code } : undefined)
    }
  }

  return { onLine, live }
}

/** 接到 stdio 上跑：一行一条，收一行处理一行 */
export function serveAcp({ input, output, ...deps }) {
  const server = createAcpServer({ ...deps, write: message => output.write(`${JSON.stringify(message)}\n`) })
  let buffered = ''
  input.setEncoding('utf8')
  input.on('data', (chunk) => {
    buffered += chunk
    let at
    while ((at = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, at).trim()
      buffered = buffered.slice(at + 1)
      if (line) server.onLine(line)
    }
  })
  return server
}
