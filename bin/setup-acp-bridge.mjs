#!/usr/bin/env node
// Installs or uninstalls the Agent Handoff Native ACP Bridge into %USERPROFILE%\.local\bin\agy.cmd
// Usage:
//   node bin/setup-acp-bridge.mjs install
//   node bin/setup-acp-bridge.mjs uninstall
import { copyFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const bridgeScript = resolve(join(__dirname, 'handoff-acp.mjs'))
const home = process.env.USERPROFILE || process.env.HOME || ''
const agyCmd = join(home, '.local', 'bin', 'agy.cmd')
const agyBak = join(home, '.local', 'bin', 'agy.cmd.bak')
const realAgyExe = join(home, '.local', 'bin', 'agy-standalone', 'agy.exe')

const mode = process.argv[2] || 'install'

if (mode === 'uninstall') {
  if (existsSync(agyBak)) {
    copyFileSync(agyBak, agyCmd)
    unlinkSync(agyBak)
    console.log(`Restored original ${agyCmd} from backup.`)
  } else {
    writeFileSync(agyCmd, `@echo off\r\n"${realAgyExe}" %*\r\n`, 'ascii')
    console.log(`Reset ${agyCmd} to default agy.exe shim.`)
  }
  process.exit(0)
}

if (!existsSync(agyCmd)) {
  console.error(`Could not find ${agyCmd}`)
  process.exit(1)
}
if (!existsSync(agyBak)) {
  copyFileSync(agyCmd, agyBak)
  console.log(`Backed up original shim to ${agyBak}`)
}

const nodeExe = process.execPath
const shim = [
  '@echo off',
  'if /I "%~1"=="acp" (',
  `  "${nodeExe}" "${bridgeScript}" %*`,
  '  exit /b %ERRORLEVEL%',
  ')',
  `"${realAgyExe}" %*`,
  ''
].join('\r\n')

writeFileSync(agyCmd, shim, 'ascii')
console.log(`Installed Agent Handoff Native ACP Bridge into ${agyCmd}`)
console.log(`Node: ${nodeExe}`)
console.log(`Bridge: ${bridgeScript}`)
console.log('Current agy.cmd:\n' + readFileSync(agyCmd, 'ascii'))
