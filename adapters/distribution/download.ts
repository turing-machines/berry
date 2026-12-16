import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {chmod, mkdir, open, rename, rm, stat, utimes} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {databaseLease} from '../storage/sqlite-lease.ts'
import {setTimeout as delay} from 'node:timers/promises'
import {promisify} from 'node:util'
import {DownloadActivity} from './download-activity.ts'

class RefusedDownload extends Error {}
class InterruptedDownload extends Error {}
const size = async (path: string) => (await stat(path).catch(error => {if (error.code !== 'ENOENT') throw error}))?.size
async function digest(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

// Windows' own bsdtar reads ZIP and tar archives at native drive paths. Git
// Bash puts GNU tar first on PATH, and it reads "C:" as a remote host.
export function windowsTar(): string {
  if (!process.env.SystemRoot) throw new Error('SystemRoot is required to locate Windows tar')
  return join(process.env.SystemRoot, 'System32', 'tar.exe')
}

// The host's own archiver unpacks an acquired archive. A whole macOS ZIP is an
// application, and ditto keeps its links, modes and attributes. Entries select
// members by their paths inside the archive.
export async function extractArchive(file: string, target: string, signal: AbortSignal, entries: readonly string[] = []): Promise<void> {
  const appImage = file.endsWith('.AppImage')
  if (appImage) {
    if (process.platform !== 'linux' || entries.length) throw new Error('AppImage extraction requires Linux and the complete distribution')
    // This executes the reviewed distribution's own extractor. Callers verify
    // the pinned checksum and native architecture before reaching this owner.
    // No FUSE mount or registration in a personal installation is needed.
    await chmod(file, 0o700)
  }
  const zip = file.endsWith('.zip')
  const [command, args] = appImage ? [resolve(file), ['--appimage-extract']]
    : process.platform === 'win32' ? [windowsTar(), ['-xf', file, '-C', target, ...entries]]
    : zip && process.platform === 'darwin' && !entries.length ? ['/usr/bin/ditto', ['-x', '-k', file, target]]
    : zip ? ['unzip', ['-q', file, ...entries, '-d', target]] : ['tar', ['-xf', file, '-C', target, ...entries]]
  await promisify(execFile)(command, args, {signal, maxBuffer: 1024 * 1024, windowsHide: true, ...appImage ? {cwd: target} : {}})
}

// A reviewed SHA-256 names both the resumable bytes and their admission law.
// Callers acquire only an explicitly selected, reviewed distribution.
export async function downloadDistribution(url: string, expected: string, download: string,
  {signal = AbortSignal.timeout(30 * 60 * 1000), request = fetch, size: expectedSize, progress = () => {}}:
  {signal?: AbortSignal; request?: typeof fetch; size?: number; progress?: (received: number, total?: number) => void} = {}): Promise<string> {
  if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error('Distribution checksum is not pinned')
  if (expectedSize !== undefined && (!Number.isSafeInteger(expectedSize) || expectedSize <= 0)) throw new Error('Invalid distribution length')
  await mkdir(dirname(download), {recursive: true, mode: 0o700})
  // A kernel-owned SQLite writer releases on process exit, including crashes.
  // Never unlink this inode or let another writer append to the same partial.
  const release = await databaseLease(download + '.lock', signal)
  const partial = download + '.' + expected + '.partial'
  const complete = async (path: string) => (expectedSize === undefined || await size(path) === expectedSize) && await digest(path) === expected
  try {
    signal.throwIfAborted()
    if (await size(download) !== undefined) {
      if (!await complete(download)) throw new Error('Distribution checksum mismatch')
      await utimes(download, new Date(), new Date())
      progress((await size(download))!, (await size(download))!)
      return download
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      signal.throwIfAborted()
      if (await size(partial) !== undefined && await complete(partial)) break
      const offset = await size(partial) ?? 0
      if (offset) process.stderr.write(JSON.stringify({download: 'resume', bytes: offset, attempt: attempt + 1}) + '\n')
      // A large archive can make steady progress for longer than two minutes.
      // The caller bounds acquisition; this timer detects a stalled connection.
      const activity = new DownloadActivity(signal)
      try {
        const response = await request(url, {
          signal: activity.signal,
          headers: {'Accept-Encoding': 'identity', ...offset ? {Range: `bytes=${offset}-`} : {}},
        })
        activity.progress()
        if (!response.ok) {
          const message = 'Distribution download failed: ' + response.status
          if (response.status >= 500 || [408, 429].includes(response.status)) throw new InterruptedDownload(message)
          throw new RefusedDownload(message)
        }
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '')
        const length = response.headers.get('content-length')
        const count = length === null ? undefined : Number(length)
        const invalid = offset && (response.status !== 206 || !range || Number(range[1]) !== offset)
          || response.status === 206 && (!range || Number(range[1]) !== offset || Number(range[2]) + 1 !== Number(range[3])
            || count !== undefined && count !== Number(range[3]) - offset)
          || count !== undefined && (!Number.isSafeInteger(count) || count < 0)
          || expectedSize !== undefined && (offset > expectedSize || count !== undefined && offset + count !== expectedSize)
          || response.headers.get('content-encoding') && response.headers.get('content-encoding') !== 'identity'
        if (invalid || !response.body) {
          throw new RefusedDownload('Distribution response does not match the requested range')
        }
        const file = await open(partial, 'a', 0o600)
        try {
          let received = offset
          const total = expectedSize ?? (count === undefined ? undefined : offset + count)
          progress(received, total)
          for await (const chunk of response.body) {
            signal.throwIfAborted()
            received += chunk.length
            if (expectedSize !== undefined && received > expectedSize) throw new RefusedDownload('Distribution exceeded its declared length')
            await file.writeFile(chunk)
            activity.progress()
            progress(received, total)
          }
        } finally {
          try {await file.sync()} finally {await file.close()}
        }
        if (!await complete(partial)) {
          await rm(partial, {force: true})
          throw new RefusedDownload('Distribution checksum mismatch')
        }
        break
      } catch (error) {
        if (signal.aborted || error instanceof RefusedDownload || attempt === 3
          || !(error instanceof InterruptedDownload || error instanceof TypeError || error instanceof Error && error.name === 'TimeoutError')) throw error
      } finally {
        activity.close()
      }
      await delay([250, 1000, 4000][attempt], undefined, {signal})
    }
    await rename(partial, download)
    await utimes(download, new Date(), new Date())
    progress((await size(download))!, (await size(download))!)
    return download
  } finally {release()}
}
