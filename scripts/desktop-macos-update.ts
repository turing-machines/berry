import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {desktopPending} from '../clients/desktop/deployment.ts'
import {inspectMacPackage, verifyMacPackage, writeMacPackageReceipt} from './macos-package.ts'
import {verifyDesktopCatalogs, withDesktopHistory} from './desktop-update.ts'

type Pending = Readonly<{installation: string; candidate: string; previous: string | null; stage: string; recovery: string | null}>
type PayloadOperations = Readonly<{copy: (from: string, to: string) => Promise<void>; verify: (app: string) => Promise<void>}>
const native: PayloadOperations = {
  async copy(from, to) {
    if (process.platform !== 'darwin') throw new Error('macOS application delivery requires a native Mac')
    const result = spawnSync('/usr/bin/ditto', ['--rsrc', '--extattr', from, to], {stdio: 'inherit', timeout: 600000})
    if (result.error || result.status !== 0) throw new Error('macOS staging failed: ' + (result.error?.message ?? result.status))
  },
  async verify(app) {
    if (process.platform !== 'darwin') throw new Error('macOS signature verification requires a native Mac')
    const result = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], {stdio: 'inherit', timeout: 60000})
    if (result.error || result.status !== 0) throw new Error('macOS code signature verification failed')
  },
}

// Resolve system root aliases even when a first installation has not created
// its final directories yet. Containment checks use these physical spellings.
export function macPath(path: string): string {
  path = resolve(path)
  try {return realpathSync(path)}
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return join(macPath(dirname(path)), basename(path))
  }
}

function privateFile(path: string): void {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536 || process.platform !== 'win32' && stat.mode & 0o077)
    throw new Error('macOS installation metadata must be a private regular file')
}

function pending(file: string, destination: string): Pending | undefined {
  if (!existsSync(file)) return
  privateFile(file)
  const value = JSON.parse(readFileSync(file, 'utf8')) as Pending
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== 'candidate,installation,previous,recovery,stage'
    || value.installation !== destination || !/^sha256:[a-f0-9]{64}$/.test(value.candidate)
    || value.previous !== null && !/^sha256:[a-f0-9]{64}$/.test(value.previous)
    || typeof value.stage !== 'string' || dirname(value.stage) !== dirname(destination)
    || !/^\.berry-stage-[a-zA-Z0-9]+$/.test(basename(value.stage))
    || value.recovery !== null && (typeof value.recovery !== 'string' || basename(value.recovery) !== 'previous.app'
      || dirname(dirname(value.recovery)) !== dirname(destination) || !/^\.berry-stage-[a-zA-Z0-9]+$/.test(basename(dirname(value.recovery)))))
    throw new Error('The interrupted macOS installation does not belong to this destination')
  if (!lstatSync(value.stage).isDirectory() || lstatSync(value.stage).isSymbolicLink())
    throw new Error('Interrupted macOS staging must be a regular owned directory')
  if (value.recovery !== null && (!lstatSync(dirname(value.recovery)).isDirectory() || lstatSync(dirname(value.recovery)).isSymbolicLink()))
    throw new Error('Interrupted macOS recovery must remain in an owned staging directory')
  return value
}

function atomicMetadata(file: string, value: unknown): void {
  const temporary = file + '.' + randomUUID() + '.tmp'
  try {writeFileSync(temporary, JSON.stringify(value) + '\n', {flag: 'wx', mode: 0o600, flush: true}); renameSync(temporary, file)}
  finally {rmSync(temporary, {force: true})}
}

function separate(first: string, second: string): boolean {
  const path = relative(first, second)
  return !!path && (path === '..' || path.startsWith('..' + sep) || isAbsolute(path))
}

