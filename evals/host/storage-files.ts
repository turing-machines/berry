// Native filesystem maintenance: discard derived caches and crash dumps.
import {lstat, open, readdir, readFile, rename, rm, rmdir, writeFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {join, resolve, toNamespacedPath} from 'node:path'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {execFile, execFileSync} from 'node:child_process'
import {promisify} from 'node:util'
import {databaseLease} from '../../adapters/storage/sqlite-lease.ts'

const execute = promisify(execFile)

function namedByProcess(directory: string, paths: readonly string[]): boolean {
  const target = directory.replaceAll('\\', '/').toLowerCase()
  return paths.some(path => path.replaceAll('\\', '/').toLowerCase().includes(target))
}

async function plainDirectory(path: string) {
  const info = await lstat(path).catch(error => {if (error.code !== 'ENOENT') throw error})
  return info?.isDirectory() && !info.isSymbolicLink()
}

// Crash bytes are disposable diagnostics by explicit user policy. Keep recent
// files to avoid racing a crash writer; never follow links or sweep other files.
export async function cleanDumps(directory: string, {minimumAgeMs = 300000, seconds = 30,
  now = Date.now(), apply = true}: {minimumAgeMs?: number; seconds?: number; now?: number; apply?: boolean} = {}) {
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
      if (apply) await rm(path)
      removed.push({name, bytes: info.size})
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        errors.push({name, error: error instanceof Error ? error.message : String(error)})
    }
  }
  return {removed, errors}
}

// WSL creates its VM's swap disk as <temp>/<GUID>/swap.vhdx and deletes it at a
// clean shutdown; a crashed VM leaves it behind. One WSL VM runs at a time and an
// orphan was last written before its VM died, before the current VM existed, so
// the newest swap disk is the live one and is never removed. Removal waits for a
// complete listing; Windows also refuses to delete a disk a VM holds open.
export async function cleanSwapFiles(directory: string, {minimumAgeMs = 300000, seconds = 30,
  now = Date.now(), apply = true}: {minimumAgeMs?: number; seconds?: number; now?: number; apply?: boolean} = {}) {
  const removed: {name: string; bytes: number}[] = [], errors: {name: string; error: string}[] = []
  const end = Date.now() + seconds * 1000
  if (!await plainDirectory(directory)) return {removed, errors}
  const disks: {name: string; bytes: number; at: number}[] = []
  for (const name of await readdir(directory)) {
    if (Date.now() >= end) return {removed, errors}
    if (!/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i.test(name) || !await plainDirectory(join(directory, name))) continue
    const entries = await readdir(join(directory, name)).catch(error => {if (error.code !== 'ENOENT') throw error; return []})
    if (entries.length !== 1 || entries[0] !== 'swap.vhdx') continue
    const info = await lstat(join(directory, name, 'swap.vhdx')).catch(error => {if (error.code !== 'ENOENT') throw error})
    if (info?.isFile() && !info.isSymbolicLink()) disks.push({name, bytes: info.size, at: info.mtimeMs})
  }
  disks.sort((a, b) => b.at - a.at)
  for (const disk of disks.slice(1)) {
    if (Date.now() >= end) break
    if (now - disk.at < minimumAgeMs) continue
    try {
      if (apply) {await rm(join(directory, disk.name, 'swap.vhdx')); await rmdir(join(directory, disk.name))}
      removed.push({name: disk.name, bytes: disk.bytes})
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        errors.push({name: disk.name, error: error instanceof Error ? error.message : String(error)})
    }
  }
  return {removed, errors}
}

// Download acquisition and retirement share the existing writer. Acquisition
// refreshes the verified file's age before handing it to an extractor.
export async function cleanDownloads(directory: string, {expireAgeMs, activePaths = [], seconds = 30,
  now = Date.now(), apply = true}: {expireAgeMs: number; activePaths?: readonly string[]; seconds?: number; now?: number; apply?: boolean}) {
  const result = {removed: [] as string[], bytes: 0, errors: [] as {name: string; error: string}[]}
  const end = Date.now() + seconds * 1000, before = now - expireAgeMs
  if (!await plainDirectory(directory) || namedByProcess(directory, activePaths)) return result
  for (const name of await readdir(directory)) {
    if (Date.now() >= end) break
    if (/\.lock(?:-journal|-wal|-shm)?$/.test(name)) continue
    const path = join(directory, name), download = path.replace(/\.[a-f0-9]{64}\.partial$/, '')
    const expired = async () => {
      const info = await lstat(path).catch(error => {if (error.code !== 'ENOENT') throw error})
      return info?.isFile() && !info.isSymbolicLink() && Math.max(info.mtimeMs, info.birthtimeMs) < before ? info : undefined
    }
    let release: (() => void) | undefined
    const signal = AbortSignal.timeout(50)
    try {
      if (!await expired()) continue
      const lock = await lstat(download + '.lock').catch(error => {if (error.code !== 'ENOENT') throw error})
      if (lock && (!lock.isFile() || lock.isSymbolicLink())) continue
      release = await databaseLease(download + '.lock', signal)
      const info = await expired()
      if (!info) continue
      if (apply) await rm(path)
      result.removed.push(name)
      result.bytes += info.size
    } catch (error) {
      if (!signal.aborted) result.errors.push({name, error: error instanceof Error ? error.message : String(error)})
    } finally {release?.()}
  }
  return result
}

