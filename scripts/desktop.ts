import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { deployDesktop } from './desktop-deploy.ts'

function run(command: string, args: string[], timeout = 600_000): void {
  const result = spawnSync(command, args, { stdio: 'inherit', timeout, env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } })
  if (result.status !== 0) throw new Error(`${command} failed: ${result.error?.message ?? result.status}`)
}

const args = process.argv.slice(2)
if (args.length > 1 || args[0] !== undefined && args[0] !== '--replace') throw new Error('Usage: npm run desktop -- [--replace]')
if (!process.env.npm_execpath) throw new Error('Use npm run desktop')
run(process.execPath, [process.env.npm_execpath, 'run', 'desktop:build', '--', 'win32', 'x64'])
const windows = process.platform === 'win32'
const target = windows ? 'C:\\Berry' : '/mnt/c/Berry'
if (!windows && !existsSync('/mnt/c')) throw new Error('Windows deployment needs the C: drive mounted at /mnt/c')
// Stop only the distribution being replaced. Other Berry installs and their
// data are outside this command's scope.
run(windows ? 'powershell.exe' : '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
  ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; $owned=@(Get-Process | Where-Object { $_.Path -like 'C:\\Berry\\*' }); foreach($p in $owned) { try { Stop-Process -Id $p.Id -Force -ErrorAction Stop } catch { if (Get-Process -Id $p.Id -ErrorAction SilentlyContinue) { throw } }; $p.WaitForExit(10000) | Out-Null }; if (@(Get-Process | Where-Object { $_.Path -like 'C:\\Berry\\*' }).Count) { throw 'Berry is still running' }"], 30_000)
const count = deployDesktop('clients/desktop/release/win-unpacked', target, args[0] === '--replace')
console.log(`Deployed ${count} distribution files to ${target}`)
