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

/** driverOptions.sel 现在只服务 Trae 系：'solo' = 国际版 Solo 页那套 */
const DRIVER_OPTIONS = {
  solo: { sel: TRAE_SOLO_SELECTORS },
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
  return make({
    port: options.port ?? t.port,
    match: options.match ?? t.match,
    process: options.process ?? t.process,
    ...(t.model ? { model: options.model ?? t.model } : {}),
    ...extra,
    ...options,
  })
}


