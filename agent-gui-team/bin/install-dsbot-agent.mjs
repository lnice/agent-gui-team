#!/usr/bin/env node
/**
 * 把 WorkBuddy GUI 登记进 ds-bot 的「本地 Agent」列表。
 *
 * ds-bot 的自定义 Agent 就是它 state.localAgents.custom[] 里的一条：
 *   { id, name, command, args }
 * 它按 ACP 协议起这个命令，所以 command 指向 bin/workbuddy-gui.cmd。
 *
 * 为什么不能趁 DSH 开着改：ds-bot 在内存里持有整份 state，下一次保存会把
 * 我们这个改动整体覆盖掉，只剩一份"幽灵记录"。所以脚本会先确认 DSH 已经退出。
 *
 *   node bin/install-dsbot-agent.mjs            # 登记（要求 DSH 已退出）
 *   node bin/install-dsbot-agent.mjs --rename-group
 *                                              # 顺手把「自定义 Agent」这一组的
 *                                              # 标题改成「已接入 Agent GUI」
 *   node bin/install-dsbot-agent.mjs --remove   # 撤销登记
 *   node bin/install-dsbot-agent.mjs --print    # 只看会改什么，不落盘
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '..')
const COMMAND = path.join(repo, 'bin', 'workbuddy-gui.cmd')
const NAME = 'WorkBuddy GUI'
const GROUP_OLD = '"Custom agents": "自定义 Agent"'
const GROUP_NEW = '"Custom agents": "已接入 Agent GUI"'

const args = new Set(process.argv.slice(2))
const wantRename = args.has('--rename-group')
const wantRemove = args.has('--remove')
const dryRun = args.has('--print')

const dshHome = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
const statePath = path.join(dshHome, 'bot', 'state.json')
const dsBotDir = path.join(dshHome, 'profiles', 'desktop', 'node_modules', 'ds-bot')
const cliPath = path.join(dsBotDir, 'client.js')

const say = message => process.stdout.write(`${message}\n`)
const die = message => { process.stderr.write(`${message}\n`); process.exit(1) }

if (!fs.existsSync(statePath)) die(`找不到 ${statePath}：ds-bot 还没在这台机器上跑过？`)

// ── 1. DSH 必须退出 ─────────────────────────────────────────────
function dshRunning() {
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq DeepSeek Harness.exe', '/NH'], { encoding: 'utf8' })
    return /DeepSeek Harness\.exe/i.test(out)
  } catch {
    return false
  }
}
if (dshRunning() && !dryRun) {
  die([
    'DSH 还开着。ds-bot 会在下一次保存时把这份 state 整份写回，改动会被覆盖。',
    '',
    '请先完全退出 DeepSeek Harness（窗口关掉、托盘也退出），再跑一次这个脚本。',
  ].join('\n'))
}

// ── 2. 改 state.localAgents.custom ──────────────────────────────
const raw = fs.readFileSync(statePath, 'utf8')
let state
try { state = JSON.parse(raw) } catch { die(`${statePath} 不是合法 JSON，先修好它，别在这上面覆盖。`) }

state.localAgents ??= { custom: [], profiles: [], retiredProfiles: [], sessions: {}, windows: {} }
state.localAgents.custom ??= []

const at = state.localAgents.custom.findIndex(agent => agent?.command === COMMAND)
let next = state.localAgents.custom

if (wantRemove) {
  if (at === -1) say('没登记过，不用删。')
  else {
    next = next.filter((_, i) => i !== at)
    say(`删掉：${state.localAgents.custom[at].name}（${state.localAgents.custom[at].id}）`)
  }
} else if (at >= 0) {
  // 只同步名字，id 保持不动（Bots 可能已经引用了它）
  next = next.map((agent, i) => (i === at ? { ...agent, name: NAME, args: [] } : agent))
  say(`已存在，更新为：${NAME}`)
} else {
  const entry = { id: `agent-workbuddy-${Date.now().toString(36)}`, name: NAME, command: COMMAND, args: [] }
  next = [...next, entry]
  say(`新增：${NAME}`)
  say(`  命令：${COMMAND}`)
  say(`  路由：local-acp:${entry.id}`)
}
state.localAgents.custom = next

// ── 3. 可选：把这一组的标题改成「已接入 Agent GUI」──────────────
let clientPatched = false
if (wantRename) {
  if (!fs.existsSync(cliPath)) say(`跳过改名：找不到 ${cliPath}`)
  else {
    const text = fs.readFileSync(cliPath, 'utf8')
    if (text.includes(GROUP_NEW)) say('分组标题已经是「已接入 Agent GUI」，不用改。')
    else if (!text.includes(GROUP_OLD)) say('跳过改名：ds-bot 的文案变了，找不到锚点（不影响登记）。')
    else {
      if (!dryRun) {
        const backup = `${cliPath}.bak-gui-${Date.now()}`
        fs.copyFileSync(cliPath, backup)
        fs.writeFileSync(cliPath, text.replace(GROUP_OLD, GROUP_NEW))
        say(`分组标题改为「已接入 Agent GUI」（备份：${path.basename(backup)}）`)
      } else {
        say('会把「自定义 Agent」这一组的标题改成「已接入 Agent GUI」')
      }
      clientPatched = true
    }
  }
}

if (dryRun) {
  say('\n（--print：没有落盘）')
  say(JSON.stringify(state.localAgents.custom, null, 2))
  process.exit(0)
}

const backup = `${statePath}.bak-gui-${Date.now()}`
fs.copyFileSync(statePath, backup)
fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`)
say(`\n已写入 ${statePath}`)
say(`备份：${path.basename(backup)}`)
if (clientPatched) say('提示：ds-bot 升级/重装会覆盖 client.js，那时需要重跑 --rename-group。')
say('\n接下来：')
say('1. 启动 WorkBuddy：& "C:\\Program Files\\WorkBuddy\\WorkBuddy.exe" --remote-debugging-port=9222')
say('2. 启动 DeepSeek Harness')
say('3. 创建 Bot › 运行方式选「本地 Agent」，列表里就有 WorkBuddy GUI')
