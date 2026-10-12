import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {resolve, join} from 'node:path'
import {inspectDesktop} from './desktop-deploy.ts'
import {verifyUICatalogs} from './ui-catalogs.ts'

function run(command: string, args: string[], timeout = 600_000, environment: NodeJS.ProcessEnv = {}): void {
  const result = spawnSync(command, args, { stdio: 'inherit', timeout, windowsHide: true, env: { ...process.env, ...environment, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } })
  if (result.status !== 0) throw new Error(`${command} failed: ${result.error?.message ?? result.status}`)
}

const args = process.argv.slice(2)
if (args.length && (args.length !== 2 || args[0] !== '--source')) throw new Error('Usage: npm run desktop -- [--source <verified-distribution>]')
if (!process.env.npm_execpath) throw new Error('Use npm run desktop')
const windows = process.platform === 'win32'
const installedCatalog = windows ? 'C:/Berry/resources/runtime/host/adapters/json-render/dist' : '/mnt/c/Berry/resources/runtime/host/adapters/json-render/dist'
if (!args.length) run(process.execPath, [process.env.npm_execpath, 'run', 'desktop:build', '--', 'win32', 'x64'], 600_000,
  existsSync(join(installedCatalog,'catalog.json')) ? {BERRY_UI_CATALOG_SOURCE: installedCatalog} : {})
const source = resolve(args[1] ?? 'clients/desktop/release/win-unpacked')
inspectDesktop(source)
if (existsSync(join(installedCatalog,'catalog.json'))) verifyUICatalogs(installedCatalog,join(source,'resources/runtime/host/adapters/json-render/dist'))
if (!windows && !existsSync('/mnt/c')) throw new Error('Windows deployment needs the C: drive mounted at /mnt/c')
const powershell = windows ? 'powershell.exe' : '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
const nativePath = (path: string) => {
  if (windows) return path
  const result = spawnSync('wslpath', ['-w', path], {encoding: 'utf8'})
  if (result.status !== 0) throw new Error('Could not resolve the Windows staging path')
  return result.stdout.trim()
}
const profile = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', "[Environment]::GetFolderPath('ApplicationData')"], {encoding: 'utf8', windowsHide: true})
if (profile.status !== 0 || !profile.stdout.trim()) throw new Error('Could not resolve the Windows account profile')
// The user authorizes interrupting Berry for delivery. Stop its processes before
// the candidate reader takes the SQLite transaction that excludes new writers.
run(powershell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
  '-File', nativePath(resolve('scripts/desktop-quit.ps1'))], 30_000)
run(join(source, 'resources/runtime/node/node.exe'), [nativePath(resolve('scripts/desktop-update.ts')), nativePath(source), 'C:\\Berry',
  profile.stdout.trim() + '\\Berry Language Machine\\machine\\machine.sqlite'])
run(powershell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
  "$ErrorActionPreference='Stop'; Start-Process -FilePath 'C:\\Berry\\Berry.exe' -WorkingDirectory 'C:\\Berry'"], 30_000)
