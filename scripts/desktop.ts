import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {resolve, join} from 'node:path'
import {inspectDesktop} from './desktop-deploy.ts'

function run(command: string, args: string[], timeout = 600_000): void {
  const result = spawnSync(command, args, { stdio: 'inherit', timeout, env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } })
  if (result.status !== 0) throw new Error(`${command} failed: ${result.error?.message ?? result.status}`)
}

const args = process.argv.slice(2)
if (args.length && (args.length !== 2 || args[0] !== '--source')) throw new Error('Usage: npm run desktop -- [--source <verified-distribution>]')
if (!process.env.npm_execpath) throw new Error('Use npm run desktop')
if (!args.length) run(process.execPath, [process.env.npm_execpath, 'run', 'desktop:build', '--', 'win32', 'x64'])
const source = resolve(args[1] ?? 'clients/desktop/release/win-unpacked')
inspectDesktop(source)
const windows = process.platform === 'win32'
if (!windows && !existsSync('/mnt/c')) throw new Error('Windows deployment needs the C: drive mounted at /mnt/c')
const powershell = windows ? 'powershell.exe' : '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
const nativePath = (path: string) => {
  if (windows) return path
  const result = spawnSync('wslpath', ['-w', path], {encoding: 'utf8'})
  if (result.status !== 0) throw new Error('Could not resolve the Windows staging path')
  return result.stdout.trim()
}
const profile = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetFolderPath('ApplicationData')"], {encoding: 'utf8'})
if (profile.status !== 0 || !profile.stdout.trim()) throw new Error('Could not resolve the Windows account profile')
// Stop only the distribution being replaced. Other Berry installs and their
// data are outside this command's scope.
run(powershell,
  ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; $owned=@(Get-Process | Where-Object { $_.Path -like 'C:\\Berry\\*' }); foreach($p in $owned) { try { Stop-Process -Id $p.Id -Force -ErrorAction Stop } catch { if (Get-Process -Id $p.Id -ErrorAction SilentlyContinue) { throw } }; $p.WaitForExit(10000) | Out-Null }; if (@(Get-Process | Where-Object { $_.Path -like 'C:\\Berry\\*' }).Count) { throw 'Berry is still running' }"], 30_000)
run(join(source, 'resources/runtime/node/node.exe'), [nativePath(resolve('scripts/desktop-update.ts')), nativePath(source), 'C:\\Berry',
  profile.stdout.trim() + '\\Berry Language Machine\\machine\\machine.sqlite'])
