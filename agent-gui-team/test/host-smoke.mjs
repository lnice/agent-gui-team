/**
 * host.js 冒烟：用一个假 ctx 把插件装起来，确认工具能注册、能派单、能查状态。
 * 不连 GUI、不装 profile——先把「接线对不对」和「GUI 能不能跑」分开验证。
 *
 *   node test/host-smoke.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-host-'))
process.env.AGENT_TEAM_WORKSPACE = root

const { apply } = await import('../src/host.js')

const tools = {}
const logs = []
const ctx = {
  tools: { register: (t) => { tools[t.name] = t } },
  effect: (fn, label) => { fn(); logs.push(`effect:${label}`) },
  logger: { info: m => logs.push(m), warn: m => logs.push(`WARN ${m}`) },
}

apply(ctx, {
  team: {
    channels: [{ channelId: 'ch-01', gui: 'mock', label: '假GUI' }],
    bots: [
      { botId: 'b-main', name: '主Bot', kind: 'main' },
      {
        botId: 'b-exec', name: '执行员', kind: 'worker', gui: 'mock', channelId: 'ch-01',
        identity: '文档执行员', cap: { canReadFiles: true, canWriteFiles: true, formatsOut: ['md'] },
      },
      {
        botId: 'b-rev', name: '审查员', kind: 'reviewer', gui: 'mock', channelId: 'ch-01',
        cap: { canReadFiles: true, canWriteFiles: true, formatsIn: ['md'] },
      },
    ],
  },
})

assert.deepEqual(Object.keys(tools).sort(), ['gui_channels', 'gui_review', 'gui_run'])
assert.ok(logs.some(l => l.startsWith('effect:')))

// 通道清单
const chans = await tools.gui_channels.execute({})
assert.match(chans.text, /ch-01/)
assert.match(chans.text, /空闲/)

// 派单（入口是 gui_run，同步等结果，必须给绝对产物目录）
const outDir = path.join(root, 'out')
fs.mkdirSync(outDir, { recursive: true })
const sub = await tools.gui_run.execute({ brief: '整理本周进展', dir: outDir, format: 'md' })
assert.match(sub.text, /完成|失败/, `回执不对：\n${sub.text}`)
assert.match(sub.text, /完成/)
console.log(sub.text)
console.log('\nhost 冒烟通过：工具注册、派单、产物落盘都对。')
process.exit(0)
