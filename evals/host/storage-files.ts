// Native filesystem maintenance: discard derived caches and crash dumps.
import {lstat, readdir, readFile, rm} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'

export const browserCaches = ['Cache', 'Code Cache', 'GPUCache', 'GPUPersistentCache',
  'GrShaderCache', 'ShaderCache', 'DawnGraphiteCache', 'DawnWebGPUCache']

async function plainDirectory(path: string) {
  const info = await lstat(path).catch(error => {if (error.code !== 'ENOENT') throw error})
  return info?.isDirectory() && !info.isSymbolicLink()
}

// Caller owns a closed, isolated trial. Never remove its machine, credentials,
// logs, authored workspace, or the profile itself. rm does not follow links.
export async function cleanTrialCaches(directory: string) {
  const removed: string[] = []
  if (!await plainDirectory(directory) || !await plainDirectory(join(directory, 'profile'))) return removed
  const finished = await lstat(join(directory, 'finished')).catch(error => {if (error.code !== 'ENOENT') throw error})
  if (!finished?.isFile() || finished.isSymbolicLink()) return removed
  if (await readFile(join(directory, 'finished'), 'utf8') !== 'closed') return removed
  for (const name of browserCaches) {
    const path = join(directory, 'profile', name)
    if (!await plainDirectory(path)) continue
    await rm(path, {recursive: true})
    removed.push(name)
  }
  return removed
}

// A finished trial past expireAgeMs is deleted whole (explicit user decision,
// 2026-10-15): the evaluator collected its report when the trial closed.
// rm removes links and junctions themselves, never their targets.
export async function cleanFinishedTrials(root: string, {minimumAgeMs, expireAgeMs = Infinity, activePaths = [],
  seconds = 30, now = Date.now()}: {minimumAgeMs: number; expireAgeMs?: number; activePaths?: readonly string[];
  seconds?: number; now?: number}) {
  const removed: {directory: string; caches: string[]}[] = [], expired: string[] = []
  const errors: {directory: string; error: string}[] = []
  const end = Date.now() + seconds * 1000
  if (!await plainDirectory(root)) return {removed, expired, errors}
  for (const name of await readdir(root)) {
    if (Date.now() >= end) break
    if (!/^[a-f0-9-]{36}$/.test(name)) continue
    const directory = join(root, name)
    if (activePaths.some(value => value.toLowerCase().includes(directory.toLowerCase()))) continue
    try {
      if (!await plainDirectory(directory)) continue
      const finished = await lstat(join(directory, 'finished')).catch(error => {if (error.code !== 'ENOENT') throw error})
      if (!finished?.isFile() || now - finished.mtimeMs < minimumAgeMs) continue
      if (now - finished.mtimeMs >= expireAgeMs) {
        await rm(directory, {recursive: true})
        expired.push(directory)
        continue
      }
      const caches = await cleanTrialCaches(directory)
      if (caches.length) removed.push({directory, caches})
    } catch (error) {errors.push({directory, error: error instanceof Error ? error.message : String(error)})}
  }
  return {removed, expired, errors}
}

// Crash bytes are disposable diagnostics by explicit user policy. Keep recent
// files to avoid racing a crash writer; never follow links or sweep other files.
export async function cleanDumps(directory: string, {minimumAgeMs = 300000, seconds = 30,
  now = Date.now()}: {minimumAgeMs?: number; seconds?: number; now?: number} = {}) {
  const removed: {name: string; bytes: number}[] = [], errors: {name: string; error: string}[] = []
  const end = Date.now() + seconds * 1000
  if (!await plainDirectory(directory)) return {removed, errors}
  for (const name of await readdir(directory)) {
    if (Date.now() >= end) break
    if (!/^wsl-crash-[\w.-]+\.dmp(?:\.gz(?:\.json|\.lock|\.[a-f0-9-]{36}\.tmp)?)?$/.test(name)) continue
    const path = join(directory, name)
    try {
      const info = await lstat(path)
      if (!info.isFile() || info.isSymbolicLink() || now - info.mtimeMs < minimumAgeMs) continue
      await rm(path)
      removed.push({name, bytes: info.size})
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        errors.push({name, error: error instanceof Error ? error.message : String(error)})
    }
  }
  return {removed, errors}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [operation, argument] = process.argv.slice(2)
  if (operation === 'trial' && argument) console.log(JSON.stringify(await cleanTrialCaches(argument)))
  else if (operation === 'trials') {
    if (process.platform !== 'win32') throw new Error('Closed Windows trial sweep requires native Windows process ownership')
    const command = "$ProgressPreference='SilentlyContinue'; @(Get-CimInstance Win32_Process | ForEach-Object {$_.ExecutablePath; $_.CommandLine} | Where-Object {$_}) | ConvertTo-Json -Compress"
    const activePaths: string[] = JSON.parse(execFileSync(join(process.env.SystemRoot ?? 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')],
      {encoding: 'utf8', windowsHide: true}))
    const {storage} = JSON.parse(await readFile(new URL('limits.json', import.meta.url), 'utf8')) as {storage: {trialDays: number}}
    console.log(JSON.stringify(await cleanFinishedTrials(join(tmpdir(), 'berry-evaluations/trials'),
      {minimumAgeMs: 3600000, expireAgeMs: storage.trialDays * 86400000, activePaths, seconds: 120})))
  }
  else if (operation === 'dumps') console.log(JSON.stringify(await cleanDumps(join(tmpdir(), 'wsl-crashes'))))
  else throw new Error('Usage: storage-files.ts dumps | trials | trial <closed-trial-directory>')
}
