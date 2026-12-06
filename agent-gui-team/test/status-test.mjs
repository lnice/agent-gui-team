/**
 * GUI 登录状态：采集、容错、落盘，以及界面补丁里那两个纯函数（判断是不是 GUI、按名字找状态）。
 *
 *   node test/status-test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { collectStatus, writeStatus, readStatus, statusPathOf } from '../src/drivers/status.js'

// 1. 正常采集
{
  const chats = {
    workbuddy: { loginStatus: async () => ({ ok: true, signedIn: true, account: 'Mine', plan: '免费' }) },
    trae: { loginStatus: async () => ({ ok: true, signedIn: true, account: '王胖胖', plan: '免费' }) },
  }
  const snap = await collectStatus(chats)
  assert.equal(snap.targets.workbuddy.account, 'Mine')
  assert.equal(snap.targets.workbuddy.gui, 'WorkBuddy')
  assert.equal(snap.targets.trae.account, '王胖胖')
  assert.ok(snap.updatedAt)
}

// 2. 单份失败不影响其它；不支持的驱动写明原因
{
  const chats = {
    workbuddy: { loginStatus: async () => { throw new Error('连不上') } },
    'workbuddy-ai': {},
    trae: { loginStatus: async () => ({ ok: false, signedIn: false, account: '', plan: '' }) },
  }
  const snap = await collectStatus(chats, { timeoutMs: 1000 })
  assert.equal(snap.targets.workbuddy.ok, false)
  assert.match(snap.targets.workbuddy.error, /连不上/)
  assert.match(snap.targets['workbuddy-ai'].error, /不支持/)
  assert.equal(snap.targets.trae.ok, false)
}

// 3. 超时不能被拖死
{
  const chats = { trae: { loginStatus: () => new Promise(() => {}) } }
  const t0 = Date.now()
  const snap = await collectStatus(chats, { timeoutMs: 60 })
  assert.equal(snap.targets.trae.ok, false)
  assert.match(snap.targets.trae.error, /超时/)
  assert.ok(Date.now() - t0 < 2000)
}

// 4. 落盘/读回
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-status-'))
  const snap = { updatedAt: 'x', targets: { trae: { gui: 'Trae CN', ok: true, signedIn: true, account: 'a', plan: '免费' } } }
  assert.equal(writeStatus(root, snap), true)
  assert.ok(fs.existsSync(statusPathOf(root)))
  assert.deepEqual(readStatus(root), snap)
  assert.equal(readStatus(path.join(root, 'nope')), null)
}

// 5. 界面补丁里的纯函数（从打完补丁的 client.js 里抠出来跑）
{
  const file = process.env.DSBOT_CLIENT ?? path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'ds-bot', 'client.js')
  const bundle = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const start = bundle.indexOf('var __agentGuiStatus = null;')
  const end = bundle.indexOf('function guiStatusMeta(agent)', start)
  if (start < 0 || end < start) {
    console.log('跳过第 5 项：client.js 还没打登录状态补丁')
  } else {
    const source = bundle.slice(start, end)
    const api = new Function(`${source}; return { isAgentGui, guiStatusOf, setStatus: v => { __agentGuiStatus = v } }`)()
    assert.equal(api.isAgentGui({ name: 'WorkBuddy', route: 'local-acp:agent-workbuddy-x' }), true)
    assert.equal(api.isAgentGui({ name: 'Claude Code', route: 'local-claude-code' }), false)
    api.setStatus({ trae: { gui: 'Trae CN', ok: true } })
    assert.equal(api.guiStatusOf({ name: 'Trae CN', route: 'local-acp:agent-trae-x' }).ok, true)
    assert.equal(api.guiStatusOf({ name: 'Claude Code', route: 'local-claude-code' }), null)
  }
}

console.log('GUI 登录状态：采集、单份失败不连坐、超时兜底、落盘读回、界面纯函数——全通过。')
