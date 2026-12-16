import {execFile} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {tmpdir} from 'node:os'
import {promisify} from 'node:util'
import {cp, glob, lstat, mkdir, opendir, readFile, rename, rm, rmdir, stat, writeFile} from 'node:fs/promises'
import {basename, dirname, join, resolve} from 'node:path'
import {downloadDistribution, extractArchive} from './download.ts'
import {DiskImage} from './disk-image.ts'
import type {PackageProgress} from './progress.ts'

export type DistributionArtifact = Readonly<{platforms: readonly string[]; source: string; sha256: string; bytes?: number;
  format: 'archive' | 'msi' | 'dmg'; command: string; directory?: string}>
export type DistributionPreparation = Readonly<{signal?: AbortSignal; request?: typeof fetch;
  progress?(stage: PackageProgress['stage'], received?: number, total?: number): void}>
const path = (value: unknown): value is string => typeof value === 'string' && value.length > 0
  && value.split('/').every(part => !!part && part !== '.' && part !== '..' && !/[\\:\x00]/.test(part))

async function windowsBoot(): Promise<string> {
  if (process.platform !== 'win32' || !process.env.SystemRoot) throw new Error('Native installer recovery requires its original Windows Computer')
  const source = '(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToFileTimeUtc().ToString()'
  const {stdout} = await promisify(execFile)(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64')],
    {timeout: 15000, maxBuffer: 4096, windowsHide: true})
  if (!/^\d+$/.test(stdout.trim())) throw new Error('Windows restart identity is unavailable')
  return stdout.trim()
}
async function releaseInstaller(file: string): Promise<void> {
  const pending = JSON.parse(await readFile(file, 'utf8')) as {boot?: unknown; token?: unknown; finished?: unknown}
  if (typeof pending?.boot !== 'string' || !/^\d+$/.test(pending.boot) || typeof pending.token !== 'string' || !/^[a-f0-9]{12}$/.test(pending.token))
    throw new Error('A native installer stopped without confirming completion. Its recovery record is invalid.')
  const directory = join(tmpdir(), 'berry-msi-' + pending.token)
  const held = await lstat(directory).catch(error => {if (error.code !== 'ENOENT') throw error})
  if (held) {
    if (!held.isDirectory() || held.isSymbolicLink()) throw new Error('Native extraction directory ownership changed')
    const owner = join(directory, 'berry-extraction-owner')
    const marker = await lstat(owner).catch(error => {if (error.code !== 'ENOENT') throw error})
    if (!marker) {
      // A crash before writing the marker can leave only an empty directory.
      await rmdir(directory)
    } else {
      if (!marker.isFile() || marker.isSymbolicLink() || await readFile(owner, 'utf8') !== resolve(file))
        throw new Error('Native extraction directory ownership changed')
      if (pending.finished !== true && pending.boot === await windowsBoot())
        throw new Error('A native installer stopped without confirming completion. Restart the Computer, then retry removal.')
      await removeDistribution(directory)
    }
  }
  await rm(file)
}

// Metadata is inert. All optional native packages use this one artifact law;
// publisher-specific paths and filenames remain data in their declarations.
export function distributionArtifact(value: unknown, platform: string, arch: string): DistributionArtifact {
  if (!value || typeof value !== 'object' || !('artifacts' in value) || !Array.isArray(value.artifacts)) throw new Error('Invalid native distribution')
  const platforms = new Set<string>()
  for (const artifact of value.artifacts) {
    if (!artifact || typeof artifact !== 'object' || !Array.isArray(artifact.platforms) || !artifact.platforms.length
      || !/^[a-f0-9]{64}$/.test(artifact.sha256)
      || !['archive', 'msi', 'dmg'].includes(artifact.format) || !path(artifact.command)
      || artifact.directory !== undefined && !path(artifact.directory)
      || artifact.format === 'dmg' && !artifact.directory
      || artifact.bytes !== undefined && (!Number.isSafeInteger(artifact.bytes) || artifact.bytes <= 0)) throw new Error('Invalid native distribution artifact')
    const source = new URL(artifact.source)
    if (source.protocol !== 'https:' || source.username || source.password || source.hash) throw new Error('Native distributions require an HTTPS source')
    for (const name of artifact.platforms) {
      if (typeof name !== 'string' || !/^(win32|darwin|linux)-(x64|arm64)$/.test(name) || platforms.has(name))
        throw new Error('Invalid or repeated native distribution platform')
      platforms.add(name)
    }
  }
  const artifact = value.artifacts.find((artifact: DistributionArtifact) => artifact.platforms.includes(platform + '-' + arch))
  if (!artifact) throw new Error('Automatic installation is unavailable for this Computer. Choose an installed application in Advanced settings.')
  return structuredClone(artifact) as DistributionArtifact
}

