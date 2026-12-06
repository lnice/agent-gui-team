// 本轮新增四份 GUI：目标表 / 工厂 / 清洗 / 匹配 / 模型兜底（全部离线）
import assert from 'node:assert/strict'
import { GUI_TARGETS, resolveTarget } from '../src/drivers/targets.js'
import { createChatFor } from '../src/drivers/chat-factory.js'
import { TRAE_SOLO_SELECTORS, TRAE_SELECTORS, cleanTraeReply } from '../src/drivers/trae-chat.js'
import { cleanZcodeReply, matchTaskIndex as matchZ, ZCODE_SELECTORS } from '../src/drivers/zcode-chat.js'
import { cleanMiaoshouReply, matchTaskIndex as matchM } from '../src/drivers/miaoshou-chat.js'
import { cleanStepcodeReply, matchTaskIndex as matchS, STEPCODE_SELECTORS } from '../src/drivers/stepcode-chat.js'
import { FALLBACK_MODELS, expandModels, slugify } from '../src/drivers/model-catalog.js'

let pass = 0
const ok = (label, fn) => { fn(); pass += 1; console.log(`  ✓ ${label}`) }

console.log('四份新 GUI')

ok('目标表：端口/驱动/进程名', () => {
  assert.equal(GUI_TARGETS['trae-intl'].port, 9226)
  assert.equal(GUI_TARGETS['trae-intl'].driver, 'trae-chat')
  assert.deepEqual(GUI_TARGETS['trae-intl'].match, ['solo/solo', 'workbench.html'])
  assert.equal(GUI_TARGETS.zcode.port, 9227)
  assert.equal(GUI_TARGETS.zcode.driver, 'zcode-chat')
  assert.equal(GUI_TARGETS.miaoshou.port, 9228)
  assert.equal(GUI_TARGETS.miaoshou.process, '妙手')
  assert.equal(GUI_TARGETS.stepcode.port, 9229)
  assert.equal(GUI_TARGETS.stepcode.driver, 'stepcode-chat')
  assert.equal(resolveTarget('zcode').exe, 'C:\\Program Files\\ZCode\\ZCode.exe')
})

ok('工厂：四份都能造出驱动，接口齐全', () => {
  for (const id of ['trae-intl', 'zcode', 'miaoshou', 'stepcode']) {
    const c = createChatFor(id, { port: 1 })
    for (const m of ['read', 'newConversation', 'openConversation', 'ask', 'close', 'ensureModel', 'currentModel', 'listModels', 'loginStatus']) {
      assert.equal(typeof c[m], 'function', `${id} 缺 ${m}`)
    }
  }
})

ok('TRAE 国际版：Solo 页换选择器，回答读 .turn__agent-message', () => {
  assert.equal(TRAE_SOLO_SELECTORS.answer, '.turn__agent-message')
  assert.equal(TRAE_SOLO_SELECTORS.editable, TRAE_SELECTORS.editable)
  assert.equal(TRAE_SOLO_SELECTORS.taskItem, '.taskItem')
})

ok('TRAE 清洗：Solo 页抬头/打断栏是行内的', () => {
  assert.equal(cleanTraeReply('TRAE该设备绑定的账户数量已达上限。异常打断由 AI 生成'), '该设备绑定的账户数量已达上限。')
  assert.equal(cleanTraeReply('好的\n1'), '好的\n1')
})

ok('StepCode 选择器与清洗', () => {
  assert.equal(STEPCODE_SELECTORS.editable, '.prompt-editor')
  assert.equal(STEPCODE_SELECTORS.send, 'button.send-button')
  assert.equal(STEPCODE_SELECTORS.account, 'button.au-trigger')
  assert.equal(cleanStepcodeReply('驱动已接'), '驱动已接')
})

ok('ZCode 选择器与清洗', () => {
  assert.equal(ZCODE_SELECTORS.send, 'button[aria-label="发送"]')
  assert.equal(ZCODE_SELECTORS.newTask, 'button[aria-label="新建任务"]')
  assert.equal(cleanZcodeReply('复制\n晚上好呀'), '晚上好呀')
})

ok('妙手清洗保留中文与空行', () => {
  assert.equal(cleanMiaoshouReply('妙手通道已通'), '妙手通道已通')
})

ok('会话行匹配：三份驱动对外口径一致', () => {
  const tasks = [{ label: '评审现有UI设计并提出优化方案' }, { label: 'StepCode 通道已通' }, { label: '驱动的第1个任务' }]
  for (const fn of [matchZ, matchM, matchS]) {
    assert.equal(fn(tasks, 'StepCode 通道已通'), 1)
    assert.equal(fn(tasks, '评审现有UI设计并提出优化方案'), 0)
    assert.equal(fn(tasks, ''), -1)
    assert.equal(fn(tasks, '完全不相干的标题'), -1)
  }
})

ok('模型兜底清单：四份都有条目（ZCode 允许为空）', () => {
  assert.ok(FALLBACK_MODELS['trae-intl'].some(m => m.name === 'Seed-2.1-Turbo'))
  assert.deepEqual(FALLBACK_MODELS.zcode, [])
  assert.ok(FALLBACK_MODELS.miaoshou.some(m => m.name === 'LongCat-2.5'))
  assert.ok(FALLBACK_MODELS.stepcode.some(m => m.name === 'step-5'))
})

ok('模型展开：id 带 GUI 前缀，step-5 不丢字符', () => {
  for (const id of ['trae-intl', 'miaoshou', 'stepcode']) {
    const list = expandModels([id], null)
    assert.ok(list.length > 0, `${id} 没有展开出模型`)
    assert.ok(list.every(m => m.id.startsWith(`${id}/`)))
  }
  assert.equal(slugify('step-5'), 'step-5')
  assert.equal(expandModels(['stepcode'], null)[0].id, 'stepcode/step-5')
  assert.deepEqual(expandModels(['zcode'], null), [])
})

console.log(`\n四份新 GUI：${pass} 组断言全通过。`)