// The application bundle is replaceable software. Profile/History/credentials
// remain outside it and are fenced through the same owner as Windows delivery.
// Operations are replaceable only for controlled filesystem/ordering witnesses.
export async function updateMacDesktop(source: string, destination: string, state: string, stop: (staged: string) => Promise<void>,
  options: Readonly<{expectedInstalled?: string; repack?: boolean; restart?: (candidate: string) => Promise<unknown>}> = {}, operations: PayloadOperations = native) {
  for (const path of [source, destination, state]) {
    try {if (lstatSync(path).isSymbolicLink()) throw new Error('macOS application and History roots cannot be symbolic links')}
    catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error}
  }
  source = macPath(source); destination = macPath(destination); state = macPath(state)
  if (![source, destination, state].every(path => !/[\0\r\n]/.test(path)) || !destination.endsWith('.app')
    || !separate(source, destination) || !separate(destination, source)
    || !separate(source, state) || !separate(destination, state)) throw new Error('macOS software and machine data paths must be separate')
  const candidate = verifyMacPackage(source)
  if (process.platform === 'darwin' && candidate.arch !== process.arch) throw new Error('Install the native macOS architecture')
  const profile = dirname(state), marker = join(profile, desktopPending), parent = dirname(destination)
  mkdirSync(parent, {recursive: true, mode: 0o700})
  mkdirSync(profile, {recursive: true, mode: 0o700})
  const lock = join(parent, '.' + basename(destination) + '.install.lock')
  try {closeSync(openSync(lock, 'wx', 0o600))} catch (error) {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error}
  privateFile(lock)
  const writer = new DatabaseSync(lock, {allowExtension: false})
  let stage: string | undefined, published = false, marked = false
  try {
    writer.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
    writer.prepare('SELECT name FROM sqlite_schema').all()
    const interrupted = pending(marker, destination)
    const retired = interrupted && [join(interrupted.stage, 'previous.app'), interrupted.recovery]
      .find((path): path is string => path !== null && existsSync(path))
    const current = () => existsSync(destination) ? inspectMacPackage(destination).identity
      : retired && existsSync(retired) ? inspectMacPackage(retired).identity : null
    const previous = current()
    if (interrupted && !existsSync(destination) && previous !== interrupted.previous)
      throw new Error('Interrupted macOS replacement has no verified previous application')
    if (options.expectedInstalled !== undefined && options.expectedInstalled !== previous)
      throw new Error('Installed desktop changed; combine and qualify the current release before replacement')
    stage = mkdtempSync(join(parent, '.berry-stage-'))
    const staged = join(stage, 'Berry.app')
    await operations.copy(source, staged)
    const stagedReceipt = writeMacPackageReceipt(staged, candidate.source)
    if (stagedReceipt.identity !== candidate.identity) throw new Error('macOS candidate changed during staging')
    await operations.verify(staged)
    const host = join(staged, 'Contents/Resources/runtime/host')
    const previousApp = existsSync(destination) ? destination : retired
    if (previousApp && existsSync(previousApp)) {
      await operations.verify(previousApp)
      await verifyDesktopCatalogs(join(previousApp, 'Contents/Resources/runtime/host'), host)
    }
    if (current() !== previous) throw new Error('Installed macOS application changed during preparation')
    // Admission for this profile closes before stopping its incumbent shell.
    // Quit requests still reach that exact installation while the marker exists.
    atomicMetadata(marker, {installation: destination, candidate: candidate.identity, previous, stage,
      recovery: !existsSync(destination) && retired ? retired : null} satisfies Pending)
    marked = true
    await stop(staged)
    const {publication, ...history} = await withDesktopHistory(host, state, candidate.identity, () => {
      if (current() !== previous) throw new Error('Installed macOS application changed before replacement')
      if (!existsSync(destination) && retired && existsSync(retired)) renameSync(retired, destination)
      const backup = join(stage!, 'previous.app')
      if (existsSync(destination)) renameSync(destination, backup)
      try {renameSync(staged, destination)}
      catch (error) {
        if (!existsSync(destination) && existsSync(backup)) renameSync(backup, destination)
        throw error
      }
      published = true
      const installed = inspectMacPackage(destination)
      if (installed.identity !== candidate.identity) throw new Error('Installed macOS bundle differs from its verified candidate')
      atomicMetadata(join(parent, '.' + basename(destination) + '.receipt.json'), {...stagedReceipt, previous})
      return {installed: installed.identity, previous, backup: existsSync(backup) ? backup : null}
    }, {closeReaderBeforePublish: true, ...(options.repack === undefined ? {} : {repack: options.repack})})
    // Release the machine writer fence before restarting. The native entrypoint
    // verifies the resulting shell/runtime; a failed launch retains this backup.
    rmSync(marker)
    if (options.restart) {
      const running = await options.restart(candidate.identity)
      rmSync(stage, {recursive: true, force: true})
      return {candidate: candidate.identity, ...publication, backup: null, ...history, running}
    }
    return {candidate: candidate.identity, ...publication, ...history, stage}
  } finally {
    writer.close()
    // An interrupted marked transaction retains its candidate and prior bundle
    // for a verified retry. Only unadmitted generated staging is disposable here.
    if (stage && !marked && !published) rmSync(stage, {recursive: true, force: true})
  }
}
