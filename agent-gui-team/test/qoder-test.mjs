/**
 * Qoder CN 驱动：不连 GUI，先验能离线验的部分。
 *
 *   node test/qoder-test.mjs
 */
import assert from 'node:assert/strict'
import { cleanQoderReply, matchTaskIndex, QODER_SELECTORS } from '../src/drivers/qoder-chat.js'
import { createChatFor } from '../src/drivers/chat-factory.js'
import { resolveTarget } from '../src/drivers/targets.js'
import { parseModelLabel } from '../src/drivers/model-label.js'
import { expandModels, displayNameOf, isFreeModel, FALLBACK_MODELS } from '../src/drivers/model-catalog.js'

// 1. 回答清洗：Qoder 的回答块里会混进"已处理"、时间戳、"由 AI 生成"
assert.equal(cleanQoderReply('已处理\n\n我是 Qoder，一个能帮你处理软件工程任务的 AI 助手。'), '我是 Qoder，一个能帮你处理软件工程任务的 AI 助手。')
assert.equal(cleanQoderReply('第一段\n\n2026-12-06 17:43\n第二段\n由 AI 生成'), '第一段\n\n第二段')
assert.equal(cleanQoderReply('1'), '1', '短答案要留住')
assert.equal(cleanQoderReply(''), '')

// 2. 任务标题匹配
const tasks = [
  { label: '8行自我介绍', selected: true },
  { label: 'ACP通道连通测试', selected: false },
  { label: '比对两个预览链接', selected: false },
]
assert.equal(matchTaskIndex(tasks, '8行自我介绍'), 0)
assert.equal(matchTaskIndex(tasks, '8行自我'), 0, '前缀要认')
assert.equal(matchTaskIndex(tasks, 'ACP通道连通测试'), 1)
assert.equal(matchTaskIndex(tasks, '无关的任务'), -1)
assert.equal(matchTaskIndex(null, 'x'), -1)

// 3. 目标表：9225、match 必须绕开同端口的 Dock 页
const q = resolveTarget('qoder')
assert.equal(q.port, 9225)
assert.ok(Array.isArray(q.match) ? q.match.includes('workbenchScope=primary') : q.match === 'workbenchScope=primary')
assert.equal(q.driver, 'qoder-chat')

// 4. 驱动工厂能造出来，且带模型切换能力
const chat = createChatFor('qoder', {})
for (const fn of ['ask', 'read', 'ensureModel', 'currentModel', 'listModels', 'loginStatus', 'newConversation', 'openConversation']) {
  assert.equal(typeof chat[fn], 'function', `qoder 驱动缺 ${fn}`)
}
chat.close()

// 5. 选择器就是真机摸出来的那几个
assert.equal(QODER_SELECTORS.editable, '.loop-rich-editor[contenteditable="true"]')
assert.equal(QODER_SELECTORS.send, 'button[aria-label="发送消息"]')
assert.equal(QODER_SELECTORS.stop, 'button[aria-label="停止生成"]')
assert.equal(QODER_SELECTORS.modelItem, '[role="menuitem"][data-model-value]')

// 6. 模型清单：倍率 × 归一成 x，兜底里也有 Qoder
const models = expandModels(['qoder'], null)
assert.ok(models.length >= 5)
assert.ok(models.every(m => m.id.startsWith('qoder/')))
const mini = models.find(m => m.model === 'MiniMax-M4')
assert.equal(mini.price, '0.16x')
assert.equal(displayNameOf(mini), 'MiniMax-M4 · 0.16x')
assert.equal(models.find(m => m.model === 'Qwen3.8-Flash').price, '0.1x')
assert.ok(!models.some(m => isFreeModel(m)), 'Qoder 当前没有免费模型')

// 7. 缓存里的 × 也能吃进去（refresh-models 存的是 parseModelLabel 的结果）
assert.deepEqual(parseModelLabel('Qwen3.8-Flash 错峰 4 折 0.1×'), {
  name: 'Qwen3.8-Flash', note: '错峰 4 折', price: '0.1x', raw: 'Qwen3.8-Flash 错峰 4 折 0.1×',
})
assert.ok(FALLBACK_MODELS.qoder.length > 0)

console.log('Qoder 驱动：清洗、标题匹配、目标表、驱动工厂、选择器、模型倍率——全通过。')
