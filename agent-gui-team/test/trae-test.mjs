/**
 * Trae CN 驱动：不连 GUI，先验能离线验的部分。
 *
 *   node test/trae-test.mjs
 */
import assert from 'node:assert/strict'
import { cleanTraeReply, matchTaskIndex } from '../src/drivers/trae-chat.js'
import { createChatFor } from '../src/drivers/chat-factory.js'
import { GUI_TARGETS, resolveTarget } from '../src/drivers/targets.js'

// 1. 回答清洗：Trae 会在底下挂"由 AI 生成 8%"
assert.equal(cleanTraeReply('Trae 通道已通。\n\n由 AI 生成 8%'), 'Trae 通道已通。')
assert.equal(cleanTraeReply('第一段\n\n第二段\n由 AI 生成 12%'), '第一段\n\n第二段')
assert.equal(cleanTraeReply(''), '')
assert.equal(cleanTraeReply('1'), '1', '短答案也要留住')

// 2. 任务标题匹配：Trae 会自动起题，标题会被改写
const tasks = [
  { label: 'Trae 通道连通验证', selected: true },
  { label: '回复我是B', selected: false },
  { label: '写一个 md 文件', selected: false },
]
assert.equal(matchTaskIndex(tasks, 'Trae 通道连通验证'), 0)
assert.equal(matchTaskIndex(tasks, 'Trae 通道'), 0, '前缀要认')
assert.equal(matchTaskIndex(tasks, '回复我是B'), 1)
assert.equal(matchTaskIndex(tasks, '无关的任务'), -1)
assert.equal(matchTaskIndex(tasks, ''), -1)
assert.equal(matchTaskIndex(null, 'x'), -1)

// 3. 目标表：三份 GUI，端口各不相同
assert.deepEqual(Object.keys(GUI_TARGETS), ['workbuddy', 'workbuddy-ai', 'trae'])
assert.equal(resolveTarget('trae').port, 9224)
assert.equal(resolveTarget('trae').match, 'TRAE')
assert.deepEqual(new Set(['workbuddy', 'workbuddy-ai', 'trae'].map(id => resolveTarget(id).port)), new Set([9222, 9223, 9224]))

// 4. 工厂按 driver 字段挑实现：Trae 有自己的 ensureModel，WorkBuddy 没有
const trae = createChatFor('trae', {})
assert.equal(typeof trae.ask, 'function')
assert.equal(typeof trae.ensureModel, 'function', 'Trae 驱动要能切模型')
const wb = createChatFor('workbuddy', {})
assert.equal(typeof wb.ask, 'function')
assert.equal(wb.ensureModel, undefined)
trae.close(); wb.close()

// 5. 未知 GUI 直接报错，别静默用错驱动
assert.throws(() => createChatFor('copilot', {}), /没有名为 copilot 的 GUI/)

console.log('Trae 驱动：清洗、标题匹配、目标表、驱动工厂——全通过。')
