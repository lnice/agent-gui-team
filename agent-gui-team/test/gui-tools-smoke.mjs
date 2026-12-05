/**
 * Route B 的工具冒烟：假 ctx + mock 驱动，验证三个工具能注册、能干活、能排队。
 * 原生任务板不在这里测——那是 DSH 自己的事。
 *
 *   node test/gui-tools-smoke.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-b-'))
process.env.AGENT_TEAM_WORKSPACE = root

const { apply } = await import('../src/host.js')

const tools = {}
const ctx = {
  tools: { register: t => { tools[t.name] = t } },
  effect: (fn, label) => { fn(); void label },
  logger: { info: () => {}, warn: () => {} },
}

apply(ctx, {
  team: {
    channels: [{
      channelId: 'ch-01', gui: 'mock', label: '假GUI',
      identity: '执行员', formats: ['md', 'pptx'],
    }],
  },
})

assert.deepEqual(Object.keys(tools).sort(), ['gui_channels', 'gui_review', 'gui_run'])

// 通道列表
const chs = await tools.gui_channels.execute({})
assert.match(chs.text, /ch-01/)
assert.match(chs.text, /空闲/)
assert.match(chs.text, /md\/pptx/)

// 相对路径必须被拒
await assert.rejects(() => tools.gui_run.execute({ brief: 'x', dir: 'relative/dir' }), /必须是绝对路径/)

// 正常跑一单
const outDir = path.join(root, 'work', 'task-1')
const run = await tools.gui_run.execute({ brief: '写一份周报', dir: outDir, format: 'md' })
assert.match(run.text, /^完成/m, run.text)
assert.match(run.text, /deliverable\.md\.md/, run.text)
assert.ok(fs.existsSync(path.join(outDir, 'deliverable.md.md')))
console.log(run.text)

// 审查
const rev = await tools.gui_review.execute({ dir: outDir, format: 'md', title: '周报' })
assert.match(rev.text, /通过/)
assert.ok(fs.existsSync(path.join(outDir, '.review')))
console.log('\n' + rev.text)

// 通道不支持该格式 → 明确报错，不要硬派
await assert.rejects(
  () => tools.gui_run.execute({ brief: 'x', dir: path.join(root, 'w2'), format: 'mp4' }),
  /没有可用通道/,
)

// 并行两单：单通道必须串行，不能串产物
const [a, b] = await Promise.all([
  tools.gui_run.execute({ brief: 'A', dir: path.join(root, 'p', 'a'), format: 'md' }),
  tools.gui_run.execute({ brief: 'B', dir: path.join(root, 'p', 'b'), format: 'md' }),
])
assert.match(a.text, /^完成/m)
assert.match(b.text, /^完成/m)
assert.ok(fs.existsSync(path.join(root, 'p', 'a', 'deliverable.md.md')))
assert.ok(fs.existsSync(path.join(root, 'p', 'b', 'deliverable.md.md')))

console.log('\nRoute B 冒烟通过：三工具注册、绝对路径校验、能力筛选、并行排队不串产物。')
