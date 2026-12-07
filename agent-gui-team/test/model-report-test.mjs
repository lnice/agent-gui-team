/**
 * 模型上报回归：Trae 的 Bot 显示 Kuka-T、GUI 实际是 DeepSeek-V4.1-Flash。
 *
 * 原因：ACP 会话建立时读不到 GUI 实况（GUI 还没开），旧代码拿"清单第一项"
 * 顶上，而清单第一项是 Kuka-T；ds-bot 把这个值当成用户选择固化下来，
 * 之后 GUI 换了模型画面也不刷新。
 */
import { matchModelId } from '../src/acp/server.js'

let pass = 0
let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok  ${name}`) }
  else { fail++; console.log(`  FAIL ${name} ${extra}`) }
}

// 摘自真实的 gui-models.json → expandModels 结果（Kuka-T 排在第一位）
const models = [
  { modelId: 'kuka-t', model: 'Kuka-T', name: 'Kuka-T · 免费' },
  { modelId: 'seed-2.1-turbo', model: 'Seed-2.1-Turbo', name: 'Seed-2.1-Turbo · 0.20x' },
  { modelId: 'deepseek-v4.1-flash', model: 'DeepSeek-V4.1-Flash', name: 'DeepSeek-V4.1-Flash · 0.06x' },
  { modelId: 'deepseek-v4-pro', model: 'DeepSeek-V4-Pro', name: 'DeepSeek-V4-Pro · 0.36x' },
]

console.log('=== 正常读到 GUI 实况 ===')
ok('精确命中', matchModelId(models, 'DeepSeek-V4.1-Flash') === 'deepseek-v4.1-flash',
  matchModelId(models, 'DeepSeek-V4.1-Flash'))
ok('不误命中前缀相同的 Pro', matchModelId(models, 'DeepSeek-V4.1-Flash') !== 'deepseek-v4-pro')
ok('触发器带备注也能认', matchModelId(models, 'DeepSeek-V4.1-Flash 闲时折扣') === 'deepseek-v4.1-flash')
ok('Kuka-T 仍然认得', matchModelId(models, 'Kuka-T') === 'kuka-t')

console.log('=== 读不到 / 认不出：必须报空，不能拿第一项顶上 ===')
ok('空值返回空', matchModelId(models, '') === '', JSON.stringify(matchModelId(models, '')))
ok('null 返回空', matchModelId(models, null) === '')
ok('未知名返回空', matchModelId(models, 'Some-Unknown-Model') === '', matchModelId(models, 'Some-Unknown-Model'))
ok('名单为空时返回空', matchModelId([], 'DeepSeek-V4.1-Flash') === '')

console.log('=== 只有 name 没有 model 字段（老缓存） ===')
const legacy = [{ modelId: 'kuka-t', name: 'Kuka-T · 免费' }, { modelId: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash · 0.06x' }]
ok('退回 name 也能匹配', matchModelId(legacy, 'DeepSeek-V4.1-Flash') === 'deepseek-v4.1-flash')
ok('带倍率的 name 不会挡住匹配', matchModelId(legacy, 'Kuka-T') === 'kuka-t')

console.log('=== 关键回归：读不到 ≠ Kuka-T ===')
ok('读不到时不会报成 kuka-t', matchModelId(models, '') !== 'kuka-t')

console.log(`\n通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
