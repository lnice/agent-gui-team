#!/usr/bin/env node
/**
 * ds-bot「本地 Agent」用的 ACP CLI 入口。
 *
 * ds-bot 用这个命令起进程，然后通过 stdin/stdout 说 ACP；我们把它翻译成
 * 某个 GUI 窗口里的对话。窗口没开就直接报错（ds-bot 会把 stderr 带进错误信息）。
 *
 *   node bin/workbuddy-acp.mjs                      # 默认 WorkBuddy（9222）
 *   node bin/workbuddy-acp.mjs --gui workbuddy-ai   # WorkBuddy AI（9223）
 *
 * 两套注册：ds-bot 的「创建 Bot › 本地 Agent › Agent GUI」里就是两条，
 * 各自带 --gui 参数，互不影响。
 */
import process from 'node:process'
import { serveAcp } from '../src/acp/server.js'
import { createSessionMap } from '../src/llm/gui-sessions.js'
import { createChatFor } from '../src/drivers/chat-factory.js'
import { resolveTarget } from '../src/drivers/targets.js'
import { resolveRoot } from '../src/core/paths.js'

const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}

const target = resolveTarget(argOf('gui', process.env.WORKBUDDY_GUI ?? 'workbuddy'))
const port = Number(argOf('port', process.env.WORKBUDDY_PORT ?? target.port))
const match = argOf('match', process.env.WORKBUDDY_MATCH ?? target.match)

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
serveAcp({ input: process.stdin, output: process.stdout, chat, sessions, log, agentName: target.name })

process.stdin.on('end', () => { chat.close(); process.exit(0) })
