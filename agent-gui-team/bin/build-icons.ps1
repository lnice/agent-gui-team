# 从各 GUI 自己的安装目录里抠图标，生成 agent-team/icons/<id>.png
#
# 顺序：优先用安装目录里自带的高分 png（ZCode/妙手/Qoder/WorkBuddy/千问都有）
#       → 没有就找 .ico（StepCode 的 tray.ico、千问的 window-icon.ico）
#       → 再没有就从 exe 里抽（Trae 系）
# 输出统一 128x128 PNG（等比缩放 + 居中透明补边），给 ds-bot 的「Agent GUI」列表用。
#
#   pwsh -File bin/build-icons.ps1
#   pwsh -File bin/build-icons.ps1 -Force   # 强制重抠

param([switch]$Force)

Add-Type -AssemblyName System.Drawing

$root = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME '.dsh' }
$outDir = Join-Path $root 'agent-team\icons'
$null = New-Item -ItemType Directory -Force -Path $outDir

# id → 候选（先 png，再 ico），最后兜底 exe
$targets = @(
  @{ id = 'workbuddy';    exe = 'C:\Program Files\WorkBuddy\WorkBuddy.exe'; png = @('C:\Program Files\WorkBuddy\Assets\Square150x150Logo.scale-150.png', 'C:\Program Files\WorkBuddy\Assets\Square150x150Logo.png') }
  @{ id = 'workbuddy-ai'; exe = 'C:\Program Files\WorkBuddyAI\WorkBuddyAI.exe'; png = @('C:\Program Files\WorkBuddyAI\Assets\Square150x150Logo.scale-150.png', 'C:\Program Files\WorkBuddyAI\Assets\Square150x150Logo.png') }
  @{ id = 'trae';         exe = 'C:\Users\99342\AppData\Local\Programs\Trae CN\Trae CN.exe'; png = @() }
  @{ id = 'trae-intl';    exe = 'C:\Users\99342\AppData\Local\Programs\Trae\Trae.exe'; png = @() }
  @{ id = 'qoder';        exe = 'C:\Users\99342\AppData\Local\Programs\Qoder CN\Qoder CN.exe'; png = @(); glob = 'C:\Users\99342\AppData\Local\Programs\Qoder CN\.qoder-versions\*\resources\application-icons\qoder-light-windows.png' }
  @{ id = 'zcode';        exe = 'C:\Program Files\ZCode\ZCode.exe'; png = @('C:\Program Files\ZCode\resources\icon.png', 'C:\Program Files\ZCode\resources\icon_windows.png') }
  @{ id = 'miaoshou';     exe = 'C:\Users\99342\AppData\Local\妙手\妙手.exe'; png = @('C:\Users\99342\AppData\Local\妙手\resources\icon.png') }
  @{ id = 'stepcode';     exe = 'C:\Program Files\StepCode\StepCode.exe'; ico = @('C:\Program Files\StepCode\resources\tray.ico'); png = @() }
  @{ id = 'qwenwork';     exe = 'C:\Program Files\QwenWorkCN\2.4.4-26120201\QwenWorkCN.exe'; ico = @('C:\Program Files\QwenWorkCN\2.4.4-26120201\resources\window-icon.ico'); png = @('C:\Program Files\QwenWorkCN\2.4.4-26120201\resources\tray-icon.png') }
  @{ id = 'loomy';       exe = 'C:\Program Files\Loomy\Loomy.exe'; ico = @('C:\Program Files\Loomy\resources\app\resources\icons\loomy.ico'); png = @('C:\Program Files\Loomy\resources\app\resources\icons\loomy-macos.png', 'C:\Program Files\Loomy\resources\app\resources\browser\extension\icons\icon-128.png') }
  @{ id = 'raccoon';     exe = 'C:\Program Files\@raccoonoffice-desktop\商汤小浣熊.exe'; ico = @('C:\Program Files\@raccoonoffice-desktop\uninstallerIcon.ico'); png = @('C:\Program Files\@raccoonoffice-desktop\resources\assets\icon.png') }
  @{ id = 'qianwengo';   exe = 'C:\Program Files\QianwenApp\qianwen.exe'; ico = @('C:\Program Files\QianwenApp\5.4.0.318\qianwen.ico'); png = @() }
  @{ id = 'minimax';   exe = 'C:\Users\99342\AppData\Local\Programs\MiniMax Code\MiniMax Code.exe'; ico = @('C:\Users\99342\AppData\Local\Programs\MiniMax Code\uninstallerIcon.ico'); png = @() }
  # OrcaTerm 安装目录里只有 exe，没有 png/ico，只能从 exe 抽
  @{ id = 'orca';      exe = 'C:\Users\99342\AppData\Local\OrcaTerm\OrcaTerm.exe'; png = @() }
  # 豆包工作：app 目录里只有安装资源，没有产品图标，也从主 exe 抽
  @{ id = 'doubao';    exe = 'C:\Users\99342\AppData\Local\Doubao\Application\Doubao.exe'; png = @() }
  # Marvis 的安装目录自带产品图标（icons\icon.png），不用从 exe 抽
  @{ id = 'marvis';    exe = 'C:\Program Files\Tencent\Marvis\Application\1.60.3700.78\Marvis.exe'; ico = @('C:\Program Files\Tencent\Marvis\Application\1.60.3700.78\resources\icons\logo.ico'); png = @('C:\Program Files\Tencent\Marvis\Application\1.60.3700.78\resources\icons\icon.png', 'C:\Program Files\Tencent\Marvis\Application\1.60.3700.78\resources\icons\MAC-2x.png') }
)

