/**
 * 按 target 造"会话级驱动"。
 *
 * 上层（LLM 适配器 / ACP）只认一套接口：read / newConversation /
 * openConversation / ask / close。底下是 WorkBuddy 还是 Trae，由 targets.js 里的
 * driver 字段决定 —— 加一份新 GUI 不用改上层。
 */
import { createChatGui } from './workbuddy-chat.js'
import { createTraeChat } from './trae-chat.js'
import { createQoderChat } from './qoder-chat.js'
import { resolveTarget } from './targets.js'

const FACTORY = {
  'workbuddy-chat': createChatGui,
  'trae-chat': createTraeChat,
  'qoder-chat': createQoderChat,
}

export function createChatFor(targetId, options = {}) {
  const t = resolveTarget(targetId)
  const make = FACTORY[t.driver ?? 'workbuddy-chat']
  if (!make) {
    throw Object.assign(new Error(`${t.name} 没有对应的会话驱动（${t.driver}）`), { code: 'NO_DRIVER' })
  }
  return make({
    port: options.port ?? t.port,
    match: options.match ?? t.match,
    ...(t.model ? { model: options.model ?? t.model } : {}),
    ...options,
  })
}
