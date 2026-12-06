import { spawnSync } from 'node:child_process'

/**
 * 把某个 Electron/GUI 窗口恢复并提到前台（仅 Windows）。
 *
 * 为什么需要：Trae 这类 VS Code 系 IDE 的会话列表是虚拟列表，
 * 窗口被最小化/遮挡时 `document.visibilityState === 'hidden'`，
 * 消息虽然真的发出去了、模型也真的答了，但列表不渲染，
 * CDP 读 DOM 永远是 0 条 → 只能拿到兜底文案。
 * 所以投递前先把窗口亮出来。
 */
export function focusWindow(processName) {
  if (process.platform !== 'win32' || !processName) return false
  const name = String(processName).replace(/'/g, "''")
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -Namespace N -Name W -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
'@
$p = Get-Process -Name '${name}' | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if ($p) {
  $h = $p.MainWindowHandle
  if ([N.W]::IsIconic($h)) { [N.W]::ShowWindow($h, 9) | Out-Null }
  [N.W]::ShowWindow($h, 5) | Out-Null
  [N.W]::SetForegroundWindow($h) | Out-Null
  'ok'
} else { 'nohandle' }
`
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  })
  return (r.stdout || '').includes('ok')
}
