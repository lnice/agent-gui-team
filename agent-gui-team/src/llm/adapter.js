/**
 * DSH LLM 适配器：把「路由 agent-gui 的模型」变成 WorkBuddy 的一次对话。
 *
 * 依据（ds-bot 0.4.7 的真实契约，不是猜的）：
 *   llm().registerAdapter(routes, adapter)
 *   adapter = { listModels(route), resolveModel(route, model), async *stream(options) }
 *   chunk = block-start / text-delta / block-end / finish{reason}
 *
 * 三条纪律：
 *   1. 非对话用途（标题、压缩、handoff）本地兜底，绝不打扰 GUI；
 *      steward / aside / auto-review 直接失败——它们会插队正在进行的真人对话。
 *   2. GUI 只有一个窗口：全局互斥，第二个请求排队。
 *   3. 每个 session（= 一个 Bot）绑一张 GUI 会话卡片，切过去再说话 —— 上下文各管各的。
 */
import { buildChatPrompt, systemTextOf, userTextOf } from './gui-sessions.js'
import { GUI_TARGETS } from '../drivers/targets.js'
import { displayNameOf } from '../drivers/model-catalog.js'

export const ROUTE = 'agent-gui'
export const MODEL = 'workbuddy'

/** 模型 id 就是 GUI 的 id：workbuddy / workbuddy-ai */
const nameOf = id => GUI_TARGETS[id]?.name ?? id

const chunk = {
  start: (index = 0) => ({ type: 'block-start', index, blockType: 'text' }),
  delta: (text, index = 0) => ({ type: 'text-delta', index, text }),
  end: (text, index = 0) => ({ type: 'block-end', index, block: { type: 'text', text } }),
  finish: (reason = { kind: 'stop' }) => ({ type: 'finish', reason }),
  fail: (code, message) => ({ type: 'finish', reason: { kind: 'aborted', failure: { code, message } } }),
}

function textChunks(text) {
  const out = [chunk.start(), chunk.delta(text), chunk.end(text), chunk.finish()]
  return out
}

/** 本地摘要：压缩/handoff 用，不碰 GUI */
function digest(messages) {
  const list = Array.isArray(messages) ? messages : []
  const lines = list.slice(-12).map(m => `${m.role === 'user' ? '用户' : '助手'}：${userTextOf([m]) || ''}`).filter(l => l.length > 4)
  const text = ['前情摘要（本地生成，未经过 GUI）：', ...lines].join('\n').slice(0, 3000)
  return text || '前情摘要：无。'
}

const titleOf = text => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  return clean.slice(0, 30) || '新对话'
}

/** 串行闸门：同一时刻只有一个请求能碰 GUI */
function createGate() {
  let tail = Promise.resolve()
  return {
    run(fn) {
      const next = tail.then(fn, fn)
      tail = next.catch(() => {})
      return next
    },
  }
}

/**
 * @param {object} deps
 * @param {object} [deps.chat]      单 GUI 模式的会话级驱动（测试常用）
 * @param {object} [deps.chats]     ｜多 GUI 模式：{ [targetId]: chat }，一份 GUI 一个
 * @param {string[]} [deps.targets] 对外暴露的模型 id 顺序；默认取 chats 的键
 * @param {object[]} [deps.models]  再铺一层"GUI 内部的模型"：
 *   [{ id: 'trae/deepseek-v4.1-flash', target: 'trae', model: 'DeepSeek-V4.1-Flash', name, description }]
 *   选中它 = 先用这份 GUI 切到该模型，再投递；每轮投递前都会核对一次（不一致才切）。
 * @param {object} deps.sessions    createSessionMap 的返回
 * @param {Function} [deps.log]
 * @param {number} [deps.replyTimeoutMs]
 */