// Only CI retirement moves trees here, after its native job has been fenced.
// The ordinary maintenance lifetime bounds deletion; interruption leaves the
// remainder for the next sweep. Links themselves never authorize a target.
export async function cleanRetiredCI(directory: string, {batch, activePaths = [], seconds = 30, apply = true}: {
  batch: number; activePaths?: readonly string[]; seconds?: number; apply?: boolean
}) {
  const removed: string[] = [], errors: {name: string; error: string}[] = []
  const candidates: {name: string; path: string}[] = []
  let bounded = false
  const end = Date.now() + seconds * 1000
  if (!await plainDirectory(directory)) return {removed, errors, bounded: false}
  for (const name of await readdir(directory)) {
    if (Date.now() >= end || candidates.length >= batch) {bounded = true; break}
    const path = join(directory, name)
    if (!/^berry-windows-[a-f0-9]{32}$/.test(name) || namedByProcess(path, activePaths) || !await plainDirectory(path)) continue
    candidates.push({name, path})
  }
  // One large tree must not prevent the rest of this bounded batch progressing.
  await Promise.all(candidates.map(async ({name, path}) => {
    if (Date.now() >= end) {bounded = true; return}
    try {
      if (apply) {
        if (process.platform === 'win32') await execute(join(process.env.SystemRoot ?? 'C:/Windows', 'System32/cmd.exe'),
          ['/d', '/v:off', '/c', 'rd /s /q "%BERRY_CLEANUP_DIRECTORY%"'], {
            env: {...process.env, BERRY_CLEANUP_DIRECTORY: toNamespacedPath(path)},
            cwd: process.env.SystemRoot ?? 'C:/Windows', windowsHide: true, windowsVerbatimArguments: true,
            timeout: Math.max(1, end - Date.now()),
          })
        else await rm(path, {recursive: true})
      }
      removed.push(name)
    } catch (error) {
      if (Date.now() >= end && (error as {killed?: boolean}).killed) {bounded = true; return}
      errors.push({name, error: error instanceof Error ? error.message : String(error)})
    }
  }))
  return {removed: removed.sort(), errors, bounded: bounded || Date.now() >= end}
}

export function windowsProcessPaths(executable: string, seconds: number): string[] {
  const command = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; $paths=@(Get-CimInstance Win32_Process | ForEach-Object {$_.ExecutablePath; $_.CommandLine} | Where-Object {$_}); ConvertTo-Json -InputObject $paths -Compress"
  const paths: unknown = JSON.parse(execFileSync(executable,
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')],
    {encoding: 'utf8', windowsHide: true, timeout: seconds * 1000}))
  if (!Array.isArray(paths) || paths.some(path => typeof path !== 'string')) throw new Error('Invalid Windows process inventory')
  return paths
}

// The private request is claimed once. A retry after a lost relay reply can
// recover the original receipt without repeating an accepted cleanup.
export async function maintainWindows(directory: string) {
  const claim = await open(join(directory, 'claimed'), 'wx', 0o600).catch(error => {
    if (error.code !== 'EEXIST') throw error
  })
  if (!claim) return
  await claim.close()
  const {storage, apply, expiresAt, commandSeconds} = JSON.parse(await readFile(join(directory, 'request.json'), 'utf8')) as {
    storage: {windowsCacheDays: number; worktreeSeconds: number;
      windowsCacheBatch: number; windowsCacheSeconds: number; lockPollMilliseconds: number}
    apply: boolean; expiresAt: number; commandSeconds: number
  }
  const remaining = expiresAt - Date.now()
  if (!Number.isFinite(remaining) || remaining <= 0) throw new Error('Windows maintenance request expired')
  const deadline = setTimeout(() => process.exit(124), remaining).unref()
  const lifetime = setInterval(() => {
    if (!existsSync(directory)) process.exit(125)
  }, storage.lockPollMilliseconds).unref()
  const results: Record<string, {errors: unknown[]; elapsedMs: number}> = {}
  try {
    // Reclaim retired job trees before potentially large artifact sweeps.
    for (const operation of ['dumps', 'swap', 'ci', 'downloads']) {
      const started = performance.now()
      try {
        let result
        if (operation === 'dumps') result = await cleanDumps(join(tmpdir(), 'wsl-crashes'), {apply})
        else if (operation === 'swap') result = await cleanSwapFiles(tmpdir(), {apply})
        else {
          if (process.platform !== 'win32') throw new Error('Windows maintenance requires native Windows process ownership')
          // Refresh ownership immediately before each sweep; failure to observe
          // processes must never authorize removal of their working files.
          const activePaths = windowsProcessPaths(
            join(process.env.SystemRoot ?? 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), commandSeconds)
          if (!process.env.LOCALAPPDATA) throw new Error('Windows maintenance requires LOCALAPPDATA')
          result = operation === 'ci' ? await cleanRetiredCI(join(process.env.LOCALAPPDATA, 'BerryCI/retired'),
            {batch: storage.windowsCacheBatch, activePaths, seconds: storage.worktreeSeconds, apply})
            : await cleanDownloads(join(process.env.LOCALAPPDATA, 'BerryCI/cache/packages'),
            {expireAgeMs: storage.windowsCacheDays * 86400000, activePaths, seconds: storage.windowsCacheSeconds, apply})
        }
        results[operation] = {...result, elapsedMs: performance.now() - started}
      } catch (error) {
        results[operation] = {errors: [error instanceof Error ? error.message : String(error)], elapsedMs: performance.now() - started}
      }
    }
    await writeFile(join(directory, 'result.pending'), JSON.stringify(results))
    await rename(join(directory, 'result.pending'), join(directory, 'result.json'))
  } finally {clearTimeout(deadline); clearInterval(lifetime)}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const directory = process.argv[2]
  if (!directory) throw new Error('Usage: storage-files.ts <maintenance-request-directory>')
  await maintainWindows(directory)
}
