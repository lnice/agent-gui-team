#!/usr/bin/env node
/**
 * 把桌面上的 GUI 登记进 ds-bot 的「本地 Agent」列表。
 *
 * ds-bot 的自定义 Agent 就是它 state.localAgents.custom[] 里的一条：
 *   { id, name, command, args }
 * 它按 ACP 协议起这个命令，所以 command 指向 bin/agent-gui.cmd，
 * 用 args 里的 --gui 指定连哪一份 GUI。
 *
 * 支持两份（可单装其中任意一份）：
 *   workbuddy       WorkBuddy      调试口 9222
 *   workbuddy-ai    WorkBuddy AI   调试口 9223
 *
 * 为什么不能趁 DSH 开着改：ds-bot 在内存里持有整份 state，下一次保存会把
 * 我们这个改动整体覆盖掉，只剩一份"幽灵记录"。所以脚本会先确认 DSH 已经退出。
 *
 *   node bin/install-dsbot-agent.mjs                 # 两份都登记
 *   node bin/install-dsbot-agent.mjs --only workbuddy-ai
 *   node bin/install-dsbot-agent.mjs --rename-group  # 顺手把「自定义 Agent」分组标题
 *                                                    # 改成「已接入 Agent GUI」
 *   node bin/install-dsbot-agent.mjs --remove        # 撤销登记（两份都撤）
 *   node bin/install-dsbot-agent.mjs --print         # 只看会改什么，不落盘
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { GUI_TARGETS } from '../src/drivers/targets.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '..')
const COMMAND = path.join(repo, 'bin', 'agent-gui.cmd')
const GROUP_OLD = '"Custom agents": "自定义 Agent"'
const GROUP_NEW = '"Custom agents": "已接入 Agent GUI"'

/** 要登记的条目：args 决定它连哪个 GUI。名字就是 GUI 的名字，不要带"GUI"后缀 */
const ENTRIES = [
  { gui: 'workbuddy', name: 'WorkBuddy', args: [] },
  { gui: 'workbuddy-ai', name: 'WorkBuddy AI', args: ['--gui', 'workbuddy-ai'] },
  { gui: 'trae', name: 'Trae CN', args: ['--gui', 'trae'] },
  { gui: 'qoder', name: 'Qoder CN', args: ['--gui', 'qoder'] },
  { gui: 'trae-intl', name: 'TRAE', args: ['--gui', 'trae-intl'] },
  { gui: 'zcode', name: 'ZCode', args: ['--gui', 'zcode'] },
  { gui: 'miaoshou', name: '妙手', args: ['--gui', 'miaoshou'] },
  { gui: 'stepcode', name: 'StepCode', args: ['--gui', 'stepcode'] },
  { gui: 'qwenwork', name: '千问办公', args: ['--gui', 'qwenwork'] },
  { gui: 'loomy', name: 'Loomy', args: ['--gui', 'loomy'] },
  { gui: 'raccoon', name: '商汤小浣熊', args: ['--gui', 'raccoon'] },
  { gui: 'qianwengo', name: '千问 GO', args: ['--gui', 'qianwengo'] },
  { gui: 'minimax', name: 'MiniMax Code', args: ['--gui', 'minimax'] },
  { gui: 'orca', name: 'OrcaTerm', args: ['--gui', 'orca'] },
  { gui: 'doubao', name: '豆包工作', args: ['--gui', 'doubao'] },
  { gui: 'marvis', name: 'Marvis', args: ['--gui', 'marvis'] },
]

const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}
const wantRename = argv.includes('--rename-group')
const wantRemove = argv.includes('--remove')
const dryRun = argv.includes('--print')
const only = argOf('only', 'all')
const entries = only === 'all' ? ENTRIES : ENTRIES.filter(e => e.gui === only)

const say = message => process.stdout.write(`${message}\n`)
const die = message => { process.stderr.write(`${message}\n`); process.exit(1) }

if (!entries.length) die(`--only 只能写 ${ENTRIES.map(e => e.gui).join(' / ')} 或 all`)

const dshHome = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
const statePath = path.join(dshHome, 'bot', 'state.json')
const dsBotDir = path.join(dshHome, 'profiles', 'desktop', 'node_modules', 'ds-bot')
const cliPath = path.join(dsBotDir, 'client.js')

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

// 认一条登记：--gui 参数说了算。命令只看是不是我们 bin 目录下的 .cmd ——
// 这样改脚本文件名（workbuddy-gui.cmd → agent-gui.cmd）之后重跑，不会平白多出一份。
const guiOf = (agent) => {
  const a = Array.isArray(agent?.args) ? agent.args : []
  return a[a.indexOf('--gui') + 1] ?? 'workbuddy'
}
const isOurCmd = (cmd) => {
  const s = String(cmd || '')
  if (s === COMMAND) return true
  return /[\\/]bin[\\/][\w.-]*gui\.cmd$/i.test(s)
}
const sameEntry = (agent, entry) => isOurCmd(agent?.command) && guiOf(agent) === entry.gui

let list = [...state.localAgents.custom]

for (const entry of entries) {
  const at = list.findIndex(agent => sameEntry(agent, entry))
  if (wantRemove) {
    if (at >= 0) {
      say(`删掉：${list[at].name}（${list[at].id}）`)
      list = list.filter((_, i) => i !== at)
    } else {
      say(`没登记过 ${entry.name}，不用删。`)
    }
    continue
  }
  if (at >= 0) {
    // 只同步名字和参数，id 保持不动（Bot 可能已经引用了它）
    list = list.map((agent, i) => (i === at ? { ...agent, name: entry.name, command: COMMAND, args: entry.args } : agent))
    say(`已存在，更新为：${entry.name}　参数：${entry.args.join(' ') || '（空）'}`)
  } else {
    const id = `agent-${entry.gui === 'workbuddy' ? 'workbuddy' : entry.gui}-${Date.now().toString(36)}`
    const record = { id, name: entry.name, command: COMMAND, args: entry.args }
    list = [...list, record]
    say(`新增：${entry.name}`)
    say(`  命令：${COMMAND} ${entry.args.join(' ')}`.trimEnd())
    say(`  路由：local-acp:${id}`)
  }
}
state.localAgents.custom = list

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
ENTRIES.filter(e => entries.some(x => x.gui === e.gui)).forEach((e) => {
  if (!wantRemove) say(`· 启动 ${GUI_TARGETS[e.gui].name}：node bin/gui-launch.mjs --gui ${e.gui}`)
})
say('· 启动 DeepSeek Harness')
say('· 创建 Bot › 运行方式选「本地 Agent」›「Agent GUI」，列表里能看到上面几项')