export function createGuiAdapter({ chat, chats, targets, models, sessions, log = () => {}, replyTimeoutMs = 10 * 60_000 } = {}) {
  const pool = { ...(chats || {}) }
  if (chat) pool[MODEL] = chat
  const ids = (Array.isArray(targets) && targets.length ? targets : Object.keys(pool)).filter(id => pool[id])
  if (!ids.length) throw Object.assign(new Error('没有可用的 GUI'), { code: 'NO_DRIVER' })

  // GUI 内部模型：id → 条目；只有 target 存在的那几条才算
  const fineModels = (Array.isArray(models) ? models : []).filter(m => m && m.id && pool[m.target])
  const modelById = new Map(fineModels.map(m => [m.id, m]))

  // 一份 GUI 一个闸门：两个窗口可以并行，同一个窗口只能串行
  const gates = new Map()
  const gateFor = id => {
    if (!gates.has(id)) gates.set(id, createGate())
    return gates.get(id)
  }

  // 多 GUI 时，同一个 Bot 在两份 GUI 里的卡片标题不同，映射键要带 GUI 前缀
  const multi = ids.length > 1
  const keyOf = (targetId, sessionId) => (multi ? `${targetId}::${sessionId}` : sessionId)
  const labelOf = (targetId, sessionId) => {
    const key = keyOf(targetId, sessionId)
    const hit = sessions.get(key)
    if (hit) return hit
    // 老映射没带前缀：只有默认那份 GUI 能沿用，别让两个 Bot 抢同一张卡
    return targetId === MODEL ? sessions.get(sessionId) : undefined
  }

  const targetOf = options => {
    const want = options?.model
    if (modelById.has(want)) return modelById.get(want).target
    return pool[want] ? want : ids[0]
  }

  /** 这次请求要的 GUI 内部模型（裸 id = 用界面当前那款，不切） */
  const guiModelOf = options => modelById.get(options?.model)?.model ?? ''

  async function ensureConversation(target, sessionId) {
    const known = labelOf(target, sessionId)?.label
    const g = pool[target]
    if (known) {
      const ok = await g.openConversation(known)
      if (ok) return known
      log(`[agent-gui] ${nameOf(target)} 上找不到会话「${known}」，新建一个`)
    }
    await g.newConversation()
    return ''
  }

  async function run(options) {
    const target = targetOf(options)
    const g = pool[target]
    const sessionId = options?.sessionId
    const user = userTextOf(options?.messages)
    const system = systemTextOf(options)

    if (!user) return { text: '（这一轮没有收到文字）', label: '' }

    // GUI 没开就先拉起来：下面切模型、切会话都要碰窗口
    await g.ready?.(options?.signal)

    // 每轮投递前核对模型：选的是「模型名 · GUI 名」就切过去，已经是它就不动
    const wantModel = guiModelOf(options)
    if (wantModel && typeof g.ensureModel === 'function') {
      const ok = await g.ensureModel(wantModel)
      if (!ok) log(`[agent-gui] ${nameOf(target)} 切不到「${wantModel}」，按当前模型继续`)
    }

    const hint = await ensureConversation(target, sessionId)
    const prompt = buildChatPrompt({ system, user, botName: '' })
    // 预算按 GUI 自己的上限来，别用插件配置里那个"预期任务时长"（默认 10 分钟）。
    // 任务型 GUI 跑 20~30 分钟是常态，写死 10 分钟会把还在跑的任务判成失败。
    const res = await g.ask(prompt, { signal: options?.signal, timeoutMs: g.replyTimeoutMs ?? replyTimeoutMs })

    // 第一次说话后，卡片标题才有意义：记下来，下次直接切回来
    const key = keyOf(target, sessionId)
    if (sessionId && !hint && res.conversationLabel) sessions.set(key, res.conversationLabel)
    else if (sessionId && hint && res.conversationLabel && res.conversationLabel !== hint) {
      // 标题随时间变化（"3分钟前"被剥掉后仍可能改名），跟着更新
      sessions.set(key, res.conversationLabel)
    }
    return { text: res.text, label: res.conversationLabel, minutes: res.minutes, target }
  }

  return {
    // registerAdapter 注册时会读这两个：providerInfo 的 id 必须等于路由，name 不能为空
    providerInfo(provider) {
      return { id: provider, name: ids.length > 1 ? 'Agent GUI' : `${nameOf(ids[0])}（Agent GUI）` }
    },
    // GUI 不是 HTTP 请求：重试由它自己的队列决定，这里声明"不重试"，别让 llm 层再补一次
    providerRetryPolicy() {
      return { mode: 'normal', maxRetries: 0, retryableCodes: ['TRANSPORT'], initialDelayMs: 500, maxDelayMs: 10_000, jitterRatio: 0 }
    },

    async listModels(route) {
      if (route !== ROUTE) return []
      return [
        ...ids.map(id => ({
          provider: ROUTE,
          id,
          name: `${nameOf(id)}（Agent GUI）`,
          description: `交给桌面上的 ${nameOf(id)} 干活，用它界面里当前那款模型`,
          inputModalities: ['text'],
        })),
        ...fineModels.map(m => ({
          provider: ROUTE,
          id: m.id,
          name: `${displayNameOf(m)} · ${nameOf(m.target)}`,
          description: m.description ? `${m.description}（${nameOf(m.target)}）` : `指定 ${nameOf(m.target)} 用「${m.model}」作答`,
          inputModalities: ['text'],
        })),
      ]
    },

    async resolveModel(route, model) {
      const hit = modelById.get(model)
      const id = hit ? model : (pool[model] ? model : ids[0])
      const target = hit ? hit.target : id
      return {
        provider: route || ROUTE,
        id,
        name: hit ? `${displayNameOf(hit)} · ${nameOf(hit.target)}` : `${nameOf(id)}（Agent GUI）`,
        inputModalities: ['text'],
        // GUI 不报窗口；给保守值，让上下文视图和压缩策略有据可依
        context: { contextWindow: 32_000 },
        ...(hit ? { target } : {}),
      }
    },

    async *stream(options) {
      const purpose = options?.purpose
      if (purpose === 'session-title') {
        for (const c of textChunks(titleOf(userTextOf(options?.messages)))) yield c
        return
      }
      if (purpose === 'compaction' || purpose === 'handoff') {
        for (const c of textChunks(digest(options?.messages))) yield c
        return
      }
      if (purpose === 'steward' || purpose === 'aside' || purpose === 'auto-review') {
        yield chunk.fail('INVALID_REQUEST', `agent-gui 不服务 ${purpose}：它会插队正在进行的 GUI 对话`)
        return
      }

      try {
        const target = targetOf(options)
        const res = await gateFor(target).run(() => run(options))
        log(`[agent-gui] ${nameOf(target)} ${res.minutes ? res.minutes.toFixed(1) : '?'} 分钟，会话「${res.label || '?'}」`)
        for (const c of textChunks(res.text)) yield c
      } catch (err) {
        // GUI 没起/没开调试口，是最高频的失败：给个能自解释的错误码
        const raw = err?.code
        const code = raw === 'NO_DRIVER' ? 'GUI_OFFLINE' : (raw || 'GUI_FAILED')
        const target = targetOf(options)
        const message = code === 'GUI_OFFLINE'
          ? `连不上 ${nameOf(target)}：先运行 node bin/gui-launch.mjs --gui ${target}，并保持窗口打开`
          : (err?.message || String(err))
        log(`[agent-gui] 失败 ${code}：${message}`)
        yield chunk.fail(code, message)
      }
    },
  }
}