function Convert-ToPng {
  param([System.Drawing.Bitmap]$Bmp, [string]$Dest, [int]$Size = 128)
  $canvas = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($canvas)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)
  $scale = [Math]::Min($Size / $Bmp.Width, $Size / $Bmp.Height)
  $w = [int]($Bmp.Width * $scale); $h = [int]($Bmp.Height * $scale)
  $g.DrawImage($Bmp, [int](($Size - $w) / 2), [int](($Size - $h) / 2), $w, $h)
  $g.Dispose()
  $canvas.Save($Dest, [System.Drawing.Imaging.ImageFormat]::Png)
  $canvas.Dispose()
}

# 从 exe 里抽最大那张图标（ExtractAssociatedIcon 只有 32x32，放大就糊）
if (-not ('IconExtract' -as [type])) {
  Add-Type -Namespace IconExtract -Name Native -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Auto)]
public static extern uint PrivateExtractIcons(string lpszFile, int nIconIndex, int cxIcon, int cyIcon, System.IntPtr[] phicon, uint[] piconid, uint nIcons, uint flags);
[System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)]
public static extern bool DestroyIcon(System.IntPtr hIcon);
'@
}

function Get-ExeIcon([string]$Exe, [int]$Size = 256) {
  $handles = New-Object System.IntPtr[] 1
  $ids = New-Object uint32[] 1
  $n = [IconExtract.Native]::PrivateExtractIcons($Exe, 0, $Size, $Size, $handles, $ids, 1, 0)
  if ($n -eq 0 -or $handles[0] -eq [IntPtr]::Zero) { return $null }
  $bmp = [System.Drawing.Icon]::FromHandle($handles[0]).ToBitmap()
  [IconExtract.Native]::DestroyIcon($handles[0]) | Out-Null
  return $bmp
}

foreach ($t in $targets) {
  $dest = Join-Path $outDir "$($t.id).png"
  if ((Test-Path $dest) -and -not $Force) { "跳过 $($t.id)（已有）"; continue }

  $src = $null
  foreach ($p in @($t.png)) { if ($p -and (Test-Path $p)) { $src = $p; break } }
  if (-not $src -and $t.glob) {
    $src = Get-ChildItem $t.glob -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName
  }
  $ico = $null
  foreach ($p in @($t.ico)) { if ($p -and (Test-Path $p)) { $ico = $p; break } }

  try {
    if ($src) {
      $bmp = [System.Drawing.Bitmap]::FromFile($src)
      Convert-ToPng $bmp $dest
      $bmp.Dispose()
      "✔ $($t.id) ← $src"
    } elseif ($ico) {
      $icon = New-Object System.Drawing.Icon($ico, 256, 256)
      $bmp = $icon.ToBitmap()
      Convert-ToPng $bmp $dest
      $bmp.Dispose(); $icon.Dispose()
      "✔ $($t.id) ← $ico"
    } elseif ($t.exe -and (Test-Path $t.exe)) {
      $bmp = Get-ExeIcon $t.exe 256
      if ($bmp) {
        Convert-ToPng $bmp $dest
        $bmp.Dispose()
        "✔ $($t.id) ← exe 图标（256px，$($t.exe)）"
      } else {
        $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($t.exe)
        $bmp = $icon.ToBitmap()
        Convert-ToPng $bmp $dest
        $bmp.Dispose(); $icon.Dispose()
        "✔ $($t.id) ← exe 图标（32px 兜底）"
      }
    } else {
      "✘ $($t.id)：找不到图标来源，exe 也不在"
    }
  } catch {
    "✘ $($t.id)：$($_.Exception.Message)"
  }
}

"输出目录：$outDir"

