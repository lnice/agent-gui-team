/**
 * MiniMax Code 接入自检：targets / factory / 清洗 / 匹配 / 兜底清单。
 * 纯离线，不连 GUI。
 */
import assert from 'node:assert/strict'
import { GUI_TARGETS, TARGET_IDS } from '../src/drivers/targets.js'
import { createChatFor } from '../src/drivers/chat-factory.js'
import { cleanMinimaxReply, matchTaskIndex, MINIMAX_SELECTORS } from '../src/drivers/minimax-chat.js'
import { FALLBACK_MODELS, expandModels } from '../src/drivers/model-catalog.js'

const ok = (label, fn) => { fn(); console.log(`  ✓ ${label}`) }

console.log('MiniMax Code 接入自检：')

ok('targets 里有 minimax：9234、本地 archon 页、进程名带空格', () => {
  assert.ok(TARGET_IDS.includes('minimax'))
  const t = GUI_TARGETS.minimax
  assert.equal(t.port, 9234)
  assert.equal(t.process, 'MiniMax Code')
  assert.equal(t.driver, 'minimax-chat')
  assert.ok(t.match.includes('app://./archon'))
  assert.ok(t.exe.endsWith('MiniMax Code.exe'))
})

ok('factory 能造出驱动，接口齐', () => {
  const chat = createChatFor('minimax')
  for (const k of ['read', 'newConversation', 'openConversation', 'ask', 'ensureModel', 'currentModel', 'listModels', 'loginStatus']) {
    assert.equal(typeof chat[k], 'function', `缺少 ${k}`)
  }
})

ok('选择器与真机一致（data-testid）', () => {
  assert.equal(MINIMAX_SELECTORS.editor, '[data-testid="message-textarea"]')
  assert.equal(MINIMAX_SELECTORS.send, '[data-testid="send-button"]')
  assert.equal(MINIMAX_SELECTORS.newTask, 'button[aria-label="新建任务"]')
  assert.equal(MINIMAX_SELECTORS.item, '[data-testid="message-item"]')
  assert.equal(MINIMAX_SELECTORS.replyBody, '.matrix-markdown.message-content')
  assert.equal(MINIMAX_SELECTORS.user, '[data-testid="user-message-text"]')
  assert.equal(MINIMAX_SELECTORS.modelList, '[data-testid="model-menu-card-models"]')
  assert.equal(MINIMAX_SELECTORS.account, '[data-testid="sidebar-user-menu-trigger"]')
})

ok('回答清洗：剥掉执行耗时、token/s、时间戳、「思考过程」', () => {
  assert.equal(cleanMinimaxReply('共执行 3 秒\n输出速度:\n134 token/s\nMiniMax已通\n22:51'), 'MiniMax已通')
  assert.equal(cleanMinimaxReply('思考过程\n先想一想\n\n答案在这里\n\n完善中…'), '先想一想\n答案在这里')
})

ok('会话行匹配', () => {
  const tasks = [{ label: '回复 MiniMax 已通四个字', selected: true }, { label: '冒泡排序说明', selected: false }]
  assert.equal(matchTaskIndex(tasks, '回复 MiniMax 已通四个字'), 0)
  assert.equal(matchTaskIndex(tasks, '冒泡排序说明'), 1)
  assert.equal(matchTaskIndex(tasks, '不存在的'), -1)
})

ok('兜底模型清单：三款，没倍率', () => {
  const list = FALLBACK_MODELS.minimax
  assert.equal(list.length, 3)
  assert.deepEqual(list.map(m => m.name), ['M4', 'M3.1-Flash', 'M3'])
  assert.ok(list.every(m => !m.price))
  const expanded = expandModels(['minimax'], null)
  assert.equal(expanded.length, 3)
  assert.ok(expanded.every(m => String(m.id).startsWith('minimax/')))
  assert.deepEqual(expanded.map(m => m.id), ['minimax/m4', 'minimax/m3.1-flash', 'minimax/m3'])
})

console.log('\nMiniMax Code：6 组断言全通过。')
