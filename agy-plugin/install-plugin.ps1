[CmdletBinding()]
param(
    [switch]$Uninstall,
    [switch]$GoOnline,
    [string]$TargetDir = (Join-Path $env:USERPROFILE ".gemini\config\plugins\kemi-holo-bridge")
)

$ErrorActionPreference = "Stop"

$SourceDir = Join-Path $PSScriptRoot "kemi-holo-bridge"

if ($Uninstall) {
    if (Test-Path -LiteralPath $TargetDir) {
        Remove-Item -LiteralPath $TargetDir -Recurse -Force
        Write-Host "[全息桥接] 已从以下路径卸载插件: $TargetDir"
    } else {
        Write-Host "[全息桥接] 未检测到已安装插件: $TargetDir"
    }
    exit 0
}

if (-not (Test-Path -LiteralPath $SourceDir)) {
    Write-Error "[全息桥接] 未找到插件源目录: $SourceDir"
    exit 1
}

$ParentDir = Split-Path -Parent $TargetDir
if (-not (Test-Path -LiteralPath $ParentDir)) {
    New-Item -ItemType Directory -Path $ParentDir -Force | Out-Null
}

if (-not (Test-Path -LiteralPath $TargetDir)) {
    New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
}

# 清理旧版英文技能目录，避免出现重复斜杠命令
$LegacySkillDir = Join-Path $TargetDir "skills\agy-online"
if (Test-Path -LiteralPath $LegacySkillDir) {
    Remove-Item -LiteralPath $LegacySkillDir -Recurse -Force
}

Copy-Item -Path (Join-Path $SourceDir "*") -Destination $TargetDir -Recurse -Force

$RequiredFiles = @(
    "plugin.json",
    "hooks.json",
    "mcp_config.json",
    "assets\logo.svg",
    "hooks\push-event.mjs",
    "mcp\server.mjs",
    "skills\上线\SKILL.md",
    "skills\上线\scripts\cluster-config.json",
    "skills\上线\scripts\go-online.mjs",
    "skills\上线\scripts\server.mjs"
)

foreach ($rel in $RequiredFiles) {
    $full = Join-Path $TargetDir $rel
    if (-not (Test-Path -LiteralPath $full)) {
        Write-Error "[全息桥接] 安装校验失败，缺少文件: $full"
        exit 1
    }
}

Write-Host "[全息桥接] 已成功安装「全息桌宠与语音中枢桥接」(kemi-holo-bridge v2.3 纯中文版) 至: $TargetDir"
Write-Host "[全息桥接] 纯中文斜杠命令 '/上线'、双目标生命周期钩子与 MCP 工具集已就绪。"
Write-Host "[全息桥接] 可在 KemiHolo 控制台或 ~/.gemini/kemi-cluster.json 中配置远端中枢地址与自定义 PIN（默认 PIN: 123456）。"

if ($GoOnline) {
    $GoOnlineScript = Join-Path $TargetDir "skills\上线\scripts\go-online.mjs"
    & node $GoOnlineScript
}

exit 0
