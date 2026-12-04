#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Build the "throw it at a DSH agent" package for dsh-skill-scope.

Output (no version in the name, by request):

    D:\\DSH-DongXi\\skill使用范围控制器（对dsh开发，支持热更新，扔进具有完全权限的dsh对话框即可装载 By Eutha）.zip

Contents:

    AGENT-PROMPT.txt   instructions a DSH agent can follow unattended
    install.ps1        deterministic installer (also uninstalls)
    README.md          human-facing note
    plugin/            the payload, exactly what the updater downloads
"""

from __future__ import annotations

import shutil
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = Path("D:/DSH-DongXi")
NAME = "skill使用范围控制器（对dsh开发，支持热更新，扔进具有完全权限的dsh对话框即可装载 By Eutha）"
PAYLOAD = ["package.json", "cordis.patch.yml", "lib", "README.md", "LICENSE", "version.json"]

AGENT_PROMPT = """# 给 DSH Agent 的安装说明

你要在一台 Windows 机器上安装一个 DeepSeek Harness（DSH）插件：**skill使用范围控制器**（dsh-skill-scope）。
它按工作区/会话隐藏 DSH 技能，不移动、不删除任何技能文件。

## 第 0 步：先读，不要猜

1. 确认本机装了 DSH：存在 `%USERPROFILE%\\.dsh`；若同时存在 `%DSH_HOME%` 环境变量，以它为准。
2. 列出 `%DSH_HOME%\\profiles\\` 下的目录，找到用户实际在用的 profile（常见为 `desktop`）。
   只有一个就用它；多于一个且无法判断时，停下来问用户，不要随便选。

## 第 1 步：安装

在具有完全权限的 PowerShell 里运行本包内的：

    powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -Profile <第 0 步得到的 profile 名>

脚本会：把 `plugin/` 复制到 `%DSH_HOME%\\plugins\\dsh-skill-scope`，在 profile 的
`node_modules` 里建一个指向它的 junction，并把 `dsh-skill-scope` 写进该 profile 的
`dsh.profile.bundles`。重复运行是安全的（幂等）。

先跑一次 `-DryRun` 看它打算做什么，确认无误再真装。

## 第 2 步：让用户重启

插件是 DSH 启动时装载的，**必须重启 DSH 才生效**。不要尝试热加载。

重启后验收：

1. 左侧工作区列表里右键任一个工作区，菜单里应出现「管理技能使用情况」。
2. 点开应看到一个带搜索框的技能列表，底部有版本号与「检查更新」。
3. 勾掉任一个技能 → 关闭 → 该技能的说明会从模型目录里消失（下一次请求生效）。

## 第 3 步：报告

向用户报告：profile 名、安装路径、是否新建 junction、是否写入 bundles、以及
「请重启 DSH」。如果任何一步失败，原样贴出报错，不要自行改写用户的配置。

## 卸载

    powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -Profile <profile> -Uninstall

技能文件从未被修改，所以卸载没有残留；配置在 `%USERPROFILE%\\.dsh\\skill-scope\\config.json`。
"""

README = """# skill使用范围控制器 · dsh-skill-scope

按工作区/会话隐藏 DSH 技能，不移动、不改写、不删除任何技能文件。

- **装**：右键 `install.ps1` → 用 PowerShell 运行，或按 `AGENT-PROMPT.txt` 让 DSH Agent 装。
- **用**：工作区右键 →「管理技能使用情况」。
- **更新**：面板底部「检查更新」；只有点了才联网。
- **卸载**：`install.ps1 -Uninstall`。

