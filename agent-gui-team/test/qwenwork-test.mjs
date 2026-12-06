// 千问办公（QwenWorkCN）：目标表 / 工厂 / 清洗 / 匹配 / 模型兜底（全部离线）
import assert from 'node:assert/strict'
import { GUI_TARGETS } from '../src/drivers/targets.js'
import { createChatFor } from '../src/drivers/chat-factory.js'
import { QWENWORK_SELECTORS, cleanQwenworkReply, matchTaskIndex } from '../src/drivers/qwenwork-chat.js'
import { FALLBACK_MODELS, expandModels } from '../src/drivers/model-catalog.js'

let pass = 0
const ok = (label, fn) => { fn(); pass += 1; console.log(`  ✓ ${label}`) }

console.log('千问办公')

ok('目标表：9230、驱动、进程名、exe', () => {
  assert.equal(GUI_TARGETS.qwenwork.port, 9230)
  assert.equal(GUI_TARGETS.qwenwork.driver, 'qwenwork-chat')
  assert.equal(GUI_TARGETS.qwenwork.process, 'QwenWorkCN')
  assert.deepEqual(GUI_TARGETS.qwenwork.match, ['renderer/index.html'])
  assert.ok(GUI_TARGETS.qwenwork.exe.endsWith('QwenWorkCN.exe'))
})

ok('工厂：能造出驱动且接口齐全', () => {
  const c = createChatFor('qwenwork', { port: 1 })
  for (const m of ['read', 'newConversation', 'openConversation', 'ask', 'close', 'ensureModel', 'currentModel', 'listModels', 'loginStatus']) {
    assert.equal(typeof c[m], 'function', `缺 ${m}`)
  }
})

ok('选择器：发送 + 运行中 + 回答容器', () => {
  assert.equal(QWENWORK_SELECTORS.send, 'button[aria-label="发送消息"]')
  assert.equal(QWENWORK_SELECTORS.stop, 'button[aria-label="停止生成"]')
  assert.equal(QWENWORK_SELECTORS.reply, '[class*="session-turn-reply"]')
})

ok('清洗：去掉「内容由 AI 生成」尾巴', () => {
  assert.equal(cleanQwenworkReply('千问办公已接'), '千问办公已接')
  assert.equal(cleanQwenworkReply('答案\n内容由 AI 生成，请注意核实'), '答案')
})

ok('任务行匹配', () => {
  const tasks = [{ label: '千问渠道已通' }, { label: '生成新功能测试清单 Excel' }]
  assert.equal(matchTaskIndex(tasks, '千问渠道已通'), 0)
  assert.equal(matchTaskIndex(tasks, ''), -1)
  assert.equal(matchTaskIndex(tasks, '完全不相干'), -1)
})

ok('模型兜底与展开', () => {
  assert.ok(FALLBACK_MODELS.qwenwork.some(m => m.name === 'MiniMax-M4'))
  const list = expandModels(['qwenwork'], null)
  assert.ok(list.length >= 5)
  assert.ok(list.every(m => m.id.startsWith('qwenwork/')))
  assert.equal(list[0].id, 'qwenwork/标准')
})

console.log(`\n千问办公：${pass} 组断言全通过。`)
