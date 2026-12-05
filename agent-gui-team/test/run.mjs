import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../src/core/store.js'
import { createTask } from '../src/core/taskboard.js'
import { runTask } from '../src/core/pipeline.js'
import { createMockGui } from '../src/drivers/mock.js'

const WORKER = {
  name: '执行员-阿杰',
  kind: 'worker',
  gui: 'mock',
  channelId: 'ch-01',
  identity: '文档执行员',
  cap: { canReadFiles: true, canWriteFiles: true, formatsIn: ['md'], formatsOut: ['md', 'pptx'], canRender: ['pptx'], costLevel: 'high' },
}

const REVIEWER = {
  name: '审查员-小柯',
  kind: 'reviewer',
  gui: 'mock',
  channelId: 'ch-02',
  identity: '验收员',
  cap: { canReadFiles: true, canWriteFiles: false, formatsIn: ['md', 'pptx'], formatsOut: [], canRender: ['pptx'], costLevel: 'mid' },
}

function makeTeam(label) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `agt-${label}-`))
  const store = openStore(root)
  store.addChannel({ channelId: 'ch-01', gui: 'mock', label: '通道1' })
  store.addChannel({ channelId: 'ch-02', gui: 'mock', label: '通道2' })
  store.addBot({ botId: 'b-main', name: '主Bot', kind: 'main' })
  store.addBot({ botId: 'b-exec', ...WORKER })
  store.addBot({ botId: 'b-rev', ...REVIEWER })
  store.addGroup({ groupId: 'g-1', name: '默认群', members: ['b-exec', 'b-rev'] })
  return { store, root }
}

async function scenario(label, { formats, mockOpts = {} }) {
  const { store, root } = makeTeam(label)
  const gui = createMockGui(mockOpts)
  const taskId = store.nextTaskId()
  createTask(store.L, {
    taskId,
    title: '写一份周报',
    brief: '整理本周进展，输出 markdown',
    expects: [{ format: formats, brief: '写一份周报' }],
  })
  const logs = []
  const res = await runTask({ store, taskId, drivers: { mock: gui }, log: l => logs.push(l) })
  return { res, taskId, root, store, gui, logs }
}

const results = []

// S1 正常一次通过
{
  const { res, taskId, store } = await scenario('s1', { formats: 'md' })
  assert.equal(res.status, 'done')
  assert.equal(res.attempts, 1)
  assert.equal(res.retries, 0)
  assert.ok(res.outputs.includes('deliverable.md.md'))
  assert.ok(fs.existsSync(store.L.reportPath(taskId)))
  results.push(['S1 一次通过', res.status, `${res.attempts} 次 / 重做 ${res.retries}`])
}

// S2 执行失败一次 → 重派成功（预算消耗 1）
{
  const { res } = await scenario('s2', { formats: 'md', mockOpts: { failOnAttempts: [1] } })
  assert.equal(res.status, 'done')
  assert.equal(res.attempts, 2)
  assert.equal(res.retries, 1)
  results.push(['S2 执行失败重派', res.status, `${res.attempts} 次 / 重做 ${res.retries}`])
}

// S3 审查打回一次 → 重做通过，意见进了新指令
{
  const { res, taskId, store } = await scenario('s3', { formats: 'md', mockOpts: { rejectOnAttempts: [1] } })
  assert.equal(res.status, 'done')
  assert.equal(res.attempts, 2)
  const meta = JSON.parse(fs.readFileSync(store.L.metaPath(taskId), 'utf8'))
  assert.ok(meta.history.some(h => h.note.includes('审查意见已拼进新指令')))
  results.push(['S3 审查打回重做', res.status, `${res.attempts} 次 / 重做 ${res.retries}`])
}

// S4 无候选 → 不硬派，直接上报
{
  const { res } = await scenario('s4', { formats: 'xlsx' })
  assert.equal(res.status, 'blocked')
  assert.equal(res.error.code, 'NO_CAPABLE_BOT')
  assert.equal(res.attempts, 0, '无候选时不允许产生执行次数')
  results.push(['S4 无人能做', res.status, res.error.code])
}

// S5 连续失败 → 预算用完上报
{
  const { res } = await scenario('s5', { formats: 'md', mockOpts: { failOnAttempts: [1, 2] } })
  assert.equal(res.status, 'failed')
  assert.equal(res.error.code, 'EXEC_FAILED')
  assert.equal(res.attempts, 2)
  results.push(['S5 两次失败', res.status, res.error.code])
}

// S6 通道租约必须归零（不能出现"任务结束但通道仍 busy"）
{
  const { store } = await scenario('s6', { formats: 'md' })
  const busy = Object.values(store.state.channels).filter(c => c.status !== 'idle')
  assert.equal(busy.length, 0, '通道未释放')
  results.push(['S6 通道释放', 'ok', '两条通道均 idle'])
}

console.log('\n场景'.padEnd(22) + '状态'.padEnd(10) + '说明')
console.log('-'.repeat(56))
for (const [n, s, d] of results) console.log(n.padEnd(20) + String(s).padEnd(12) + d)
console.log('\n6/6 通过。四跳流水线、通道租约、重试预算在 mock 驱动下成立。')
