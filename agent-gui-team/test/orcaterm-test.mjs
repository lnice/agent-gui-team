/**
 * OrcaTerm 接入自检：targets / 启动 env / factory / 清洗 / 匹配 / 兜底清单。
 * 纯离线，不连 GUI。
 */
import assert from 'node:assert/strict'
import { GUI_TARGETS, TARGET_IDS } from '../src/drivers/targets.js'
import { createChatFor } from '../src/drivers/chat-factory.js'
import { cleanOrcaReply, matchTaskIndex, ORCA_SELECTORS } from '../src/drivers/orcaterm-chat.js'
import { FALLBACK_MODELS, expandModels, displayNameOf } from '../src/drivers/model-catalog.js'

const ok = (label, fn) => { fn(); console.log(`  ✓ ${label}`) }

console.log('OrcaTerm 接入自检：')

ok('targets 里有 orca：9235、WebView2 调试环境变量、只认根页', () => {
  assert.ok(TARGET_IDS.includes('orca'))
  const t = GUI_TARGETS.orca
  assert.equal(t.port, 9235)
  assert.equal(t.process, 'OrcaTerm')
  assert.equal(t.driver, 'orcaterm-chat')
  assert.ok(t.exe.endsWith('OrcaTerm.exe'))
  // 命令行参数对它无效，必须靠环境变量开调试口
  assert.equal(t.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS, '--remote-debugging-port=9235')
  // 同一个口下还有 dynamic-island 悬浮窗页，不能把那个页当驱动目标
  const hit = (t.match || []).some(p => (p instanceof RegExp ? p : new RegExp(p)).test('腾讯云 OrcaTerm http://tauri.localhost/'))
  const miss = (t.match || []).some(p => (p instanceof RegExp ? p : new RegExp(p)).test('Dynamic Island http://tauri.localhost/dynamic-island.html?platform=windows'))
  assert.ok(hit, 'match 要命中主页面')
  assert.ok(!miss, 'match 不能命中 dynamic-island 页')
})

ok('factory 能造出驱动，接口齐', () => {
  const chat = createChatFor('orca')
  for (const k of ['read', 'newConversation', 'openConversation', 'ask', 'ensureModel', 'currentModel', 'listModels', 'loginStatus']) {
    assert.equal(typeof chat[k], 'function', `缺少 ${k}`)
  }
})

ok('选择器与真机一致', () => {
  assert.equal(ORCA_SELECTORS.editor, '.chat-ui-sender [data-slate-editor="true"]')
  assert.equal(ORCA_SELECTORS.send, 'button.chat-ui-sender-btn-send')
  assert.equal(ORCA_SELECTORS.user, '.orcaterm-user-prompt__text')
  assert.equal(ORCA_SELECTORS.assistant, '.agent-msg--assistant')
  assert.equal(ORCA_SELECTORS.answer, '.agent-msg__bubble .chat-streaming-markdown')
  assert.equal(ORCA_SELECTORS.status, '.orcaterm-task-execution-status__label')
  assert.equal(ORCA_SELECTORS.taskItem, '.orcaterm-conversation-item')
  assert.equal(ORCA_SELECTORS.newChat, '.orcaterm-left-pane__new-chat')
  assert.equal(ORCA_SELECTORS.modelTrigger, '.orcaterm-model-selector__trigger')
  assert.equal(ORCA_SELECTORS.modelItem, '.orcaterm-model-switcher__item')
})

ok('回答清洗：剥掉状态行、尾部按钮、时间戳', () => {
  assert.equal(cleanOrcaReply('深度思考\nOrca已通\n任务已完成\n复制\n23:32\n内容由 AI 生成，仅供参考'), 'Orca已通')
  assert.equal(cleanOrcaReply('第一行\n\n\n\n第二行'), '第一行\n\n第二行')
  assert.equal(cleanOrcaReply(''), '')
})

ok('会话行匹配', () => {
  const tasks = [{ label: '接入好', selected: true }, { label: 'Orca已通', selected: false }, { label: '查看服务器配置', selected: false }]
  assert.equal(matchTaskIndex(tasks, '接入好'), 0)
  assert.equal(matchTaskIndex(tasks, 'Orca已通'), 1)
  assert.equal(matchTaskIndex(tasks, '查看服务器配置'), 2)
  assert.equal(matchTaskIndex(tasks, '不存在的'), -1)
})

ok('兜底模型清单：9 款，全部限时免费（按免费算）', () => {
  const list = FALLBACK_MODELS.orca
  assert.equal(list.length, 9)
  assert.deepEqual(list.map(m => m.name), [
    'Hy4', 'Hy4-flash', 'Kimi-K3', 'GLM-5.3-Flash', 'GLM-5.3',
    'GLM-5.2', 'DeepSeek-V4.1-Flash', 'DeepSeek-V4-Flash', 'Deepseek-V4-Pro',
  ])
  const expanded = expandModels(['orca'], null)
  assert.equal(expanded.length, 9)
  assert.ok(expanded.every(m => String(m.id).startsWith('orca/')))
  assert.ok(expanded.every(m => m.free), '全部「限时免费」，都该算免费')
  assert.equal(expanded[0].label, 'Hy4 · 免费')
  assert.ok(displayNameOf(expanded.find(m => m.model === 'DeepSeek-V4.1-Flash')).endsWith('· 免费'))
  // 每款都要能切换回界面上的原名
  assert.equal(expanded.find(m => m.id === 'orca/deepseek-v4.1-flash').model, 'DeepSeek-V4.1-Flash')
})

console.log('\nOrcaTerm：6 组断言全通过。')
