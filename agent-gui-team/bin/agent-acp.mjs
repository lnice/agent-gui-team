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

const chat = createChatFor(target.id, { port, match })

// 先确认窗口在，不在就立刻失败，别让 ds-bot 等 20 分钟
try {
  await chat.read()
} catch (error) {
  log(`连不上 ${target.name}（127.0.0.1:${port}）：${error?.message ?? error}`)
  log(`先在终端跑：node bin/gui-launch.mjs --gui ${target.id}，并保持窗口打开`)
  process.exit(1)
}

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

// 当前模型优先问 GUI，读不到就用缓存里记的（窗口没开也不至于报错）
const cachedCurrent = readModelCache(root)?.targets?.[target.id]?.current ?? ''
const currentModelName = async () => {
  try {
    const live = await Promise.race([chat.currentModel?.() ?? '', new Promise(r => setTimeout(() => r(''), 2500))])
    return live || cachedCurrent
  } catch {
    return cachedCurrent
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
