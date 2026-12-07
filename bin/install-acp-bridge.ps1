# Installs the Agent Handoff Native ACP Bridge into C:\Users\Onder\.local\bin\agy.cmd
# Backs up the original agy.cmd to agy.cmd.bak so uninstall-acp-bridge.ps1 can restore it anytime.
$ErrorActionPreference = "Stop"

$agyCmd = Join-Path $env:USERPROFILE ".local\bin\agy.cmd"
$agyBak = Join-Path $env:USERPROFILE ".local\bin\agy.cmd.bak"
$bridgeScript = (Resolve-Path (Join-Path $PSScriptRoot "handoff-acp.mjs")).Path

if (-not (Test-Path $agyCmd)) {
  throw "Could not find $agyCmd"
}
if (-not (Test-Path $agyBak)) {
  Copy-Item $agyCmd $agyBak
  Write-Output "Backed up original shim to $agyBak"
}

$shim = @"
@echo off
if "%~1"=="acp" (
  node "$bridgeScript" %*
  exit /b %ERRORLEVEL%
)
"C:\Users\Onder\.local\bin\agy-standalone\agy.exe" %*
"@

Set-Content -Path $agyCmd -Value $shim -Encoding ASCII
Write-Output "Installed Agent Handoff Native ACP Bridge into $agyCmd"
Write-Output "Bridge script: $bridgeScript"
Write-Output "Open a new Antigravity chat in Orca to see Codex & DeepSeek models directly in the native model dropdown!"
