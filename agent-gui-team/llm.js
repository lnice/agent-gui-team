/**
 * 宿主入口：把 WorkBuddy 注册成一个 DSH 模型路由（provider id = agent-gui）。
 *
 * ds-bot 的「本地智能体」本质就是 llm 适配器（src/host/local-agents/index.js 里
 * `llm().registerAdapter(routes, adapter)`），所以这里走同一条路：
 * 注册之后，ds-bot / DSH 的模型选择器里会多一个「WorkBuddy（Agent GUI）」，
 * 给某个 Bot 选上，它这条会话就由 GUI 来答 —— 而 Bot 的名字、身份、长会话、
 * 群聊、记忆全部仍然是 ds-bot 自己的，不用改它一行代码。
 *
 * 职责边界：这里只管"接"，不管"人设"。人设由 Bot 的系统提示词带进来，
 * 我们把它放进投递正文的「常驻要求」段。
 */
import { createGuiAdapter, MODEL, ROUTE } from './src/llm/adapter.js'
import { createSessionMap } from './src/llm/gui-sessions.js'
import { createChatGui } from './src/drivers/workbuddy-chat.js'
import { resolveRoot } from './src/core/paths.js'

export const name = 'agent-gui-llm'
export const inject = ['llm']

export function apply(ctx, config = {}) {
  const root = resolveRoot(config.workspace ? { AGENT_TEAM_WORKSPACE: config.workspace } : process.env)
  const chat = createChatGui({ port: config.port ?? 9222 })
  const adapter = createGuiAdapter({
    chat,
    sessions: createSessionMap(root),
    log: m => ctx.logger?.info?.(`[agent-gui-llm] ${m}`),
    replyTimeoutMs: (config.maxTaskMinutes ?? 10) * 60_000,
  })

  // 一个路由一个适配器；DSH 拿它去填 provider 列表和流式调用
  ctx.effect(() => ctx.llm.registerAdapter([ROUTE], adapter))
  ctx.effect(() => () => chat.close())

  ctx.logger?.info?.(`[agent-gui-llm] 路由已挂：${ROUTE}/${MODEL}`)
}
