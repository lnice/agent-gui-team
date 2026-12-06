#!/usr/bin/env node
/**
 * 给 ds-bot 的主机端（src/host/roster.js）打两处文本级改动：
 *
 * 补丁 H1（本地 Agent 也用 Bot 的 Agent 预设）：createSession 里原本把本地 Agent
 *   的预设强制成 undefined（= 标准），所以 GUI 建的 Bot 永远跑标准预设。
 *
 * 补丁 H2（恢复会话时别把预设改回标准）：resolveOwnedPreset 同样因为「本地 Agent
 *   从不应用预设」而把 wanted 置空，结果会话一恢复就被拉回默认预设。
 *
 *   node bin/patch-dsbot-host.mjs           # 打补丁（已有的会跳过）
 *   node bin/patch-dsbot-host.mjs --print   # 只看会改什么
 *
 * ds-bot 升级会覆盖源码，升级后重跑一次即可（脚本幂等）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const args = new Set(process.argv.slice(2))
const dryRun = args.has('--print')

const dshHome = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
const file = path.join(dshHome, 'profiles', 'desktop', 'node_modules', 'ds-bot', 'src', 'host', 'roster.js')
if (!fs.existsSync(file)) {
  process.stderr.write(`没找到 ${file}\n`)
  process.exit(1)
}

const count = (text, needle) => text.split(needle).length - 1
const MARK = '/* agent-gui-team：本地 Agent 也吃 Agent 预设 */'

const A = 'const preset = await sessionPreset(local ? undefined : agentPreset !== undefined ? agentPreset : bot?.agentPreset)'
const A2 = `const preset = await sessionPreset(agentPreset !== undefined ? agentPreset : bot?.agentPreset) ${MARK}`

const B = 'const wanted = !local && bot !== undefined && typeof bot.agentPreset === \'string\' && bot.agentPreset !== \'\' ? bot.agentPreset : undefined'
const B2 = `const wanted = bot !== undefined && typeof bot.agentPreset === 'string' && bot.agentPreset !== '' ? bot.agentPreset : undefined ${MARK}`

let text = fs.readFileSync(file, 'utf8')
const steps = []
const todo = []
if (!text.includes(A2)) {
  if (count(text, A) !== 1) {
    process.stderr.write(`锚点不对：createSession 的预设那行出现 ${count(text, A)} 次\n`)
    process.exit(1)
  }
  todo.push('H1')
}
if (!text.includes(B2)) {
  if (count(text, B) !== 1) {
    process.stderr.write(`锚点不对：resolveOwnedPreset 的 wanted 那行出现 ${count(text, B)} 次\n`)
    process.exit(1)
  }
  todo.push('H2')
}

if (dryRun) {
  process.stdout.write(`补丁 H1（本地 Agent 也用预设）：${text.includes(A2) ? '已有' : '会改'}\n`)
  process.stdout.write(`补丁 H2（恢复会话保留预设）：${text.includes(B2) ? '已有' : '会改'}\n`)
  process.exit(0)
}
if (todo.length === 0) {
  process.stdout.write('主机端补丁都已存在，不用重复。\n')
  process.exit(0)
}

if (!text.includes(A2)) text = text.replace(A, A2)
if (!text.includes(B2)) text = text.replace(B, B2)

const backup = `${file}.bak-guiui-${Date.now()}`
fs.copyFileSync(file, backup)
fs.writeFileSync(file, text)
process.stdout.write(`已改写 ${file}\n本次打上：${todo.join('、')}\n备份：${path.basename(backup)}\n`)
process.stdout.write('重启 DSH 后生效。\n')
