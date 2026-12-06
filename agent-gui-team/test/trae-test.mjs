/**
 * Trae CN 驱动：不连 GUI，先验能离线验的部分。
 *
 *   node test/trae-test.mjs
 */
import assert from 'node:assert/strict'
import { cleanTraeReply, matchTaskIndex, parseModelLabel } from '../src/drivers/trae-chat.js'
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

// 3. 目标表：四份 GUI，端口各不相同
assert.deepEqual(Object.keys(GUI_TARGETS), ['workbuddy', 'workbuddy-ai', 'trae', 'qoder'])
assert.equal(resolveTarget('trae').port, 9224)
assert.equal(resolveTarget('trae').match, 'TRAE')
assert.equal(resolveTarget('qoder').port, 9225)
assert.deepEqual(new Set(['workbuddy', 'workbuddy-ai', 'trae', 'qoder'].map(id => resolveTarget(id).port)), new Set([9222, 9223, 9224, 9225]))

// 4. 工厂按 driver 字段挑实现：Trae 有自己的 ensureModel，WorkBuddy 没有
const trae = createChatFor('trae', {})
assert.equal(typeof trae.ask, 'function')
assert.equal(typeof trae.ensureModel, 'function', 'Trae 驱动要能切模型')
const wb = createChatFor('workbuddy', {})
assert.equal(typeof wb.ask, 'function')
assert.equal(typeof wb.ensureModel, 'function', 'WorkBuddy 也要能切模型（Bot 选的是 GUI 内部模型）')
trae.close(); wb.close()

// 5. 未知 GUI 直接报错，别静默用错驱动
assert.throws(() => createChatFor('copilot', {}), /没有名为 copilot 的 GUI/)

// 6. 模型条目拆解：真机里就是"名字 + 备注 + 折扣价"挤在一行
assert.deepEqual(parseModelLabel('DeepSeek-V4.1-Flash 闲时折扣 0.06x'), {
  name: 'DeepSeek-V4.1-Flash', note: '闲时折扣', price: '0.06x', raw: 'DeepSeek-V4.1-Flash 闲时折扣 0.06x',
})
assert.deepEqual(parseModelLabel('Kuka-T 限时免费 0.00x'), {
  name: 'Kuka-T', note: '限时免费', price: '0.00x', raw: 'Kuka-T 限时免费 0.00x',
})
assert.deepEqual(parseModelLabel('GLM-5.4'), { name: 'GLM-5.4', note: '', price: '', raw: 'GLM-5.4' })
assert.deepEqual(parseModelLabel('  Step-5   0.61x '), { name: 'Step-5', note: '', price: '0.61x', raw: 'Step-5 0.61x' })
assert.equal(parseModelLabel('').name, '')
assert.equal(parseModelLabel(null).raw, '')

// 6b. Qoder 的倍率符号是 ×，还要带「上新」这种备注
assert.deepEqual(parseModelLabel('MiniMax-M4 上新 0.16×'), {
  name: 'MiniMax-M4', note: '上新', price: '0.16x', raw: 'MiniMax-M4 上新 0.16×',
})
assert.deepEqual(parseModelLabel('Auto 0.3×'), { name: 'Auto', note: '', price: '0.3x', raw: 'Auto 0.3×' })
assert.deepEqual(parseModelLabel('Kimi-K3.1-Pro 1.0×'), { name: 'Kimi-K3.1-Pro', note: '', price: '1.0x', raw: 'Kimi-K3.1-Pro 1.0×' })

// 7. 读模型的接口在
const trae2 = createChatFor('trae', {})
assert.equal(typeof trae2.currentModel, 'function')
assert.equal(typeof trae2.listModels, 'function')
trae2.close()
const wb2 = createChatFor('workbuddy', {})
assert.equal(typeof wb2.currentModel, 'function', 'WorkBuddy 也要能读当前模型')
assert.equal(typeof wb2.listModels, 'function')
wb2.close()

console.log('Trae 驱动：清洗、标题匹配、目标表、驱动工厂、模型条目——全通过。')
