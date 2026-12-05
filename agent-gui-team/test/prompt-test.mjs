/**
 * 身份与前置提示词：只验「拼出来的投递正文对不对」，不连 GUI。
 *
 *   node test/prompt-test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildExecPromptText, buildReviewPromptText } from '../src/drivers/workbuddy.js'

const taskId = 'G-test'
const outputDir = 'D:\\work\\demo'
const bot = {
  identity: 'PPT 排版执行员',
  prompt: '只做版式，不改文案。\n字号不小于 18pt。',
}

const exec = buildExecPromptText({ brief: '做 8 页产品介绍', outputDir, format: 'pptx', bot, taskId })

// 角色行在第一位
assert.match(exec.split('\n')[0], /PPT 排版执行员/)
// 前置提示词原样带上，且带缩进/换行都没被改写
assert.match(exec, /【常驻要求】/)
assert.ok(exec.includes('只做版式，不改文案。'))
assert.ok(exec.includes('字号不小于 18pt。'))
// 顺序：角色 → 常驻要求 → 产物约束 → 具体工作
const iRole = exec.indexOf('PPT 排版执行员')
const iPrompt = exec.indexOf('【常驻要求】')
const iOut = exec.indexOf('产物要求')
const iWork = exec.indexOf('【具体工作】')
assert.ok(iRole < iPrompt && iPrompt < iOut && iOut < iWork, '段落顺序不对')
// 绝对路径原样出现，便于 GUI 直接写
assert.ok(exec.includes(outputDir))

// 没有提示词时不出现空段
const bare = buildExecPromptText({ brief: 'x', outputDir, format: 'md', bot: { identity: '执行员' }, taskId })
assert.ok(!bare.includes('【常驻要求】'))

// 审查正文：身份可覆盖，提示词独立
const reviewDir = 'D:\\work\\demo\\.review'
const rev = buildReviewPromptText({
  taskId, outputDir, reviewDir, format: 'pptx', title: '产品介绍',
  bot: { identity: '验收员-老周', prompt: '宁可错杀，不可放过。' },
})
assert.match(rev.split('\n')[0], /验收员-老周/)
assert.ok(rev.includes('宁可错杀，不可放过。'))
assert.ok(rev.includes(reviewDir))
assert.ok(rev.includes('"pass"'))

// 通道字段确实落盘（identity / prompt / reviewPrompt 都要能存能读）
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-prompt-'))
process.env.AGENT_TEAM_WORKSPACE = root
const { openStore } = await import('../src/core/store.js')
const store = openStore(root)
store.addChannel({
  channelId: 'ch-01', gui: 'mock',
  identity: '执行员', prompt: '甲', reviewIdentity: '审查员', reviewPrompt: '乙',
})
let ch = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8')).channels['ch-01']
assert.equal(ch.prompt, '甲')
assert.equal(ch.reviewPrompt, '乙')
// 配置里清空提示词要能清掉
store.syncChannel({ channelId: 'ch-01', prompt: '' })
ch = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8')).channels['ch-01']
assert.equal(ch.prompt, '')

console.log('身份与前置提示词：拼接顺序、原样保留、缺省不留空段、通道落盘、清空生效——全通过。')
console.log('\n--- 实际投递正文 ---\n' + exec)
