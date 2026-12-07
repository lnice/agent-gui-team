/**
 * 对话前把 GUI 拉起来。
 *
 * 背景：ds-bot 挂载本地 Agent 时只做 initialize 握手，不需要 GUI 在场；真正要投递时才
 * 需要窗口带调试口。所以"没启动 GUI → 创建 Bot 就报错"是启动探测太严导致的。
 * 这里把这一步改成"用的时候再拉"：
 *   - 端口通            → 什么都不做
 *   - GUI 没在运行      → spawn（带 debugArgs），等端口就绪
 *   - 在运行但没调试口  → 不杀（会丢用户未保存的东西），抛一条可操作的提示
 *
 * 只在 ask 前调用。登录状态、模型清单这些"列一下"的场景不触发启动，避免一次弹 16 个窗口。
 */
import { spawn, execFileSync } from 'node:child_process'
import { debugArgs, resolveTarget } from './targets.js'
import { showWindow, minimizeWindow } from './win-focus.js'

const sleep = ms => new Promise(r => setTimeout(r, ms))

/** 默认把拉起来的 GUI 缩到任务栏；AGENT_GUI_BACKGROUND=0 可以关掉 */
const backgroundPreferred = (t) => t.background !== false && process.env.AGENT_GUI_BACKGROUND !== '0'

/**
 * 窗口就位。
 * 后台模式：缩到任务栏 —— 用户桌面上不弹窗。实测带齐 disable 参数的 Electron
 * 应用最小化后 visibilityState 仍是 visible，CDP 照样能点能输入；真被掐断的
 * 情况（窗口被别的窗口盖住变成 hidden）由各驱动的 ensureVisible 兜底恢复。
 * 窗口句柄刚启动时可能还没建好，所以重试几次，实在不行退回"显示但不抢焦点"。
 */
async function settleWindow(processName, { background }) {
  if (!background) return showWindow(processName)
  for (let i = 0; i < 10; i += 1) {
    if (minimizeWindow(processName).ok) return { ok: true, reason: 'minimized' }
    await sleep(400)
  }
  return showWindow(processName)
}

/** 调试口是否在监听（1.2s 内连不上就算没有） */
export async function portReady(port, timeoutMs = 1_200) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) })
    return res.ok
  } catch {
    return false
  }
}

/** 进程是否在跑。Electron 的映像名带不带 `-app` 后缀都可能，两个都认 */
function processRunning(processName) {
  if (!processName || process.platform !== 'win32') return false
  const names = [...new Set([processName, processName.replace(/-app$/i, '')])].map(n => `${n}.exe`.toLowerCase())
  try {
    const out = execFileSync('tasklist', ['/NH'], { encoding: 'utf8', timeout: 5_000, windowsHide: true }).toLowerCase()
    return names.some(n => out.includes(n))
  } catch {
    return false
  }
}

// 同一个 target 只允许有一次启动在飞：两个请求同时发现"没开"会各 spawn 一次
const inflight = new Map()

/**
 * 确保这份 GUI 的调试口可用。
 * @returns {Promise<{started:boolean}>}
 */
export async function ensureRunning(targetInput, { log = () => {}, signal, waitMs = 40_000 } = {}) {
  const t = resolveTarget(targetInput)
  if (await portReady(t.port)) return { started: false }
  if (signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' })

  const key = t.id
  if (inflight.has(key)) return inflight.get(key)

  const job = (async () => {
    if (processRunning(t.process)) {
      throw Object.assign(new Error(
        `${t.name} 已经开着，但没带调试口（127.0.0.1:${t.port} 没监听）。`
        + `请先关掉 ${t.name} 再发这一条，我会自动把它拉起来；`
        + `或者手动跑 node bin/gui-launch.mjs --gui ${t.id}（会重启它）。`,
      ), { code: -32000, kind: 'GUI_NO_DEBUG_PORT' })
    }

    log(`连不上 ${t.name}（${t.port}），自动启动：${t.exe}`)
    const argv = [...debugArgs(t), ...(t.args ?? [])]
    // Windows 上直接 CreateProcess 启动某些装在 Program Files 里的 Electron 应用
    // （实测 Marvis）会被安全软件/执行策略拦成 EACCES，而同一条命令经 cmd 的 start
    // 走 ShellExecute 就能起来。所以统一走 shell；其它平台保持直连。
    const child = process.platform === 'win32'
      ? spawn(
        process.env.ComSpec || 'cmd.exe',
        ['/c', 'start', '""', t.exe, ...argv],
        { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ...(t.env ?? {}) } },
      )
      : spawn(t.exe, argv, {
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, ...(t.env ?? {}) },
      })
    let spawnError = null
    child.on('error', (error) => { spawnError = error })
    child.unref()

    const deadline = Date.now() + waitMs
    while (Date.now() < deadline) {
      if (spawnError) {
        throw Object.assign(new Error(
          `${t.name} 启动失败：${spawnError.message}。`
          + `常见原因：需要管理员权限、路径不存在（${t.exe}）、被杀软拦截。`,
        ), { code: -32000, kind: 'GUI_LAUNCH_FAILED' })
      }
      if (signal?.aborted) throw Object.assign(new Error('已取消'), { code: 'ABORTED' })
      if (await portReady(t.port)) {
        // 刚起来的窗口先摆好：后台模式下缩到任务栏，别在用户桌面上弹一个窗口。
        // 万一缩不下去（句柄还没建好），退化成"显示但不抢焦点"，至少点得到。
        const placed = await settleWindow(t.process, { background: backgroundPreferred(t) })
        log(`${t.name} 已就绪（127.0.0.1:${t.port}，窗口 ${placed.reason ?? 'shown'}）`)
        return { started: true }
      }
      await sleep(500)
    }
    throw Object.assign(new Error(
      `${t.name} 启动了，但 ${Math.round(waitMs / 1000)} 秒内调试口没起来。`
      + `可能是安装路径变了（${t.exe}）或者被安全软件拦住了。`,
    ), { code: -32000, kind: 'GUI_LAUNCH_TIMEOUT' })
  })().finally(() => { inflight.delete(key) })

  inflight.set(key, job)
  return job
}
