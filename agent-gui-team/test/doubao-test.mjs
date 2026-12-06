/**
 * 豆包工作 接入自检：targets / 只杀自己那一份 / 驱动接口 / 清洗 / 匹配 / 兜底清单。
 * 纯离线，不连 GUI。
 */
import assert from 'node:assert/strict'
import { GUI_TARGETS, TARGET_IDS } from '../src/drivers/targets.js'
import { createChatFor } from '../src/drivers/chat-factory.js'
import { cleanDoubaoReply, matchTaskIndex, parseModelRow, DOUBAO_SELECTORS } from '../src/drivers/doubao-chat.js'
import { FALLBACK_MODELS, expandModels, displayNameOf, isFreeModel } from '../src/drivers/model-catalog.js'

const ok = (label, fn) => { fn(); console.log(`  ✓ ${label}`) }

console.log('豆包工作 接入自检：')

ok('targets：9236、独立配置目录、只认聊天页', () => {
  assert.ok(TARGET_IDS.includes('doubao'))
  const t = GUI_TARGETS.doubao
  assert.equal(t.port, 9236)
  assert.equal(t.process, 'Doubao')
  assert.equal(t.driver, 'doubao-chat')
  assert.ok(t.exe.endsWith('Doubao.exe'))
  assert.ok(t.args.some(a => a.startsWith('--user-data-dir=')), '必须带独立配置目录')
  assert.ok(t.args.includes('--disable-features=CalculateNativeWinOcclusion'), '防遮挡，否则页面被判 hidden')
  const hit = t.match.some(p => (p instanceof RegExp ? p : new RegExp(p)).test('豆包 http://x/doubao-chat/chat'))
  const miss = t.match.some(p => (p instanceof RegExp ? p : new RegExp(p)).test('豆包 http://x/doubao-background/'))
  assert.ok(hit && !miss)
})

ok('killBy：只认带独立配置的进程，不能按进程名全杀', () => {
  const t = GUI_TARGETS.doubao
  assert.equal(t.killBy, 'doubao-profile')
  // 主窗口命令行里没有这个片段，所以不会被 kill
  assert.ok(!'C:\\...\\Doubao.exe --type=renderer'.includes(t.killBy))
})

ok('factory 能造出驱动，接口齐', () => {
  const chat = createChatFor('doubao')
  for (const k of ['read', 'newConversation', 'openConversation', 'ask', 'ensureModel', 'currentModel', 'listModels', 'loginStatus']) {
    assert.equal(typeof chat[k], 'function', `缺少 ${k}`)
  }
})

ok('选择器走 data-testid，不用带 hash 的类名', () => {
  assert.equal(DOUBAO_SELECTORS.send, 'button[aria-label="发送"]')
  assert.equal(DOUBAO_SELECTORS.item, '[data-testid="union_message"]')
  assert.equal(DOUBAO_SELECTORS.reply, '[data-testid="message_text_content"]')
  assert.equal(DOUBAO_SELECTORS.userText, '[data-testid="message_content"]')
  assert.equal(DOUBAO_SELECTORS.modelTrigger, '[data-testid="chat_input_action_model"]')
  assert.ok(/sidebar_nav_item/.test(DOUBAO_SELECTORS.newChat), '侧栏类名带斜杠，只能 [class*=]')
  assert.ok(/conversation-item/.test(DOUBAO_SELECTORS.convItem))
})

ok('模型行解析：名字里带空格，倍率单独拆', () => {
  assert.deepEqual(parseModelRow('豆包 2.1 Pro 0.65x'), { name: '豆包 2.1 Pro', note: '', price: '0.65x' })
  assert.deepEqual(parseModelRow('豆包 2.1 Lite 限时优惠 0.01x'), { name: '豆包 2.1 Lite', note: '限时优惠', price: '0.01x' })
  assert.deepEqual(parseModelRow('Kimi K3.1 Pro 高速 1.44x'), { name: 'Kimi K3.1 Pro 高速', note: '', price: '1.44x' })
  assert.deepEqual(parseModelRow('自动 小额免费'), { name: '自动', note: '小额免费', price: '' })
})

ok('回答清洗：剥掉「免费 / 时间戳 / 共用时 N 秒」', () => {
  assert.equal(cleanDoubaoReply('豆包已通\n免费\n今天 00:22\n复制\n共用时 2 秒'), '豆包已通')
  assert.equal(cleanDoubaoReply('第一行\n\n\n\n第二行'), '第一行\n\n第二行')
  assert.equal(cleanDoubaoReply(''), '')
})

ok('会话行匹配', () => {
  const tasks = [{ label: '豆包工通', selected: true }, { label: '主对话', selected: false }, { label: '解释代码功能', selected: false }]
  assert.equal(matchTaskIndex(tasks, '豆包工通'), 0)
  assert.equal(matchTaskIndex(tasks, '主对话'), 1)
  assert.equal(matchTaskIndex(tasks, '不存在'), -1)
})

ok('兜底清单：18 档（含自动），倍率照抄', () => {
  const list = FALLBACK_MODELS.doubao
  assert.equal(list.length, 18)
  assert.equal(list[0].name, '自动')
  assert.ok(isFreeModel(list[0]), '「自动」挂小额免费')
  assert.equal(list.find(m => m.name === '豆包 2.1 Pro').price, '0.65x')
  const expanded = expandModels(['doubao'], null)
  assert.equal(expanded.length, 18)
  assert.ok(expanded.every(m => String(m.id).startsWith('doubao/')))
  assert.equal(displayNameOf(expanded.find(m => m.model === '豆包 2.1 Pro')), '豆包 2.1 Pro · 0.65x')
  assert.equal(displayNameOf(expanded.find(m => m.model === '自动')), '自动 · 免费')
})

console.log('\n豆包工作：8 组断言全通过。')
