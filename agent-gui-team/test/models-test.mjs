/**
 * 「GUI 内部模型」这一层：目录展开、选中模型 → 先切 GUI 再投递。
 *
 *   node test/models-test.mjs
 */
import assert from 'node:assert/strict'
import { slugify, expandModels, FALLBACK_MODELS, priceLabelOf, isFreeModel, displayNameOf } from '../src/drivers/model-catalog.js'
import { createGuiAdapter, ROUTE } from '../src/llm/adapter.js'

// 1. id 片段
assert.equal(slugify('DeepSeek-V4.1-Flash'), 'deepseek-v4.1-flash')
assert.equal(slugify('Hy4 flash'), 'hy4-flash')
assert.equal(slugify('Qwen3.8 Max'), 'qwen3.8-max')
assert.equal(slugify('  你好  '), '你好')
assert.equal(slugify('快速'), '快速')
assert.equal(slugify('MiMo-V2.6-Pro'), 'mimo-v2.6-pro')

// 2. 目录展开：缓存优先，没缓存用兜底
const cache = {
  targets: {
    trae: { models: [{ name: 'DeepSeek-V4.1-Flash', note: '闲时折扣', price: '0.06x' }, { name: 'Kuka-T', note: '限时免费', price: '0.00x' }] },
  },
}
const list = expandModels(['trae', 'workbuddy'], cache)
const traeIds = list.filter(m => m.target === 'trae').map(m => m.id)
assert.deepEqual(traeIds, ['trae/deepseek-v4.1-flash', 'trae/kuka-t'])
const wbIds = list.filter(m => m.target === 'workbuddy').map(m => m.id)
assert.equal(wbIds.length, FALLBACK_MODELS.workbuddy.length, '没缓存就退回兜底清单')
assert.deepEqual(list.find(m => m.id === 'trae/kuka-t'), {
  id: 'trae/kuka-t', target: 'trae', model: 'Kuka-T', name: 'Kuka-T', label: 'Kuka-T · 免费',
  price: '0.00x', free: true, note: '限时免费', description: '限时免费 · 倍率 免费',
})

// 2b. 倍率文案：免费统一写「免费」，其余照抄；名字里带倍率
assert.equal(priceLabelOf({ price: '0.06x' }), '0.06x')
assert.equal(priceLabelOf({ price: '0.00x' }), '免费')
assert.equal(priceLabelOf({ price: '0x' }), '免费')
assert.equal(priceLabelOf({ price: '', note: 'Free now' }), '免费')
assert.equal(priceLabelOf({ price: '1.33x' }), '1.33x')
assert.equal(priceLabelOf({}), '')
assert.equal(isFreeModel({ price: '0.00x' }), true)
assert.equal(isFreeModel({ price: '0.06x' }), false)
assert.equal(displayNameOf({ name: 'DeepSeek-V4.1-Flash', price: '0.06x' }), 'DeepSeek-V4.1-Flash · 0.06x')
assert.equal(displayNameOf({ name: 'Kuka-T', price: '0.00x' }), 'Kuka-T · 免费')
assert.equal(displayNameOf({ name: 'GLM-5.4', price: '' }), 'GLM-5.4')

// 3. 重名要加后缀，不能覆盖
const dup = expandModels(['trae'], { targets: { trae: { models: [{ name: 'X' }, { name: 'X' }] } } })
assert.deepEqual(dup.map(m => m.id), ['trae/x', 'trae/x-2'])

// 4. 适配器：裸 id + 细分 id 都在，选择合适的会先 ensureModel 再问
const calls = []
const makeChat = tag => ({
  async read() { return { cards: [], chars: 0 } },
  async newConversation() { return true },
  async openConversation() { return false },
  async ensureModel(name) { calls.push(`${tag}:${name}`); return true },
  async ask(prompt) { calls.push(`${tag}:ask`); return { text: `答自 ${tag}`, conversationLabel: 'c1', minutes: 0.1 } },
  close() {},
})
const chats = { trae: makeChat('trae'), workbuddy: makeChat('workbuddy') }
const adapter = createGuiAdapter({
  chats,
  targets: ['trae', 'workbuddy'],
  models: expandModels(['trae', 'workbuddy'], cache),
  sessions: { get: () => undefined, set: () => {} },
})

const models = await adapter.listModels(ROUTE)
const pick = models.find(m => m.id === 'trae/kuka-t')
assert.ok(pick, '细分模型要在清单里')
assert.equal(pick.name, 'Kuka-T · 免费 · Trae CN')
assert.equal(models.length, 2 + expandModels(['trae', 'workbuddy'], cache).length)

const resolved = await adapter.resolveModel(ROUTE, 'trae/kuka-t')
assert.equal(resolved.target, 'trae')
assert.equal(resolved.name, 'Kuka-T · 免费 · Trae CN')

const collect = async model => {
  const out = []
  for await (const c of adapter.stream({ model, route: ROUTE, messages: [{ role: 'user', content: '你好' }], sessionId: 's1' })) {
    if (c.type === 'text-delta') out.push(c.text)
  }
  return out.join('')
}

assert.equal(await collect('trae/kuka-t'), '答自 trae')
assert.deepEqual(calls, ['trae:Kuka-T', 'trae:ask'], '先切模型再投递')

calls.length = 0
assert.equal(await collect('workbuddy'), '答自 workbuddy')
assert.deepEqual(calls, ['workbuddy:ask'], '裸 id 不切模型，用界面当前那款')

calls.length = 0
await collect('不存在的模型')
assert.deepEqual(calls, ['trae:ask'], '认不出的模型落到第一份 GUI')

// 5. 切不动也别崩：照旧用当前模型投递
const stubborn = {
  async read() { return { cards: [], chars: 0 } },
  async newConversation() { return true },
  async openConversation() { return false },
  async ensureModel() { return false },
  async ask() { return { text: '还是答了', conversationLabel: 'c', minutes: 0.1 } },
  close() {},
}
const a2 = createGuiAdapter({
  chats: { trae: stubborn },
  targets: ['trae'],
  models: [{ id: 'trae/kuka-t', target: 'trae', model: 'Kuka-T', name: 'Kuka-T', description: '' }],
  sessions: { get: () => undefined, set: () => {} },
})
let got = ''
for await (const c of a2.stream({ model: 'trae/kuka-t', route: ROUTE, messages: [{ role: 'user', content: 'hi' }], sessionId: 's2' })) {
  if (c.type === 'text-delta') got += c.text
}
assert.equal(got, '还是答了')

console.log('GUI 内部模型：目录展开、重名、先切后问、裸 id 不切、切不动兜底——全通过。')
