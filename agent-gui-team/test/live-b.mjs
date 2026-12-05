/**
 * Route B 真机：只用 gui_run / gui_review 两个工具，看 GUI 能不能在指定目录干活。
 * 会真的往 WorkBuddy 发消息。
 *
 *   node test/live-b.mjs
 */
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve('.scratch/b-live')
fs.rmSync(root, { recursive: true, force: true })
process.env.AGENT_TEAM_WORKSPACE = path.join(root, 'team')

const { apply } = await import('../src/host.js')

const tools = {}
apply({
  tools: { register: t => { tools[t.name] = t } },
  effect: fn => fn(),
  logger: { info: m => console.log(m.replace('[agent-gui-team] ', '')), warn: console.error },
}, {
  team: {
    channels: [{
      channelId: 'ch-01', gui: 'workbuddy', label: 'WorkBuddy',
      identity: '文档执行员', formats: ['md'], maxTaskMinutes: 8,
    }],
  },
})

const dir = path.join(root, 'work', 'demo')
const t0 = Date.now()
const run = await tools.gui_run.execute({
  brief: '写一份 200 字以内的说明，解释为什么团队协作要把产物落到文件系统而不是留在对话里。分三点。',
  dir,
  format: 'md',
})
console.log('\n[gui_run]', ((Date.now() - t0) / 1000).toFixed(0) + 's')
console.log(run.text)

if (/^完成/m.test(run.text)) {
  const rev = await tools.gui_review.execute({ dir, format: 'md', title: '团队协作产物落盘说明' })
  console.log('\n[gui_review]')
  console.log(rev.text)
}

console.log('\n目录：')
for (const f of fs.readdirSync(dir, { recursive: true })) console.log('  ' + f)