By Eutha & 大肥鱼施工队
"""

INSTALL_PS1 = r"""# dsh-skill-scope installer (idempotent)
#   install.ps1 [-Profile desktop] [-DryRun] [-Uninstall]
param(
  [string]$Profile = 'desktop',
  [switch]$DryRun,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$pluginName = 'dsh-skill-scope'

function Say($message) { Write-Host $message }

$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
if (-not (Test-Path -LiteralPath $dshHome)) {
  Write-Error "找不到 DSH 数据目录：$dshHome。请先安装并运行一次 DeepSeek Harness。"
  exit 1
}

$profilesDir = Join-Path $dshHome 'profiles'
if (-not (Test-Path -LiteralPath $profilesDir)) {
  Write-Error "找不到 profiles 目录：$profilesDir"
  exit 1
}

if ($Profile -eq '') {
  $candidates = @(Get-ChildItem -LiteralPath $profilesDir -Directory)
  if ($candidates.Count -eq 1) { $Profile = $candidates[0].Name }
  else { Write-Error "存在多个 profile，请用 -Profile 指定：$($candidates.Name -join ', ')"; exit 1 }
}

$profileDir = Join-Path $profilesDir $Profile
$manifestPath = Join-Path $profileDir 'package.json'
if (-not (Test-Path -LiteralPath $manifestPath)) {
  Write-Error "profile 里没有 package.json：$manifestPath"
  exit 1
}

$stableDir = Join-Path (Join-Path $dshHome 'plugins') $pluginName
$moduleDir = Join-Path (Join-Path $profileDir 'node_modules') $pluginName
$sourceDir = Join-Path $PSScriptRoot 'plugin'

Say "DSH 目录：$dshHome"
Say "profile：$Profile"
Say "插件目录：$stableDir"

# --- read profile manifest -------------------------------------------------
$raw = [System.IO.File]::ReadAllText($manifestPath)
$manifest = $raw | ConvertFrom-Json
if ($null -eq $manifest.dsh -or $null -eq $manifest.dsh.profile) {
  Write-Error "profile 的 package.json 缺少 dsh.profile，可能不是 DSH profile。"
  exit 1
}
$bundles = @()
if ($null -ne $manifest.dsh.profile.bundles) { $bundles = @($manifest.dsh.profile.bundles) }

if ($Uninstall) {
  if ($DryRun) { Say "[dry-run] 将删除 $moduleDir 并从 bundles 移除 $pluginName"; exit 0 }
  if (Test-Path -LiteralPath $moduleDir) { Remove-Item -LiteralPath $moduleDir -Recurse -Force }
  if (Test-Path -LiteralPath $stableDir) { Remove-Item -LiteralPath $stableDir -Recurse -Force }
  $kept = @($bundles | Where-Object { $_ -ne $pluginName })
  $manifest.dsh.profile.bundles = $kept
  $json = $manifest | ConvertTo-Json -Depth 40
  [System.IO.File]::WriteAllText($manifestPath, $json, (New-Object System.Text.UTF8Encoding($false)))
  Say "√ 已卸载。配置保留在 $dshHome\skill-scope\config.json（可手动删除）。"
  Say "请重启 DSH。"
  exit 0
}

if (-not (Test-Path -LiteralPath $sourceDir)) {
  Write-Error "安装包不完整：缺少 plugin 目录（$sourceDir）"
  exit 1
}

if ($DryRun) {
  Say "[dry-run] 复制 $sourceDir → $stableDir"
  Say "[dry-run] 建立 junction $moduleDir → $stableDir"
  Say "[dry-run] 把 $pluginName 写入 dsh.profile.bundles"
  exit 0
}

# --- copy payload ----------------------------------------------------------
New-Item -ItemType Directory -Path $stableDir -Force | Out-Null
Copy-Item -Path (Join-Path $sourceDir '*') -Destination $stableDir -Recurse -Force
if (-not (Test-Path -LiteralPath (Join-Path $stableDir 'package.json'))) {
  Write-Error "复制后仍找不到 package.json，安装失败。"
  exit 1
}
Say "√ 文件已复制"

# --- link into the profile -------------------------------------------------
New-Item -ItemType Directory -Path (Split-Path -Parent $moduleDir) -Force | Out-Null
if (Test-Path -LiteralPath $moduleDir) { Remove-Item -LiteralPath $moduleDir -Recurse -Force }
try {
  New-Item -ItemType Junction -Path $moduleDir -Target $stableDir | Out-Null
  Say "√ 已建立 junction：$moduleDir"
} catch {
  Copy-Item -Path (Join-Path $stableDir '*') -Destination $moduleDir -Recurse -Force
  Say "√ junction 不可用，已改为直接复制"
}

# --- register the bundle ---------------------------------------------------
if ($bundles -contains $pluginName) {
  Say "√ bundles 里已有 $pluginName"
} else {
  $manifest.dsh.profile.bundles = @($bundles + $pluginName)
  $json = $manifest | ConvertTo-Json -Depth 40
  [System.IO.File]::WriteAllText($manifestPath, $json, (New-Object System.Text.UTF8Encoding($false)))
  Say "√ 已写入 dsh.profile.bundles"
}

Say ""
Say "安装完成。请重启 DSH 使插件生效，然后工作区右键 →「管理技能使用情况」。"
"""


def main() -> None:
    version = ""
    for line in (ROOT / "package.json").read_text(encoding="utf-8").splitlines():
        if '"version"' in line:
            version = line.split('"')[3]
            break

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    archive = OUT_DIR / f"{NAME}.zip"
    if archive.exists():
        archive.unlink()

    staging = OUT_DIR / "_pack_tmp"
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(parents=True)

    (staging / "AGENT-PROMPT.txt").write_text(AGENT_PROMPT, encoding="utf-8", newline="\r\n")
    (staging / "README.md").write_text(README, encoding="utf-8", newline="\r\n")
    (staging / "install.ps1").write_text("\ufeff" + INSTALL_PS1.replace("\n", "\r\n"), encoding="utf-8")

    plugin = staging / "plugin"
    plugin.mkdir()
    for entry in PAYLOAD:
        source = ROOT / entry
        if source.is_file():
            shutil.copy2(source, plugin / entry)
            continue
        for path in sorted(source.rglob("*")):
            if not path.is_file() or "__pycache__" in path.parts:
                continue
            target = plugin / path.relative_to(ROOT)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, target)

    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
        for path in sorted(staging.rglob("*")):
            if path.is_file():
                bundle.write(path, path.relative_to(staging).as_posix())

    shutil.rmtree(staging)
    print(f"{archive} ({archive.stat().st_size} bytes, plugin {version})")


if __name__ == "__main__":
    sys.exit(main())
