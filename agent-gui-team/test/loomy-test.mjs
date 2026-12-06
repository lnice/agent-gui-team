/**
 * Loomy（讯飞）接入的自检：targets / factory / 模型解析 / 清洗 / 会话行匹配 / 兜底清单。
 * 不连 GUI，纯离线断言；真机连通性用 bin/gui-status.mjs 或 ACP 冒烟另外验。
 */
import assert from 'node:assert/strict'
import { GUI_TARGETS, TARGET_IDS } from '../src/drivers/targets.js'
import { createChatFor } from '../src/drivers/chat-factory.js'
import { parseLoomyModel, cleanLoomyReply, matchTaskIndex, LOOMY_SELECTORS } from '../src/drivers/loomy-chat.js'
import { FALLBACK_MODELS, expandModels } from '../src/drivers/model-catalog.js'

const ok = (label, fn) => { fn(); console.log(`  ✓ ${label}`) }

console.log('Loomy 接入自检：')

ok('targets 里有 loomy，端口 9231，进程名 Loomy', () => {
  assert.ok(TARGET_IDS.includes('loomy'))
  const t = GUI_TARGETS.loomy
  assert.equal(t.port, 9231)
  assert.equal(t.process, 'Loomy')
  assert.equal(t.driver, 'loomy-chat')
  assert.ok(t.match.some(m => m.includes('dist/index.html')))
})

ok('factory 能造出 loomy 的驱动，且接口齐', () => {
  const chat = createChatFor('loomy')
  for (const k of ['read', 'newConversation', 'openConversation', 'ask', 'ensureModel', 'currentModel', 'listModels', 'loginStatus']) {
    assert.equal(typeof chat[k], 'function', `缺少 ${k}`)
  }
})

ok('选择器与真机一致', () => {
  assert.equal(LOOMY_SELECTORS.send, 'button[aria-label="发送"]')
  assert.equal(LOOMY_SELECTORS.stop, 'button[aria-label="停止生成"]')
  assert.equal(LOOMY_SELECTORS.model, 'button[aria-label="选择当前模型"]')
  assert.equal(LOOMY_SELECTORS.taskItem, 'button.sidebar-item.sidebar-task-item')
})

ok('模型行解析：名字带空格、倍率在尾巴、推荐标签当备注', () => {
  assert.deepEqual(parseLoomyModel('Spark X2.6 1.00x'), { name: 'Spark X2.6', note: '', price: '1.00x', raw: 'Spark X2.6 1.00x' })
  const rec = parseLoomyModel('DeepSeek V4.1 Flash 1017 推荐模型 2.00x')
  assert.equal(rec.name, 'DeepSeek V4.1 Flash 1017')
  assert.equal(rec.note, '推荐模型')
  assert.equal(rec.price, '2.00x')
  assert.equal(parseLoomyModel('Hy4 Flash 0.50x').price, '0.50x')
  assert.equal(parseLoomyModel('GLM 5.3 Flash 0.80×').price, '0.80x', '倍率符号 × 也要归一')
})

ok('回答清洗：去掉「已处理，用时」「12/06 20:55」「约消耗 N 积分」', () => {
  const raw = '已处理，用时 1 分 28 秒\n讯飞通道已通\n\n12/06 20:55\n约消耗 4 积分\n复制'
  assert.equal(cleanLoomyReply(raw), '讯飞通道已通')
  assert.equal(cleanLoomyReply('开始处理 53 秒\n讯飞通道已通。'), '讯飞通道已通。')
})

ok('会话行匹配：完全一致 / 前缀 / 陌生标题', () => {
  const tasks = [{ label: '讯飞通道已通确认', selected: true }, { label: '写篇小红书笔记', selected: false }]
  assert.equal(matchTaskIndex(tasks, '讯飞通道已通确认'), 0)
  assert.equal(matchTaskIndex(tasks, '讯飞通道已通'), 0)
  assert.equal(matchTaskIndex(tasks, '写篇小红书笔记'), 1)
  assert.equal(matchTaskIndex(tasks, '别的东西'), -1)
})

ok('兜底模型清单：有倍率，名字保留空格', () => {
  const list = FALLBACK_MODELS.loomy
  assert.ok(list.length >= 5)
  assert.ok(list.every(m => /^\d+(\.\d+)?x$/.test(m.price)), '每条都要带倍率')
  assert.ok(list.some(m => m.name === 'DeepSeek V4.1 Flash 1017' && m.note === '推荐模型'))
  const expanded = expandModels(['loomy'], null)
  assert.ok(expanded.length >= 5)
  assert.ok(expanded.every(m => String(m.id).startsWith('loomy/')))
})

console.log('\nLoomy：7 组断言全通过。')

