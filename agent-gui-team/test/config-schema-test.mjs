/**
 * 配置 schema：真实 patch 配置能不能过校验、volatile 字段是不是引用、默认值对不对。
 *
 *   node test/config-schema-test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'
import { Config } from '../plugin.js'
import { live } from '../src/host.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const patch = YAML.parse(fs.readFileSync(path.join(here, '..', 'cordis.patch.yml'), 'utf8'))
const row = patch[0].insert[0]

// 1. 真实配置能过 schema
const cfg = Config(row.config)
assert.equal(cfg.identity.get(), '文档执行员')
assert.ok(cfg.prompt.get().includes('不是陪聊'))
assert.equal(cfg.reviewIdentity.get(), '文档验收员')
assert.ok(cfg.reviewPrompt.get().includes('不动手改文件'))
// 通道仍按原样读出来（两份 GUI 各一条）
assert.equal(cfg.team.channels.length, 2)
assert.deepEqual(cfg.team.channels.map(c => c.gui), ['workbuddy', 'workbuddy-ai'])
assert.deepEqual([...cfg.team.channels[0].formats].slice(0, 2), ['md', 'txt'])

// 2. 空配置也能起来（四个字段落到空串，take 默认值）
const empty = Config({})
assert.equal(empty.identity.get(), '')
assert.equal(empty.prompt.get(), '')
assert.equal(live(empty.identity, '兜底'), '兜底')
// 默认上限 30 分钟：GUI 任务动辄二三十分钟，10 分钟会把长任务排除在通道之外
assert.equal(live(empty.maxTaskMinutes, 30), 30)

// 3. 只写一部分时，缺的字段有默认值而不是 undefined
const partial = Config({ queueMinutes: 5 })
assert.equal(partial.queueMinutes, 5)
assert.equal(partial.maxTaskMinutes, 30)
assert.equal(partial.team.channels.length, 0)

// 4. live()：引用取值、空串回落、普通值直通
assert.equal(live({ get: () => '甲' }, '乙'), '甲')
assert.equal(live({ get: () => '' }, '乙'), '乙')
assert.equal(live('丙', '乙'), '丙')
assert.equal(live(undefined, '乙'), '乙')

// 5. 类型错了要拒绝（数字字段塞字符串）
assert.throws(() => Config({ maxTaskMinutes: '十分钟' }), /maxTaskMinutes|Expected|number/i)

// 6. 通道里原来那套人设字段仍被接受（老配置不用改就能跑）
const legacy = Config({
  team: { channels: [{ channelId: 'ch-01', gui: 'workbuddy', identity: '老配置执行员', prompt: '老提示词' }] },
})
assert.equal(legacy.team.channels[0].identity, '老配置执行员')
assert.equal(live(legacy.identity, '') || legacy.team.channels[0].identity, '老配置执行员')

// 7. 客户端入口结构自检：能被 ModuleLoader 收下、注册设置分区 + 聊天输入框上方的 Bot 条
const clientSrc = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8')
let registered = null
let slotCalls = []
globalThis.window = { __ModuleLoader__: { load: spec => { registered = spec } } }
await import('../client.js')
assert.equal(registered.id, 'agent-gui-team')
const mod = registered.factory(name => {
  if (name === 'react') return { createElement: () => null, useState: () => [], useEffect: () => {}, useMemo: () => ({}), useCallback: f => f }
  throw new Error(`客户端不该 require ${name}`)
})
assert.deepEqual(mod.inject.sort(), ['configForms', 'slots'])
const fakeForm = { getSnapshot: () => ({ status: 'ready', value: {}, writable: true }), subscribe: () => () => {}, set: async () => true, mutate: async () => true }
mod.apply({
  configForms: { get: () => fakeForm },
  slots: {
    inject: (name, register) => register(),
    register: (opts) => { slotCalls.push(opts) },
  },
})
const byName = Object.fromEntries(slotCalls.map(o => [o.name, o]))
// 设置里不再有分区：管理全在聊天输入框上方的 Bot 条
assert.equal(byName['settings.section'], undefined, '设置分区应当已移除')
assert.ok(byName['conversation.composer.dock'], '缺聊天输入框上方的 Bot 条')
assert.equal(byName['conversation.composer.dock'].id, 'agent-gui-team-bots')
assert.equal(slotCalls.length, 1, '只应注册一个槽位')
assert.ok(clientSrc.includes('__ModuleLoader__.load'))

console.log('配置 schema 与设置页入口：真实配置通过、默认值补齐、类型错误被拒、老配置兼容、客户端注册正确。')
