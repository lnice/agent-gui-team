#!/usr/bin/env node
/**
 * ds-bot「本地 Agent」用的 ACP CLI 入口。
 *
 * ds-bot 用这个命令起进程，然后通过 stdin/stdout 说 ACP；我们把它翻译成
 * 某个 GUI 窗口里的对话。窗口没开就直接报错（ds-bot 会把 stderr 带进错误信息）。
 *
 *   node bin/agent-acp.mjs                      # 默认 WorkBuddy（9222）
 *   node bin/agent-acp.mjs --gui loomy           # 讯飞 Loomy（9231）
 *
 * 一份 GUI 对应 ds-bot 里一条「本地 Agent › Agent GUI」登记，各自带 --gui 参数，
 * 互不影响；登记用的命令壳是 bin/agent-gui.cmd（同样按 --gui 转发到这里）。
 */
import process from 'node:process'
import { serveAcp } from '../src/acp/server.js'
import { createSessionMap } from '../src/llm/gui-sessions.js'
import { createChatFor } from '../src/drivers/chat-factory.js'
import { resolveTarget } from '../src/drivers/targets.js'
import { resolveRoot } from '../src/core/paths.js'
import { readModelCache, expandModels, displayNameOf } from '../src/drivers/model-catalog.js'

const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}

// 环境变量兜底：AGENT_GUI_* 是现行名，WORKBUDDY_* 留着认老配置。
const envOf = (name) => process.env[`AGENT_GUI_${name}`] ?? process.env[`WORKBUDDY_${name}`]

const target = resolveTarget(argOf('gui', envOf('GUI') ?? 'workbuddy'))
const port = Number(argOf('port', envOf('PORT') ?? target.port))
const match = argOf('match', envOf('MATCH') ?? target.match)

const root = resolveRoot(process.env)
const sessions = createSessionMap(root)

// 调试日志只写 stderr：stdout 是协议通道，混一个字都会让 ds-bot 解析失败
const log = message => process.stderr.write(`[${target.id}] ${message}\n`)

// 单轮上限：显式传参 > 环境变量 > 驱动自带默认值。
//
// 为什么要有外部覆盖：每个驱动的默认值写在源码里，改一次要动十几个文件；
// 而这个进程是 ds-bot 单独 spawn 的，读不到插件的 cordis 配置（maxTaskMinutes
// 只管插件自己的派活面板和 llm 路由，管不到这里）。环境变量是最干净的口子，
// 改完重连 Bot 就生效，不用改代码也不用动 ds-bot 的 localAgent 定义。
//
//   --task-minutes 45  或  AGENT_GUI_TASK_MINUTES=45
const taskMinutes = Number(argOf('task-minutes', envOf('TASK_MINUTES') ?? 0))
const replyOverride = Number.isFinite(taskMinutes) && taskMinutes > 0 ? { replyTimeoutMs: Math.round(taskMinutes * 60_000) } : {}

const chat = createChatFor(target.id, { port, match, log, ...replyOverride })
if (replyOverride.replyTimeoutMs) log(`单轮上限 ${taskMinutes} 分钟（外部指定）`)

// 启动时探一次窗口：放后台，既不退出也不阻塞 initialize。
//  - 不退出：ds-bot 挂载本地 Agent 时先发 initialize（不碰 GUI），exit(1) 会让它报
//    「WorkBuddy exited (1)」，Bot 还没建完就红了。
//  - 不阻塞：GUI 没开时驱动要等 waitForPort 15s，而 ds-bot 的 initialize 只有 30s，
//    同步 await 会让"创建 Bot"明显卡顿。
// 真正要投递时 chat-factory 会再把没在运行的 GUI 拉起来。
void (async () => {
  try {
    await chat.read()
    log(`已连上 ${target.name}（127.0.0.1:${port}）`)
  } catch (error) {
    const raw = String(error?.message ?? error)
    const why = /fetch failed|ECONNREFUSED|aborted|timeout/i.test(raw) ? '端口没监听' : raw
    log(`暂时连不上 ${target.name}（127.0.0.1:${port}）：${why}`)
    log(`不影响创建 Bot；第一次对话时会自动启动它（也可以先手动跑 node bin/gui-launch.mjs --gui ${target.id}）`)
  }
})()

log(`ACP 就绪（${target.name}@${port}），会话映射：${root}`)

// 上报这份 GUI 能选哪些模型：不上报的话，Bot 详情里的"模型"只有「CLI 默认」。
// 清单来自缓存（bin/refresh-models.mjs），没有就用兜底；modelId 用 slug，name 是给人看的。
const catalog = expandModels([target.id], readModelCache(root))
const acpModels = catalog.map(m => ({
  modelId: m.id.slice(`${target.id}/`.length),
  // 名字带倍率（免费写「免费」），GUI 里的原名放 model 字段给切换/核对用
  name: displayNameOf(m),
  model: m.model,
  free: m.free || undefined,
  description: m.description || undefined,
}))
log(`上报模型 ${acpModels.length} 个：${acpModels.slice(0, 4).map(m => m.name).join('、')}${acpModels.length > 4 ? '…' : ''}`)

// 当前模型只信 GUI 实况。缓存里那份 current 是上次刷新时记的，GUI 换了模型它不会跟着变
// （Trae 就是这么被报成 Kuka-T 的：缓存还停在旧模型，清单第一项恰好也是它），
// 拿它当"当前"会把错值固化进 ds-bot 的会话模型选择里。读不到就报空，让上层显示默认。
const currentModelName = async () => {
  try {
    const live = await Promise.race([chat.currentModel?.() ?? '', new Promise(r => setTimeout(() => r(''), 2500))])
    return live || ''
  } catch {
    return ''
  }
}

serveAcp({
  input: process.stdin,
  output: process.stdout,
  chat,
  sessions,
  log,
  agentName: target.name,
  models: acpModels,
  readCurrentModel: currentModelName,
})

process.stdin.on('end', () => { chat.close(); process.exit(0) })
