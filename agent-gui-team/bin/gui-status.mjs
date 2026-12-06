#!/usr/bin/env node
/**
 * 命令行看/刷各份 GUI 的登录情况（界面里「Agent GUI」那一行显示的就是这个）。
 *
 *   node bin/gui-status.mjs               # 现读一次，打印
 *   node bin/gui-status.mjs --write       # 现读并写到 $DSH_HOME/agent-team/gui-status.json
 *   node bin/gui-status.mjs --gui trae    # 只看一份
 */
import process from 'node:process'
import { createChatFor } from '../src/drivers/chat-factory.js'
import { resolveTarget, TARGET_IDS } from '../src/drivers/targets.js'
import { resolveRoot } from '../src/core/paths.js'
import { collectStatus, writeStatus, statusPathOf } from '../src/drivers/status.js'

const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}
const ids = argOf('gui', '')
  ? [resolveTarget(argOf('gui')).id]
  : TARGET_IDS.filter(id => argv.includes('--all') || TARGET_IDS.length <= 3)

const root = resolveRoot(process.env)
const chats = {}
for (const id of ids) {
  const target = resolveTarget(id)
  chats[id] = createChatFor(id, { port: target.port, match: target.match })
}

const snapshot = await collectStatus(chats)
for (const [id, st] of Object.entries(snapshot.targets)) {
  const line = !st.ok
    ? `未连接${st.error ? `（${st.error}）` : ''}`
    : st.signedIn
      ? `已登录${st.account ? ` · ${st.account}` : ''}${st.plan ? ` · ${st.plan}` : ''}`
      : '未登录'
  process.stdout.write(`${st.gui.padEnd(14, ' ')} ${line}\n`)
}

if (argv.includes('--write')) {
  writeStatus(root, snapshot)
  process.stdout.write(`\n已写入 ${statusPathOf(root)}\n`)
}

for (const chat of Object.values(chats)) chat.close?.()
process.exit(0)
