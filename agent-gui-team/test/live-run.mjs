/**
 * 真机端到端：WorkBuddy 驱动 + 四跳流水线（真的会驱动 GUI，消耗额度）。
 *
 *   node test/live-run.mjs "写一份团队插件的自述文档"
 *
 * 验证：执行 Bot 让 GUI 落产物 → 审查 Bot 读同一目录给结论 → 主 Bot 出 report.md。
 */
import fs from 'node:fs'
import path from 'node:path'
import { openStore } from '../src/core/store.js'
import { createTask } from '../src/core/taskboard.js'
import { runTask } from '../src/core/pipeline.js'
import { createWorkBuddyGui } from '../src/drivers/workbuddy.js'

const root = path.resolve('.scratch/team-live')
fs.rmSync(root, { recursive: true, force: true })
const store = openStore(root)
store.addChannel({ channelId: 'ch-01', gui: 'workbuddy', label: 'WorkBuddy 单实例' })
store.addBot({ botId: 'b-main', name: '主Bot', kind: 'main' })
store.addBot({
  botId: 'b-exec', name: '执行员-阿杰', kind: 'worker', gui: 'workbuddy', channelId: 'ch-01',
  identity: '文档执行员', cap: {
    canReadFiles: true, canWriteFiles: true, formatsIn: ['md'],
    formatsOut: ['md', 'pptx', 'xlsx'], canRender: ['pptx', 'xlsx'], maxTaskMinutes: 10,
  },
})
store.addBot({
  botId: 'b-rev', name: '审查员-小柯', kind: 'reviewer', gui: 'workbuddy', channelId: 'ch-01',
  identity: '文档验收员', cap: {
    canReadFiles: true, canWriteFiles: true, formatsIn: ['md', 'pptx'], formatsOut: [], canRender: ['pptx'], maxTaskMinutes: 10,
  },
})

const taskId = store.nextTaskId()
createTask(store.L, {
  taskId,
  title: 'agent-gui-team 插件自述',
  brief: process.argv[2] ?? '写一份 300 字左右的插件自述：它做什么、四跳流程是什么、为什么要让产物落文件系统而不是留在对话里。',
  expects: [{ format: 'md', brief: '输出一份 markdown 自述文档' }],
})

const gui = createWorkBuddyGui({ maxTaskMinutes: 10 })
const t0 = Date.now()
const res = await runTask({ store, taskId, drivers: { workbuddy: gui }, log: l => console.log(l) })
gui.close()

console.log('\n===== 结果 =====')
console.log(JSON.stringify(res, null, 2))
console.log(`耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`)
console.log('\n===== 产物目录 =====')
for (const f of fs.readdirSync(store.L.outputDir(taskId))) console.log('  ' + f)
console.log('\n===== report.md =====')
console.log(fs.readFileSync(store.L.reportPath(taskId), 'utf8'))
