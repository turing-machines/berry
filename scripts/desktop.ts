import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {resolve, join, dirname, basename} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {updateDesktop} from './desktop-update.ts'
import {guardWorkload} from './workload.ts'
import {lease} from '../evals/lease.ts'

await guardWorkload()

if (process.platform === 'darwin') {
  const {macDesktop} = await import('./desktop-macos.ts')
  await macDesktop(process.argv.slice(2))
  process.exit(0)
}

function run(command: string, args: string[], timeout = 600_000, environment: NodeJS.ProcessEnv = {}): void {
  const result = spawnSync(command, args, { stdio: 'inherit', timeout, windowsHide: true, env: { ...process.env, ...environment, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } })
  if (result.status !== 0) throw new Error(`${command} failed: ${result.error?.message ?? result.status}`)
}

const args = process.argv.slice(2)
const repackIndex = args.indexOf('--repack-history'), repack = repackIndex !== -1
if (repack) args.splice(repackIndex, 1)
if (args.length && (args[0] !== '--source' || ![2, 4].includes(args.length)
  || args.length === 4 && (args[2] !== '--expected-installed' || !/^sha256:[a-f0-9]{64}$/.test(args[3]!))))
  throw new Error('Usage: npm run desktop -- [--source <verified-distribution> [--expected-installed sha256:<manifest>]] [--repack-history]')
const expectedInstalled = args[3]
if (!args.length && !process.env.npm_execpath) throw new Error('Use npm run desktop')
const windows = process.platform === 'win32'
const installedCatalog = windows ? 'C:/Berry/resources/runtime/host/adapters/json-render/dist' : '/mnt/c/Berry/resources/runtime/host/adapters/json-render/dist'
if (!args.length) run(process.execPath, [process.env.npm_execpath!, 'run', 'desktop:build', '--', 'win32', 'x64'], 600_000,
  existsSync(join(installedCatalog,'catalog.json')) ? {BERRY_UI_CATALOG_SOURCE: installedCatalog} : {})
let source = resolve(args[1] ?? 'clients/desktop/release/win-unpacked')
if (!windows && !existsSync('/mnt/c')) throw new Error('Windows deployment needs the C: drive mounted at /mnt/c')
const powershell = windows ? 'powershell.exe' : '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
const nativePath = (path: string) => {
  if (windows) return path
  const result = spawnSync('wslpath', ['-w', path], {encoding: 'utf8'})
  if (result.status !== 0) throw new Error('Could not resolve the Windows staging path')
  return result.stdout.trim()
}
if (!windows) {
  // Windows owns filesystem verification and replacement. Never hash the
  // Windows payload through WSL or verify it once per orchestration process.
  // The updater must survive stopping the target installation and replacing Node.
  run(join(source, 'resources/runtime/node/node.exe'), [nativePath(fileURLToPath(import.meta.url)), '--source', nativePath(source),
    ...(expectedInstalled ? ['--expected-installed', expectedInstalled] : []), ...(repack ? ['--repack-history'] : [])])
  process.exit(0)
}
if (source.startsWith('\\\\')) {
  const started = performance.now()
  const staged = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
    '-File', fileURLToPath(new URL('../evals/host/windows-cache.ps1', import.meta.url)),
    '-Node', process.execPath, '-Prepare', fileURLToPath(new URL('../evals/windows/cache.ts', import.meta.url)), '-Source', source],
    {encoding: 'utf8', windowsHide: true, timeout: 600_000, maxBuffer: 1048576})
  if (staged.status !== 0) throw new Error(`Native desktop staging failed: ${staged.error?.message ?? staged.stderr}`)
  const candidate = JSON.parse(staged.stdout.trim()) as {identity: string; destination: string; reused: boolean}
  if (!/^[a-f0-9]{64}$/.test(candidate.identity) || !/^[a-z]:[\\/]/i.test(candidate.destination))
    throw new Error('Desktop staging must return an exact artifact on a native Windows drive')
  source = candidate.destination
  console.log(JSON.stringify({stage: 'native-desktop', ...candidate, elapsedMs: performance.now() - started}))
}
const cache = join(tmpdir(), 'berry-evaluations')
const release = dirname(source).toLowerCase() === join(cache, 'desktop').toLowerCase() && /^[a-f0-9]{64}$/.test(basename(source))
  ? await lease('desktop-cache-use:' + basename(source) + ':' + randomUUID(), source, cache) : undefined
try {
  const profile = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', "[Environment]::GetFolderPath('ApplicationData')"], {encoding: 'utf8', windowsHide: true})
  if (profile.status !== 0 || !profile.stdout.trim()) throw new Error('Could not resolve the Windows account profile')
  // The user authorizes interrupting Berry for delivery. Stop its processes before
  // the candidate reader takes the SQLite transaction that excludes new writers.
  const receipt = await updateDesktop(source, 'C:\\Berry', profile.stdout.trim() + '\\Berry Language Machine\\machine\\machine.sqlite', () =>
    run(powershell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
      '-File', fileURLToPath(new URL('desktop-quit.ps1', import.meta.url))], 30_000), undefined, expectedInstalled, repack)
  console.log(JSON.stringify(receipt))
  run(powershell, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass',
    '-File', fileURLToPath(new URL('desktop-launch.ps1', import.meta.url))], 30_000)
} finally {await release?.()}
