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

export const ROUTE = 'agent-gui'
export const MODEL = 'workbuddy'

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
 * @param {object} deps.chat       会话级驱动（createChatGui 的返回，或测试替身）
 * @param {object} deps.sessions   createSessionMap 的返回
 * @param {Function} [deps.log]
 * @param {number} [deps.replyTimeoutMs]
 */
export function createGuiAdapter({ chat, sessions, log = () => {}, replyTimeoutMs = 10 * 60_000 } = {}) {
  const gate = createGate()

  async function ensureConversation(sessionId) {
    const known = sessions.get(sessionId)?.label
    if (known) {
      const ok = await chat.openConversation(known)
      if (ok) return known
      log(`[agent-gui] 找不到会话「${known}」，新建一个`)
    }
    await chat.newConversation()
    return ''
  }

  async function run(options) {
    const sessionId = options?.sessionId
    const user = userTextOf(options?.messages)
    const system = systemTextOf(options)

    if (!user) return { text: '（这一轮没有收到文字）', label: '' }

    const hint = await ensureConversation(sessionId)
    const prompt = buildChatPrompt({ system, user, botName: '' })
    const res = await chat.ask(prompt, { signal: options?.signal, timeoutMs: replyTimeoutMs })

    // 第一次说话后，卡片标题才有意义：记下来，下次直接切回来
    if (sessionId && !hint && res.conversationLabel) sessions.set(sessionId, res.conversationLabel)
    else if (sessionId && hint && res.conversationLabel && res.conversationLabel !== hint) {
      // 标题随时间变化（"3分钟前"被剥掉后仍可能改名），跟着更新
      sessions.set(sessionId, res.conversationLabel)
    }
    return { text: res.text, label: res.conversationLabel, minutes: res.minutes }
  }

  return {
    // registerAdapter 注册时会读这两个：providerInfo 的 id 必须等于路由，name 不能为空
    providerInfo(provider) {
      return { id: provider, name: 'WorkBuddy（Agent GUI）' }
    },
    // GUI 不是 HTTP 请求：重试由它自己的队列决定，这里声明"不重试"，别让 llm 层再补一次
    providerRetryPolicy() {
      return { mode: 'normal', maxRetries: 0, retryableCodes: ['TRANSPORT'], initialDelayMs: 500, maxDelayMs: 10_000, jitterRatio: 0 }
    },

    async listModels(route) {
      if (route !== ROUTE) return []
      return [{
        provider: ROUTE,
        id: MODEL,
        name: 'WorkBuddy（Agent GUI）',
        description: '交给桌面上的 WorkBuddy 干活，产物落文件系统',
        inputModalities: ['text'],
      }]
    },

    async resolveModel(route, model) {
      return {
        provider: route || ROUTE,
        id: model || MODEL,
        name: 'WorkBuddy（Agent GUI）',
        inputModalities: ['text'],
        // GUI 不报窗口；给保守值，让上下文视图和压缩策略有据可依
        context: { contextWindow: 32_000 },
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
        const res = await gate.run(() => run(options))
        log(`[agent-gui] ${res.minutes ? res.minutes.toFixed(1) : '?'} 分钟，会话「${res.label || '?'}」`)
        for (const c of textChunks(res.text)) yield c
      } catch (err) {
        // GUI 没起/没开调试口，是最高频的失败：给个能自解释的错误码
        const raw = err?.code
        const code = raw === 'NO_DRIVER' ? 'GUI_OFFLINE' : (raw || 'GUI_FAILED')
        const message = code === 'GUI_OFFLINE'
          ? '连不上 WorkBuddy：请用 --remote-debugging-port=9222 启动它，并保持窗口打开'
          : (err?.message || String(err))
        log(`[agent-gui] 失败 ${code}：${message}`)
        yield chunk.fail(code, message)
      }
    },
  }
}
