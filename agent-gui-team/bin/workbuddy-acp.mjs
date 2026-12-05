#!/usr/bin/env node
/**
 * ds-bot「本地 Agent」用的 ACP CLI 入口。
 *
 * ds-bot 用这个命令起进程，然后通过 stdin/stdout 说 ACP；我们把它翻译成
 * WorkBuddy 窗口里的对话。窗口没开就直接报错（ds-bot 会把 stderr 带进错误信息）。
 *
 *   node bin/workbuddy-acp.mjs
 */
import process from 'node:process'
import { serveAcp } from '../src/acp/server.js'
import { createSessionMap, readMap, writeMap } from '../src/llm/gui-sessions.js'
import { createChatGui } from '../src/drivers/workbuddy-chat.js'
import { resolveRoot } from '../src/core/paths.js'

const root = resolveRoot(process.env)
const sessions = createSessionMap(root)

// 调试日志只写 stderr：stdout 是协议通道，混一个字都会让 ds-bot 解析失败
const log = message => process.stderr.write(`[workbuddy-gui] ${message}\n`)

const chat = createChatGui({
  port: Number(process.env.WORKBUDDY_PORT ?? 9222),
  match: process.env.WORKBUDDY_MATCH ?? 'WorkBuddy',
})

// 先确认窗口在，不在就立刻失败，别让 ds-bot 等 20 分钟
try {
  await chat.read()
} catch (error) {
  log(`连不上 WorkBuddy：${error?.message ?? error}`)
  log('请用 --remote-debugging-port=9222 启动 WorkBuddy，并保持窗口打开')
  process.exit(1)
}

log(`ACP 就绪，会话映射：${root}`)
serveAcp({ input: process.stdin, output: process.stdout, chat, sessions, log })

process.stdin.on('end', () => { chat.close(); process.exit(0) })
