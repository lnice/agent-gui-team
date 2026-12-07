/**
 * 单轮上限的配置链。
 *
 * 之前每个驱动在自己源码里各写一个默认值（10 / 20 / 25 三种），而 ACP 入口
 * 又没有覆盖口子，于是同一个系统里换个 GUI 换个上限——WorkBuddy 这种主力
 * 只有 10 分钟，稍长的任务必挂。
 *
 * 这里钉住三件事：
 *   ① 所有驱动的默认值一致
 *   ② 默认值够长（GUI 任务动辄二三十分钟）
 *   ③ 外部能覆盖（createChatFor 的 options 优先于驱动默认）
 */
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createChatFor } from '../src/drivers/chat-factory.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const dir = path.join(here, '..', 'src', 'drivers')
const MIN_MINUTES = 25

const seen = new Map()
for (const file of fs.readdirSync(dir).filter(f => f.endsWith('-chat.js'))) {
  const src = fs.readFileSync(path.join(dir, file), 'utf8')
  const m = /replyTimeoutMs:\s*(\d+)\s*\*\s*60_000/.exec(src)
  if (!m) continue
  seen.set(file, Number(m[1]))
}

assert.ok(seen.size >= 14, `应当至少 14 份驱动带默认上限，实际 ${seen.size}`)

const distinct = [...new Set(seen.values())]
assert.equal(distinct.length, 1, `默认上限应当一致，实际有 ${distinct.length} 种：${distinct.join(' / ')}`)
const minutes = distinct[0]
assert.ok(minutes >= MIN_MINUTES, `默认上限 ${minutes} 分钟太短，GUI 任务会中途被掐断`)

// 外部覆盖：options 里的值必须压过驱动默认（agent-acp.mjs 就是靠这条通路）
const overridden = createChatFor('zcode', { replyTimeoutMs: 45 * 60_000 })
assert.equal(overridden.replyTimeoutMs, 45 * 60_000, '外部传入的 replyTimeoutMs 应当覆盖驱动默认')

// 不传时必须落到默认值
const plain = createChatFor('zcode')
assert.equal(plain.replyTimeoutMs, minutes * 60_000, '不传时应当用驱动默认')

console.log(`单轮上限：14 份统一 ${minutes} 分钟，外部可覆盖，通过。`)
