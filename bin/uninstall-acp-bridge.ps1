# Restores the original C:\Users\Onder\.local\bin\agy.cmd from backup.
$ErrorActionPreference = "Stop"

$agyCmd = Join-Path $env:USERPROFILE ".local\bin\agy.cmd"
$agyBak = Join-Path $env:USERPROFILE ".local\bin\agy.cmd.bak"

if (Test-Path $agyBak) {
  Copy-Item $agyBak $agyCmd -Force
  Remove-Item $agyBak -Force
  Write-Output "Restored original $agyCmd from backup."
} else {
  $agyExe = Join-Path $env:USERPROFILE ".local\bin\agy-standalone\agy.exe"
  $defaultShim = @"
@echo off
"$agyExe" %*
"@
  Set-Content -Path $agyCmd -Value $defaultShim -Encoding ASCII
  Write-Output "Reset $agyCmd to default agy.exe shim."
}
