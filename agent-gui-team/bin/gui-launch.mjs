#!/usr/bin/env node
/**
 * 把某份 GUI 以「带调试端口」的方式拉起来。
 *
 * 为什么需要"先杀掉再起"：Electron 单实例，已经在跑的时候再双击，
 * 新参数会被丢掉，只是把老窗口提到前面 —— 调试端口永远不开。
 * 所以发现进程在、端口却没开，就先退出它，再冷启动带端口。
 *
 *   node bin/gui-launch.mjs                 # 默认 WorkBuddy
 *   node bin/gui-launch.mjs --gui workbuddy-ai
 *   node bin/gui-launch.mjs --check         # 只检查，不启动（不带 --gui 就三份都查）
 */
import { spawn, execFileSync } from 'node:child_process'
import { resolveTarget, GUI_TARGETS, debugArgs } from '../src/drivers/targets.js'

const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}
const checkOnly = argv.includes('--check')

/**
 * 查一个 target 的调试口通不通。
 * 普通 Electron 认 /json/version；走主进程 inspector 的（Marvis）只认 /json/list。
 */
async function portAlive(target) {
  const probe = target.devtools === 'inspect' ? '/json/list' : '/json/version'
  try {
    const res = await fetch(`http://127.0.0.1:${target.port}${probe}`, { signal: AbortSignal.timeout(2500) })
    return res.ok
  } catch { return false }
}

if (checkOnly && !argv.includes('--gui')) {
  let bad = 0
  for (const t of Object.values(GUI_TARGETS)) {
    const ok = await portAlive(t)
    if (!ok) bad += 1
    console.log(`${ok ? '● 通' : '○ 断'}  ${t.name.padEnd(12)} ${t.port}${ok ? '' : `   → node bin/gui-launch.mjs --gui ${t.id}`}`)
  }
  process.exit(bad === 0 ? 0 : 1)
}

const target = resolveTarget(argOf('gui', 'workbuddy'))
const base = `http://127.0.0.1:${target.port}`

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function alive() {
  return portAlive(target)
}

/** 认「这份实例」的进程：带 killBy 的只挑命令行含该片段的，别误杀同名主程序 */
function pidsOf(target) {
  const filter = `Name='${target.process}.exe'`
  const where = target.killBy
    ? `Where-Object { $_.CommandLine -like '*${target.killBy}*' }`
    : 'Where-Object { $true }'
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command',
      `Get-CimInstance Win32_Process -Filter "${filter}" | ${where} | ForEach-Object { $_.ProcessId }`,
    ], { encoding: 'utf8' })
    return out.split(/\s+/).filter(Boolean).map(Number)
  } catch {
    return []
  }
}

function running() {
  if (target.killBy) return pidsOf(target).length > 0
  try {
    const out = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${target.process}.exe`, '/NH'], { encoding: 'utf8' })
    return out.includes(`${target.process}.exe`)
  } catch { return false }
}

function quit() {
  if (!target.killBy) {
    execFileSync('taskkill', ['/F', '/IM', `${target.process}.exe`], { stdio: 'ignore' })
    return
  }
  const pids = pidsOf(target)
  for (const pid of pids) {
    try { execFileSync('taskkill', ['/F', '/PID', String(pid)], { stdio: 'ignore' }) } catch {}
  }
  console.log(`只结束了 ${target.name} 自己的 ${pids.length} 个进程（PID ${pids.join(',')}），没碰主程序。`)
}

if (await alive()) {
  console.log(`${target.name} 已经在 ${target.port} 上开着调试口。`)
  process.exit(0)
}
if (checkOnly) {
  console.log(`${target.name} 没开调试口（${base} 连不上）。运行 node bin/gui-launch.mjs --gui ${target.id}`)
  process.exit(1)
}

if (running()) {
  console.log(`${target.name} 在跑但没带调试口，先退出再冷启动…`)
  quit()
  await sleep(2500)
}

console.log(`启动 ${target.exe} ${[...debugArgs(target), ...(target.args ?? [])].join(' ')}${target.env ? `（env ${Object.keys(target.env).join(',')}）` : ''}`)
spawn(target.exe, [...debugArgs(target), ...(target.args ?? [])], {
  detached: true,
  stdio: 'ignore',
  env: { ...process.env, ...(target.env ?? {}) },
}).unref()

for (let i = 0; i < 60; i += 1) {
  await sleep(1000)
  if (await alive()) {
    console.log(`${target.name} 就绪：${base}/json/list`)
    process.exit(0)
  }
}
console.log(`${target.name} 起了但调试口没开（60 秒超时）。是不是被别的实例占着了？`)
process.exit(1)
