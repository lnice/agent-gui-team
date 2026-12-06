#!/usr/bin/env node
/**
 * 刷一遍"每份 GUI 里能选哪些模型"，落到 $DSH_HOME/agent-team/gui-models.json。
 *
 *   node bin/refresh-models.mjs                 # 三份都刷
 *   node bin/refresh-models.mjs --gui trae      # 只刷一份
 *
 * 会点开各 GUI 的模型下拉（只读、不选），需要 GUI 已经带调试口启动。
 * 刷完要重启 DSH，模型选择器才会读到新清单。
 */
import { GUI_TARGETS, resolveTarget, TARGET_IDS } from '../src/drivers/targets.js'
import { createChatFor } from '../src/drivers/chat-factory.js'
import { resolveRoot } from '../src/core/paths.js'
import { readModelCache, writeModelCache } from '../src/drivers/model-catalog.js'

const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}

const root = resolveRoot(process.env)
const only = argOf('gui', '')
const targets = only ? [resolveTarget(only).id] : TARGET_IDS

const cache = readModelCache(root) ?? { targets: {} }
let ok = 0

for (const id of targets) {
  const t = GUI_TARGETS[id]
  const chat = createChatFor(id, {})
  try {
    const current = chat.currentModel ? await chat.currentModel() : ''
    const models = chat.listModels ? await chat.listModels() : []
    if (!models.length) throw new Error('没读到模型清单（窗口没开调试口？）')
    cache.targets[id] = {
      gui: t.name,
      current,
      models: models.map(m => ({ name: m.name, note: m.note ?? '', price: m.price ?? '' })),
      updatedAt: new Date().toISOString(),
    }
    ok += 1
    console.log(`● ${t.name}：当前 ${current || '?'}，可选 ${models.length} 个`)
  } catch (err) {
    console.log(`○ ${t.name}：${err.message}（保留旧记录）`)
  } finally {
    chat.close?.()
  }
}

cache.updatedAt = new Date().toISOString()
const file = writeModelCache(root, cache)
console.log(`\n${ok}/${targets.length} 份刷新成功 → ${file}`)
console.log('重启 DSH 后，模型选择器里会出现「模型名 · GUI 名」这些条目。')
process.exit(ok ? 0 : 1)
