import { spawnSync } from 'node:child_process'

/**
 * 把某个 Electron/GUI 窗口恢复出来（仅 Windows）。
 *
 * 为什么需要：Trae 这类 VS Code 系 IDE 的会话列表是虚拟列表。
 * 窗口被最小化时 `document.visibilityState === 'hidden'`，新建任务的页面
 * 一条消息都不挂载 —— 消息其实早就发出去了、模型也答了、积分也扣了，
 * 但 CDP 读 DOM 永远是 0 条 → 只能拿到兜底文案。
 *
 * 默认用 SW_SHOWNOACTIVATE（Windows 常量 4）：恢复窗口尺寸、让它变成 visible，
 * 但**不抢焦点**，用户正在打字的窗口不会被切走。
 * 只有恢复之后仍然读不到（极少见，比如被全屏窗口盖着）才退一步提到前台。
 */
export function showWindow(processName, { activate = false } = {}) {
  if (process.platform !== 'win32' || !processName) return { ok: false, reason: 'unsupported' }
  const name = String(processName).replace(/'/g, "''")
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -Namespace N -Name W -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
'@
$p = Get-Process -Name '${name}' | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { 'nohandle'; exit }
$h = $p.MainWindowHandle
[N.W]::ShowWindow($h, ${activate ? 9 : 4}) | Out-Null
if ('${activate}' -eq 'true') { [N.W]::SetForegroundWindow($h) | Out-Null }
'restored ' + [N.W]::IsIconic($h)
`
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  })
  const out = (r.stdout || '').trim()
  return { ok: out.startsWith('restored'), reason: out }
}

/** 兼容旧名字：老代码调的是 focusWindow（会抢焦点） */
export function focusWindow(processName) {
  const first = showWindow(processName)
  if (first.ok) return true
  return showWindow(processName, { activate: true }).ok
}

/**
 * 查窗口是不是最小化状态。
 * 返回 { ok, iconic }：ok=false 表示没找到窗口句柄（进程没起、或还在启动中）。
 */
export function windowState(processName) {
  if (process.platform !== 'win32' || !processName) return { ok: false, iconic: false }
  const name = String(processName).replace(/'/g, "''")
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -Namespace N -Name W -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
'@
$p = Get-Process -Name '${name}' | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { 'nohandle'; exit }
'state=' + [N.W]::IsIconic($p.MainWindowHandle)
`
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  })
  const out = (r.stdout || '').trim()
  if (!out.startsWith('state=')) return { ok: false, iconic: false }
  return { ok: true, iconic: out === 'state=True' }
}

/**
 * 把窗口缩到任务栏（SW_MINIMIZE = 6），不抢焦点。
 *
 * 用途：这一轮是我们自己把窗口恢复出来发消息的，发完要还回去。
 * 实测带齐 --disable-backgrounding-occluded-windows 等参数的 Electron 应用
 * 最小化后 document.visibilityState 仍是 visible，CDP 输入照样生效，
 * 所以最小化不等于发不出去；真正会被掐断的是"窗口被别的窗口盖住"。
 */
export function minimizeWindow(processName) {
  if (process.platform !== 'win32' || !processName) return { ok: false, reason: 'unsupported' }
  const name = String(processName).replace(/'/g, "''")
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -Namespace N -Name W -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
'@
$p = Get-Process -Name '${name}' | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { 'nohandle'; exit }
[N.W]::ShowWindow($p.MainWindowHandle, 6) | Out-Null
'minimized'
`
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  })
  const out = (r.stdout || '').trim()
  return { ok: out === 'minimized', reason: out }
}
