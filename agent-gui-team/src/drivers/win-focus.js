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
if ([N.W]::IsIconic($h)) { [N.W]::ShowWindow($h, ${activate ? 9 : 4}) | Out-Null }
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
