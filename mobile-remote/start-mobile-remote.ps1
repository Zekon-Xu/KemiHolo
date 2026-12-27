param(
  [int]$Port = 19541,
  [string]$Pin = "",
  [string]$DeviceName = "",
  [ValidateSet("hub", "agent", "auto")]
  [string]$Role = "hub",
  [string]$HubUrl = "",
  [string]$ClusterToken = "",
  [switch]$AllowNoPin,
  [switch]$NoOpenBrowser
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$serverPath = Join-Path $scriptDir "server.mjs"
$dataDir = Join-Path $scriptDir "data"
$clusterFile = Join-Path $scriptDir ".cluster-env.json"
$sharedClusterFile = Join-Path $env:USERPROFILE ".gemini\kemi-cluster.json"

if (-not (Test-Path $serverPath)) {
  Write-Host "[错误] 未找到 server.mjs: $serverPath" -ForegroundColor Red
  exit 1
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Host ""
  Write-Host "==========================================================" -ForegroundColor Red
  Write-Host "  未检测到 Node.js 运行环境！" -ForegroundColor Red
  Write-Host "  请先前往 https://nodejs.org 下载并安装 Node.js 18+ (推荐 22 LTS)" -ForegroundColor Yellow
  Write-Host "==========================================================" -ForegroundColor Red
  exit 1
}

$nodeMajorRaw = (& node -p "process.versions.node.split('.')[0]" 2>$null)
$nodeMajor = 0
[void][int]::TryParse("$nodeMajorRaw".Trim(), [ref]$nodeMajor)
if ($nodeMajor -lt 18) {
  $nodeFullVer = (& node -v 2>$null)
  Write-Host ""
  Write-Host "[错误] 当前 Node.js 版本过低 ($nodeFullVer)，需要 Node.js 18+ (推荐 22 LTS)。" -ForegroundColor Red
  Write-Host "请前往 https://nodejs.org 升级后重试。" -ForegroundColor Yellow
  exit 1
}

New-Item -ItemType Directory -Force -Path $dataDir | Out-Null

# Migrate legacy root hub-auth.json into data/hub-auth.json if upgrading in-place
$legacyAuthFile = Join-Path $scriptDir "hub-auth.json"
$dataAuthFile = Join-Path $dataDir "hub-auth.json"
if ((Test-Path $legacyAuthFile) -and -not (Test-Path $dataAuthFile)) {
  Copy-Item -Path $legacyAuthFile -Destination $dataAuthFile -Force
}

if ($Role -eq "agent") {
  foreach ($cf in @($sharedClusterFile, $clusterFile)) {
    if (Test-Path $cf) {
      try {
        $cfg = Get-Content -Raw -Encoding UTF8 $cf | ConvertFrom-Json
        if (-not $HubUrl -and $cfg.hubUrl) { $HubUrl = $cfg.hubUrl }
        if (-not $Pin -and $cfg.pin) { $Pin = $cfg.pin }
        if (-not $ClusterToken -and $cfg.clusterToken) { $ClusterToken = $cfg.clusterToken }
      } catch {}
    }
  }
}

$persistedPin = ""
if (Test-Path $dataAuthFile) {
  try {
    $authJson = Get-Content -Raw -Encoding UTF8 $dataAuthFile | ConvertFrom-Json
    if ($authJson.pin) { $persistedPin = "$($authJson.pin)".Trim() }
  } catch {}
}

$env:PORT = "$Port"
$env:HOST = "0.0.0.0"
$env:ROLE = $Role
$env:DATA_DIR = $dataDir
$env:ENABLE_TLS = if ($Role -eq "agent") { "0" } else { "1" }

if ($DeviceName) { $env:DEVICE_NAME = $DeviceName }
elseif (-not $env:DEVICE_NAME) { $env:DEVICE_NAME = [System.Net.Dns]::GetHostName() }
if ($HubUrl) { $env:HUB_URL = $HubUrl }
if ($ClusterToken) { $env:CLUSTER_TOKEN = $ClusterToken }

if ($AllowNoPin) {
  $env:ALLOW_NO_PIN = "1"
  $env:REMOTE_PIN = ""
} elseif ($Pin) {
  $env:REMOTE_PIN = $Pin
} elseif ($persistedPin) {
  $env:REMOTE_PIN = $persistedPin
} elseif (-not $env:REMOTE_PIN -and -not $env:PIN -and $env:ALLOW_NO_PIN -ne "1") {
  $env:REMOTE_PIN = "123456"
}

$activePin = if ($persistedPin) { $persistedPin } elseif ($env:REMOTE_PIN) { $env:REMOTE_PIN } else { $env:PIN }
$scheme = if ($env:ENABLE_TLS -eq "1") { "https" } else { "http" }
$lanIps = @()
try {
  $lanIps = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
    Where-Object { $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -ne 'Loopback' } |
    ForEach-Object { $_.GetIPProperties().UnicastAddresses } |
    Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' -and -not $_.Address.IPAddressToString.StartsWith("169.254.") } |
    ForEach-Object { $_.Address.IPAddressToString } |
    Select-Object -Unique
} catch {}

Write-Host ""
Write-Host "==============================================================" -ForegroundColor Cyan
Write-Host "  KemiHolo WebGL2 3D 全息舞台 & 手机语音多端中枢 (v1.0.0)     " -ForegroundColor Cyan
Write-Host "==============================================================" -ForegroundColor Cyan
Write-Host "  运行模式   : $($Role.ToUpper()) (单端口 HTTPS+HTTP 智能分流)"
Write-Host "  数据目录   : $dataDir"
Write-Host "  本机访问   : ${scheme}://localhost:${Port}" -ForegroundColor Green
foreach ($ip in $lanIps) {
  Write-Host "  手机/局域网: ${scheme}://${ip}:${Port}" -ForegroundColor Green
}
if ($env:HUB_URL) {
  Write-Host "  上报中枢   : $($env:HUB_URL)" -ForegroundColor Yellow
}
if ($activePin) {
  $pinNote = if ($persistedPin) { "已持久化自定义密钥 (data\hub-auth.json)" } else { "默认初始密钥 (可在网页设置或桌面端一键修改)" }
  Write-Host "  访问 PIN   : $activePin  [$pinNote]" -ForegroundColor Magenta
}
Write-Host "--------------------------------------------------------------" -ForegroundColor DarkCyan
Write-Host "  提示: 首次打开自签 HTTPS 请点击「高级 -> 继续前往」以解锁手机麦克风" -ForegroundColor Gray
Write-Host "        在任意电脑 Antigravity 输入 /上线 即可接入此网页中枢！" -ForegroundColor Gray
Write-Host "==============================================================" -ForegroundColor Cyan
Write-Host ""

if ($Role -ne "agent" -and -not $NoOpenBrowser) {
  $targetLocalUrl = "${scheme}://localhost:${Port}"
  $openCmd = "for (`$i=0; `$i -lt 25; `$i++) { Start-Sleep -Milliseconds 250; try { `$c = New-Object System.Net.Sockets.TcpClient('127.0.0.1', $Port); `$c.Close(); Start-Process '$targetLocalUrl'; break } catch {} }"
  Start-Process powershell.exe -WindowStyle Hidden -ArgumentList @("-NoProfile", "-Command", $openCmd) | Out-Null
}

& node $serverPath
$exitCode = $LASTEXITCODE
if ($exitCode -ne 0) {
  Write-Host ""
  Write-Host "[错误] 网页中枢进程异常退出 (退出码: $exitCode)，请检查端口 $Port 是否被占用。" -ForegroundColor Red
  exit $exitCode
}
