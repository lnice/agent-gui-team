/**
 * 千问 GO（QianwenApp 5.4.0.318）接入自检：targets / factory / 清洗 / 匹配 / 兜底清单。
 * 纯离线，不连 GUI。
 */
import assert from 'node:assert/strict'
import { GUI_TARGETS, TARGET_IDS } from '../src/drivers/targets.js'
import { createChatFor } from '../src/drivers/chat-factory.js'
import { cleanQianwengoReply, matchTaskIndex, QIANWENGO_SELECTORS } from '../src/drivers/qianwengo-chat.js'
import { parseModelLabel } from '../src/drivers/model-label.js'
import { FALLBACK_MODELS, expandModels } from '../src/drivers/model-catalog.js'

const ok = (label, fn) => { fn(); console.log(`  ✓ ${label}`) }

console.log('千问 GO 接入自检：')

ok('targets 里有 qianwengo，端口 9233，进程名 qianwen，只认 /chat 那条 page', () => {
  assert.ok(TARGET_IDS.includes('qianwengo'))
  const t = GUI_TARGETS.qianwengo
  assert.equal(t.port, 9233)
  assert.equal(t.process, 'qianwen')
  assert.equal(t.driver, 'qianwengo-chat')
  assert.ok(t.match.some(m => m.includes('qianwen.com/chat')))
  assert.ok(!t.match.some(m => m.includes('launcher')), '别把 launcher 页连进来')
})

ok('factory 能造出驱动，接口齐', () => {
  const chat = createChatFor('qianwengo')
  for (const k of ['read', 'newConversation', 'openConversation', 'ask', 'ensureModel', 'currentModel', 'listModels', 'loginStatus']) {
    assert.equal(typeof chat[k], 'function', `缺少 ${k}`)
  }
})

ok('选择器与真机一致（用 data-* 属性，不靠哈希类名）', () => {
  assert.equal(QIANWENGO_SELECTORS.editor, '[data-slate-editor="true"]')
  assert.equal(QIANWENGO_SELECTORS.send, 'button[data-workbench-primary-action="true"]')
  assert.equal(QIANWENGO_SELECTORS.newTask, 'button[aria-label="新建任务"]')
  assert.equal(QIANWENGO_SELECTORS.reply, '[data-role="assistant"][data-message-id]')
  assert.equal(QIANWENGO_SELECTORS.user, '[class*="userBubble"]')
  assert.equal(QIANWENGO_SELECTORS.taskItem, '[data-task-id]')
})

ok('回答清洗：去掉「已完成工作 用时3秒」和 AI 提示', () => {
  assert.equal(cleanQianwengoReply('已完成工作 用时3秒\n千问GO已通'), '千问GO已通')
  assert.equal(cleanQianwengoReply('\n\n千问GO已通\n\n内容由 AI 生成，可能不准确，请注意核实\n'), '千问GO已通')
})

ok('会话行匹配', () => {
  const tasks = [{ label: '千问通道已通', selected: true }, { label: '淘宝闪购买水果', selected: false }]
  assert.equal(matchTaskIndex(tasks, '千问通道已通'), 0)
  assert.equal(matchTaskIndex(tasks, '千问通道'), 0)
  assert.equal(matchTaskIndex(tasks, '淘宝闪购买水果'), 1)
  assert.equal(matchTaskIndex(tasks, '不存在的'), -1)
})

ok('模型文案解析：档位带倍率，具体模型不带', () => {
  const a = parseModelLabel('高级 0.5x')
  assert.equal(a.name, '高级')
  assert.equal(a.price, '0.5x')
  const b = parseModelLabel('Qwen4-Max 新')
  assert.equal(b.name, 'Qwen4-Max')
  assert.equal(b.price, '')
})

ok('兜底模型清单：7 条，三个档位带倍率', () => {
  const list = FALLBACK_MODELS.qianwengo
  assert.equal(list.length, 7)
  assert.deepEqual(list.filter(m => m.price).map(m => m.name), ['高级', '标准', '极速'])
  const expanded = expandModels(['qianwengo'], null)
  assert.equal(expanded.length, 7)
  assert.ok(expanded.every(m => String(m.id).startsWith('qianwengo/')))
  assert.ok(expanded.some(m => m.price === '0.5x'))
})

console.log('\n千问 GO：7 组断言全通过。')
