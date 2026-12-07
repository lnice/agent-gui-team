/**
 * 宿主入口：把桌面上的一份或多份 GUI 注册成 DSH 的模型路由（provider id = agent-gui）。
 *
 * ds-bot 的「本地智能体」本质就是 llm 适配器（src/host/local-agents/index.js 里
 * `llm().registerAdapter(routes, adapter)`），所以这里走同一条路：
 * 注册之后，模型选择器里每一份 GUI 各占一个模型：`workbuddy`、`workbuddy-ai`，
 * 给某个 Bot 选上哪个，它这条会话就由哪份 GUI 来答 —— 而 Bot 的名字、身份、长会话、
 * 群聊、记忆全部仍然是 ds-bot 自己的，不用改它一行代码。
 *
 * 职责边界：这里只管"接"，不管"人设"。人设由 Bot 的系统提示词带进来，
 * 我们把它放进投递正文的「常驻要求」段。
 */
import { createGuiAdapter, ROUTE } from './src/llm/adapter.js'
import { createSessionMap } from './src/llm/gui-sessions.js'
import { createChatFor } from './src/drivers/chat-factory.js'
import { resolveTarget } from './src/drivers/targets.js'
import { resolveRoot } from './src/core/paths.js'
import { readModelCache, expandModels } from './src/drivers/model-catalog.js'
import { startStatusServer } from './src/drivers/status.js'

export const name = 'agent-gui-llm'
export const inject = ['llm']

/**
 * 配置里的 targets 可以写：
 *   ['workbuddy', 'workbuddy-ai']                     —— 用清单里的默认端口
 *   [{ id: 'workbuddy-ai', port: 9333 }]              —— 临时换端口
 * 不写就退回老的单 GUI 写法（port 字段）。
 */
function buildChats(config = {}) {
  const raw = Array.isArray(config.targets) && config.targets.length
    ? config.targets
    : [{ id: 'workbuddy', port: config.port ?? undefined }]

  const chats = {}
  for (const item of raw) {
    const spec = typeof item === 'string' ? { id: item } : (item || {})
    const base = resolveTarget(spec.id)
    const port = Number(spec.port ?? base.port)
    chats[base.id] = createChatFor(base.id, { port, match: spec.match ?? base.match })
  }
  return chats
}

export function apply(ctx, config = {}) {
  const root = resolveRoot(config.workspace ? { AGENT_TEAM_WORKSPACE: config.workspace } : process.env)
  const chats = buildChats(config)
  const ids = Object.keys(chats)

  // 「GUI 内部模型」铺成模型条目：缓存（bin/refresh-models.mjs 生成）+ 内置兜底
  const cache = config.modelCatalog === false ? null : readModelCache(root, m => ctx.logger?.info?.(`[agent-gui-llm] ${m}`))
  const models = config.modelCatalog === false ? [] : expandModels(ids, cache, { log: m => ctx.logger?.info?.(`[agent-gui-llm] ${m}`) })

  const adapter = createGuiAdapter({
    chats,
    targets: ids,
    models,
    sessions: createSessionMap(root),
    log: m => ctx.logger?.info?.(`[agent-gui-llm] ${m}`),
    // 兜底值：真正每轮用的是驱动自己的 replyTimeoutMs（见 adapter.js 的 g.ask）。
    // 这里不再拿 maxTaskMinutes 当超时——那是"预计任务多长"，拿来当超时会把
    // 还在 GUI 里跑的长任务判成失败。
    replyTimeoutMs: (config.maxTaskMinutes ?? 30) * 60_000,
  })

  // 一个路由一个适配器；DSH 拿它去填 provider 列表和流式调用
  ctx.effect(() => ctx.llm.registerAdapter([ROUTE], adapter))
  ctx.effect(() => () => { for (const c of Object.values(chats)) c.close() })

  // 「本地 Agent」那一栏不显示命令行路径，改成各份 GUI 的当前登录情况：
  // 这里定时读账号 + 开一个 127.0.0.1 的小口，界面补丁从那儿取（bin/patch-dsbot-ui.mjs）
  if (config.statusServer !== false) {
    ctx.effect(() => {
      const status = startStatusServer({
        chats,
        root,
        log: m => ctx.logger?.info?.(`[agent-gui-llm] ${m}`),
      })
      return () => status.close()
    })
  }

  ctx.logger?.info?.(`[agent-gui-llm] 路由已挂：${ROUTE} / ${ids.join(', ')}；GUI 模型 ${models.length} 条${cache ? `（缓存 ${cache.updatedAt ?? '无时间'}）` : '（无缓存，用兜底清单）'}`)
}
