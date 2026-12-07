/**
 * 按 target 造"会话级驱动"。
 *
 * 上层（LLM 适配器 / ACP）只认一套接口：read / newConversation /
 * openConversation / ask / close。底下是 WorkBuddy 还是 Trae，由 targets.js 里的
 * driver 字段决定 —— 加一份新 GUI 不用改上层。
 */
import { createChatGui } from './workbuddy-chat.js'
import { createTraeChat, TRAE_SOLO_SELECTORS } from './trae-chat.js'
import { createQoderChat } from './qoder-chat.js'
import { createMiaoshouChat } from './miaoshou-chat.js'
import { createStepcodeChat } from './stepcode-chat.js'
import { createZcodeChat } from './zcode-chat.js'
import { createQwenworkChat } from './qwenwork-chat.js'
import { createLoomyChat } from './loomy-chat.js'
import { createRaccoonChat } from './raccoon-chat.js'
import { createQianwengoChat } from './qianwengo-chat.js'
import { createMinimaxChat } from './minimax-chat.js'
import { createOrcatermChat } from './orcaterm-chat.js'
import { createDoubaoChat } from './doubao-chat.js'
import { createChatGui as createMarvisChat } from './marvis-chat.js'
import { resolveTarget } from './targets.js'
import { ensureRunning } from './launch.js'
import { windowState, minimizeWindow } from './win-focus.js'
import { startApprovalWatch } from './approval.js'
import { scanImages, diffImages, formatImages } from './images.js'

/** driverOptions.sel 现在只服务 Trae 系：'solo' = 国际版 Solo 页那套 */
const DRIVER_OPTIONS = {
  solo: { sel: TRAE_SOLO_SELECTORS },
}

/**
 * 投递前先确认 GUI 的调试口可用，连不上就自动拉起来（只针对"没在运行"的情况；
 * 已开但没带调试口的不杀，交给 ensureRunning 抛可操作提示）。
 * 只包 ask / ready —— 登录状态、模型清单这类"列一下"的场景不该弹窗口。
 */
const sleep = ms => new Promise(r => setTimeout(r, ms))

/** 刚拉起的窗口：端口通了不代表页面渲染完了，等到关键状态连续两次一致再交出去 */
async function waitUsable(chat, { timeoutMs = 25_000, signal } = {}) {
  const deadline = Date.now() + timeoutMs
  const sigOf = s => JSON.stringify({
    hasNew: s?.hasNew,
    hasEditable: s?.hasEditable,
    box: s?.newBox ?? null,
    chars: s?.chars,
    cards: s?.cards?.length ?? 0,
  })
  let prev = ''
  while (Date.now() < deadline) {
    if (signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' })
    try {
      const snap = await chat.read()
      const sig = sigOf(snap)
      // hasNew / hasEditable 是部分驱动才有的字段；没有该字段视为不受限
      const usable = !!snap && snap.hasNew !== false && snap.hasEditable !== false
      if (usable && sig === prev) return true
      prev = sig
    } catch {
      prev = ''
    }
    await sleep(600)
  }
  return false
}

function withAutoLaunch(chat, target, log) {
  const ask = typeof chat?.ask === 'function' ? chat.ask.bind(chat) : null
  if (!ask) return chat
  return {
    ...chat,
    /** 上层在碰窗口之前（ensureModel / newConversation / ask）先调它，确保 GUI 在跑且页面可用 */
    async ready(signal) {
      const result = await ensureRunning(target, { log, signal })
      if (result.started) await waitUsable(chat, { signal })
      return result
    },
    async ask(prompt, options = {}) {
      if (options.signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' })
      await ensureRunning(target, { log, signal: options.signal })
      // 如果窗口本来是缩在任务栏里的（大多是我们自己拉起来后又缩回去的），
      // 这一轮可能被驱动的 ensureVisible 恢复出来发消息，发完得还回去，
      // 否则用户桌面会留一堆窗口。用户自己开着的窗口不动。
      const before = windowState(target.process)
      // 授权弹窗的监视线程：与 ask 并发跑，所有 GUI 共用一套探测逻辑，
      // 驱动本身不用知道"审批"这回事。onApproval 存在时才起。
      // 同时把 onApproval 挂到原始驱动对象上——个别驱动（WorkBuddy）会据此
      // 决定"遇到弹窗是报错还是交出去"。
      const prevApproval = chat.onApproval
      if (typeof options.onApproval === 'function') chat.onApproval = options.onApproval
      const watcher = typeof options.onApproval === 'function'
        ? startApprovalWatch(chat, options.onApproval, { log })
        : null
      // 界面图片：ACP 那条路只有文本块能过（ds-bot 侧 textOf 会丢掉 image），
      // 所以先记下当前有哪些图，这一轮结束后把新出现的解析成本地路径贴到正文尾巴上。
      const imgsOf = async () => {
        if (typeof chat.raw !== 'function') return []
        try {
          return await scanImages(await chat.raw())
        } catch {
          return []
        }
      }
      const imgsBefore = await imgsOf()
      try {
        const res = await ask(prompt, options)
        if (res && typeof res.text === 'string') {
          try {
            const added = diffImages(imgsBefore, await imgsOf())
            if (added.length > 0) res.text += formatImages(added)
          } catch {
            /* 图片只是附赠信息，取不到就算了 */
          }
        }
        return res
      } finally {
        watcher?.stop()
        chat.onApproval = prevApproval
        if (before.ok && before.iconic) minimizeWindow(target.process)
      }
    },
  }
}

const FACTORY = {
  'workbuddy-chat': createChatGui,
  'trae-chat': createTraeChat,
  'qoder-chat': createQoderChat,
  'miaoshou-chat': createMiaoshouChat,
  'stepcode-chat': createStepcodeChat,
  'zcode-chat': createZcodeChat,
  'qwenwork-chat': createQwenworkChat,
  'loomy-chat': createLoomyChat,
  'raccoon-chat': createRaccoonChat,
  'qianwengo-chat': createQianwengoChat,
  'minimax-chat': createMinimaxChat,
  'orcaterm-chat': createOrcatermChat,
  'doubao-chat': createDoubaoChat,
  'marvis-chat': createMarvisChat,
}

export function createChatFor(targetId, options = {}) {
  const t = resolveTarget(targetId)
  const make = FACTORY[t.driver ?? 'workbuddy-chat']
  if (!make) {
    throw Object.assign(new Error(`${t.name} 没有对应的会话驱动（${t.driver}）`), { code: 'NO_DRIVER' })
  }
  const extra = DRIVER_OPTIONS[t.driverOptions?.sel] ?? {}
  const chat = make({
    port: options.port ?? t.port,
    match: options.match ?? t.match,
    process: options.process ?? t.process,
    ...(t.model ? { model: options.model ?? t.model } : {}),
    ...extra,
    ...options,
  })
  return withAutoLaunch(chat, t, options.log ?? (() => {}))
}