// Never traverse a mounted filesystem while reclaiming disposable files. An
// interrupted disk-image detach must remain a visible cleanup failure.
export async function removeDistribution(directory: string): Promise<void> {
  const root = await lstat(directory).catch(error => {if (error.code !== 'ENOENT') throw error})
  if (!root) return
  const inspect = async (directory: string): Promise<void> => {
    const entry = await lstat(directory)
    if (entry.isSymbolicLink() || !entry.isDirectory()) return
    if (entry.dev !== root.dev) throw new Error('A package volume is still mounted. Eject it before retrying removal.')
    for await (const child of await opendir(directory)) {
      if (child.name === 'berry-installer-pending.json') {
        if (!child.isFile()) throw new Error('Invalid native installer recovery record')
        await releaseInstaller(join(directory, child.name))
      }
      if (child.isDirectory()) await inspect(join(directory, child.name))
    }
  }
  await inspect(directory)
  await rm(directory, {recursive: true, force: true, maxRetries: 3, retryDelay: 100})
}

export async function prepareDistribution(manifest: unknown, platform: string, arch: string, destination: string, cache: string,
  options: DistributionPreparation = {}): Promise<string> {
  const artifact = distributionArtifact(manifest, platform, arch)
  if (artifact.format === 'msi' && process.platform !== 'win32' || artifact.format === 'dmg' && process.platform !== 'darwin')
    throw new Error('This distribution must be prepared in its native Computer')
  if (artifact.source.endsWith('.AppImage') && (platform !== process.platform || arch !== process.arch))
    throw new Error('AppImage preparation requires its native Computer architecture')
  destination = resolve(destination)
  await mkdir(dirname(destination), {recursive: true})
  // Exclusive creation prevents cleanup of someone else's existing engine.
  await mkdir(destination, {mode: 0o700})
  try {
    const archive = await downloadDistribution(artifact.source, artifact.sha256, join(cache, basename(new URL(artifact.source).pathname)),
      {...(artifact.bytes === undefined ? {} : {size: artifact.bytes}), ...(options.signal ? {signal: options.signal} : {}),
        ...(options.request ? {request: options.request} : {}), progress: (received, total) => options.progress?.('downloading', received, total)})
    options.signal?.throwIfAborted()
    options.progress?.('installing')
    // Cancellation waits for a dispatched native extractor, then prevents the
    // next step. Killing an installer is not evidence its writes have stopped.
    if (artifact.format === 'msi') {
      // Windows Installer may outlive a lost client. Never infer that it has
      // stopped writing from a crashed helper or a killed msiexec process.
      const pending = join(destination, 'berry-installer-pending.json')
      const record = {boot: await windowsBoot(), token: randomBytes(6).toString('hex')}
      // MSI cannot write long Windows paths. Extract in a short private
      // directory, owned by the retained record before it can contain files.
      const extraction = join(tmpdir(), 'berry-msi-' + record.token)
      await writeFile(pending, JSON.stringify({...record, finished: true}), {flag: 'wx'})
      await mkdir(extraction)
      await writeFile(join(extraction, 'berry-extraction-owner'), pending, {flag: 'wx'})
      const source = join(extraction, 'source.msi'), files = join(extraction, 'files')
      await cp(archive, source)
      await mkdir(files)
      const completion = async (finished: boolean) => {
        await writeFile(pending + '.tmp', JSON.stringify({...record, finished}))
        await rename(pending + '.tmp', pending)
      }
      const diagnostic = join(extraction, 'installer.log')
      try {
        options.signal?.throwIfAborted()
        // Preparing files owns no external writer. Only dispatch makes a lost
        // acknowledgement unsafe to reclaim, including a crash before spawn.
        await completion(false)
        await promisify(execFile)('msiexec.exe', ['/a', source, '/qn', '/l*v', diagnostic, 'TARGETDIR=' + files],
          {timeout: 240000, maxBuffer: 1024 * 1024, windowsHide: true})
      }
      catch (error) {
        // An ordinary installer exit confirms its operation ended, including a
        // refusal. A killed or lost client leaves the recovery marker intact.
        if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'number') await completion(true)
        const log = await readFile(diagnostic).catch(() => Buffer.alloc(0))
        const detail = log.toString(log[0] === 255 && log[1] === 254 ? 'utf16le' : 'utf8').split(/\r?\n/)
          .filter(line => /error|return value 3/i.test(line)).slice(-12).join('\n')
        throw detail ? new Error('Windows could not prepare this package: ' + detail, {cause: error}) : error
      }
      await completion(true)
      for await (const name of glob('*.msi', {cwd: files})) await rm(join(files, name))
      await cp(files, destination, {recursive: true})
      await releaseInstaller(pending)
    } else if (artifact.format === 'dmg') {
      await new DiskImage().copy(archive, artifact.directory!, join(destination, artifact.directory!),
        options.signal ?? AbortSignal.timeout(15 * 60 * 1000), destination)
    } else {
      await extractArchive(archive, destination, AbortSignal.timeout(240000))
    }
    if (!(await stat(join(destination, artifact.command))).isFile())
      throw new Error('The prepared distribution is missing its executable: ' + artifact.command)
    options.signal?.throwIfAborted()
    return join(destination, artifact.command)
  } catch (error) {
    try {await removeDistribution(destination)}
    catch (cleanup) {throw new AggregateError([error, cleanup], 'Package preparation failed and cleanup is unconfirmed')}
    throw error
  }
}
