/**
 * 入口检查：llm 这一行能不能被 DSH 那样装起来。
 *
 * 用一个假 ctx（llm 服务 + effect + logger）直接 apply，
 * 断言：注册了 agent-gui 路由、模型目录能列出来、卸载时释放。
 * 再顺一遍 cordis.patch.yml，确认这一行的 id/name/inject 对得上。
 *
 *   node test/llm-entry-test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import * as entry from '../llm.js'

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
assert.equal(pkg.exports['./llm'], './llm.js', 'package.json 必须导出 ./llm')
assert.ok(pkg.files.includes('llm.js'), 'llm.js 必须进发布文件')

// ── 假 llm 服务：照真实 registerAdapter 的校验来 ────────────────────
const registered = new Map()
const llm = {
  registerAdapter(providers, adapter) {
    assert.ok(Array.isArray(providers) && providers.length > 0)
    for (const p of providers) {
      assert.ok(!registered.has(p), `路由 ${p} 重复注册`)
      const info = adapter.providerInfo(p)
      assert.equal(info.id, p, 'providerInfo.id 必须等于路由')
      assert.ok(info.name?.length > 0, 'name 不能为空')
      // 注册期会读重试策略
      const policy = adapter.providerRetryPolicy(p)
      assert.ok(policy && policy.mode === 'normal')
      registered.set(p, { adapter, providers })
    }
    let live = true
    const dispose = () => { for (const p of providers) registered.delete(p); live = false }
    dispose.replace = next => {
      for (const p of providers) registered.delete(p)
      providers.splice(0, providers.length, ...next)
      for (const p of next) registered.set(p, { adapter, providers })
    }
    dispose.isLive = () => live
    return dispose
  },
}

const disposers = []
const logs = []
const ctx = {
  llm,
  effect(fn) {
    const back = fn()
    if (typeof back === 'function') disposers.push(back)
    return back
  },
  logger: { info: m => logs.push(String(m)), warn: () => {}, error: () => {} },
}

assert.equal(entry.name, 'agent-gui-llm')
assert.deepEqual(entry.inject, ['llm'])

entry.apply(ctx, { port: 9223, maxTaskMinutes: 1 })
assert.ok(registered.has('agent-gui'), '应注册 agent-gui 路由')
const { adapter } = registered.get('agent-gui')
const models = await adapter.listModels('agent-gui')
assert.equal(models[0].id, 'workbuddy')
assert.equal(models[0].provider, 'agent-gui')
assert.ok(logs.some(l => l.includes('agent-gui-llm')), '应留下启动日志')

// 卸载：路由撤掉、GUI 连接关掉
for (const d of disposers) d()
assert.equal(registered.has('agent-gui'), false, '卸载后路由应释放')

// ── 配置行核对 ────────────────────────────────────────────────
const patch = YAML.parse(fs.readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8'))
const rows = patch.flatMap(node => node.insert || [])
const row = rows.find(r => r.id === 'agent-gui-llm')
assert.ok(row, 'cordis.patch.yml 应包含 agent-gui-llm 行')
assert.equal(row.name, 'agent-gui-team/llm')
assert.deepEqual(row.inject, ['llm'])
assert.equal(row.config.port, 9222)
assert.deepEqual(row.config.targets, ['workbuddy', 'workbuddy-ai', 'trae'], '三份 GUI 都要挂上')
assert.equal(typeof row.config.maxTaskMinutes, 'number')

// 插件本体那一行没被破坏
const mainRow = rows.find(r => r.id === 'agent-gui-team')
assert.ok(mainRow, '原来那行还在')
assert.deepEqual(mainRow.inject, ['tools'])
// 通道：两份 GUI 各一条
const chans = mainRow.config.team.channels
assert.deepEqual(chans.map(c => c.gui), ['workbuddy', 'workbuddy-ai'])

// ── 多 GUI：两份都挂时，模型目录各一条 ──────────────────────────
{
  const two = []
  const ctx2 = {
    llm: { ...llm, registerAdapter: (routes, adapter) => { two.push(adapter); return () => {} } },
    effect(fn) { const b = fn(); if (typeof b === 'function') disposers.push(b); return b },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  }
  entry.apply(ctx2, { targets: ['workbuddy', 'workbuddy-ai'], maxTaskMinutes: 1 })
  const models2 = await two[0].listModels('agent-gui')
  // 前两条是"一份 GUI 一个模型"，后面跟着"GUI 内部模型"（有缓存时才有，条数不限）
  assert.deepEqual(models2.map(m => m.id).slice(0, 2), ['workbuddy', 'workbuddy-ai'])
  assert.ok(models2.every(m => m.provider === 'agent-gui'))
  assert.match(models2[1].name, /WorkBuddy AI/)
  const resolved = await two[0].resolveModel('agent-gui', 'workbuddy-ai')
  assert.equal(resolved.id, 'workbuddy-ai')
}

console.log('LLM 入口：导出、注入、路由注册、注册期元数据校验、卸载释放、patch 配置行——全通过。')

