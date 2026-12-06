/**
 * 小浣熊（商汤）接入自检：targets / factory / 清洗 / 匹配 / 兜底清单。
 * 纯离线，不连 GUI。
 */
import assert from 'node:assert/strict'
import { GUI_TARGETS, TARGET_IDS } from '../src/drivers/targets.js'
import { createChatFor } from '../src/drivers/chat-factory.js'
import { cleanRaccoonReply, matchTaskIndex, RACCOON_SELECTORS } from '../src/drivers/raccoon-chat.js'
import { FALLBACK_MODELS, expandModels } from '../src/drivers/model-catalog.js'

const ok = (label, fn) => { fn(); console.log(`  ✓ ${label}`) }

console.log('小浣熊接入自检：')

ok('targets 里有 raccoon，端口 9232，进程名 商汤小浣熊', () => {
  assert.ok(TARGET_IDS.includes('raccoon'))
  const t = GUI_TARGETS.raccoon
  assert.equal(t.port, 9232)
  assert.equal(t.process, '商汤小浣熊')
  assert.equal(t.driver, 'raccoon-chat')
  assert.ok(t.match.some(m => m.includes('raccoon-desktop://')))
})

ok('factory 能造出驱动，接口齐', () => {
  const chat = createChatFor('raccoon')
  for (const k of ['read', 'newConversation', 'openConversation', 'ask', 'ensureModel', 'currentModel', 'listModels', 'loginStatus']) {
    assert.equal(typeof chat[k], 'function', `缺少 ${k}`)
  }
})

ok('选择器与真机一致', () => {
  assert.equal(RACCOON_SELECTORS.editor, '.ProseMirror')
  assert.equal(RACCOON_SELECTORS.send, 'button[aria-label="发送"]')
  assert.equal(RACCOON_SELECTORS.stop, 'button[aria-label="停止回答"]')
  assert.equal(RACCOON_SELECTORS.newTask, 'button[aria-label="新建任务"]')
  assert.equal(RACCOON_SELECTORS.taskItem, 'button.desktop-sidebar-task-link')
})

ok('回答清洗：去掉「用时 4 秒」和工具条', () => {
  const raw = '\n用时 4 秒\n浣熊通道已通\n创建文档\n语音摘要\n创建定时任务\n重新生成\n以上内容由人工智能生成合成'
  assert.equal(cleanRaccoonReply(raw), '浣熊通道已通')
  assert.equal(cleanRaccoonReply('用时 2 秒\n浣熊通道已通'), '浣熊通道已通')
})

ok('会话行匹配', () => {
  const tasks = [{ label: '浣熊通道已通', selected: true }, { label: '供应链月度KPI汇报', selected: false }]
  assert.equal(matchTaskIndex(tasks, '浣熊通道已通'), 0)
  assert.equal(matchTaskIndex(tasks, '浣熊通道'), 0)
  assert.equal(matchTaskIndex(tasks, '供应链月度KPI汇报'), 1)
  assert.equal(matchTaskIndex(tasks, '不存在的'), -1)
})

ok('兜底模型清单：8 条，Raccoon-Work 带推荐标注，都没有倍率', () => {
  const list = FALLBACK_MODELS.raccoon
  assert.equal(list.length, 8)
  assert.ok(list.every(m => m.price === ''), '小浣熊没有倍率，price 应为空')
  assert.ok(list.some(m => m.name === 'Raccoon-Work' && /推荐/.test(m.note)))
  const expanded = expandModels(['raccoon'], null)
  assert.equal(expanded.length, 8)
  assert.ok(expanded.every(m => String(m.id).startsWith('raccoon/')))
})

console.log('\n小浣熊：6 组断言全通过。')
