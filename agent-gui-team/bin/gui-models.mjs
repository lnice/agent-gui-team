#!/usr/bin/env node
/**
 * 读某份 GUI 现在用的是哪款模型、还能选哪些。
 *
 *   node bin/gui-models.mjs              # 默认 WorkBuddy（目前只有 Trae 支持列清单）
 *   node bin/gui-models.mjs --gui trae
 *
 * 只读，不改选择：Trae 会点开下拉、边滚边收、再按 Esc 关掉。
 */
import { resolveTarget } from '../src/drivers/targets.js'
import { createChatFor } from '../src/drivers/chat-factory.js'

const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}

const target = resolveTarget(argOf('gui', 'workbuddy'))
const chat = createChatFor(target.id, { port: target.port, match: target.match, process: target.process, model: target.model })

try {
  const now = chat.currentModel ? await chat.currentModel() : (await chat.read()).model
  console.log(`${target.name} 当前模型：${now || '（界面上没读到）'}`)
  if (!chat.listModels) {
    console.log('这份 GUI 的驱动还没做"列模型"，只有当前模型可读。')
    process.exit(0)
  }
  const list = await chat.listModels()
  console.log(`可选 ${list.length} 个：`)
  for (const m of list) {
    const isNow = m.selected === true || m.name === now
    const mark = isNow ? '← 当前' : ''
    console.log(`  ${m.name.padEnd(24)} ${(m.note || '').padEnd(8)} ${m.price || ''} ${mark}`)
  }
} finally {
  chat.close?.()
}
