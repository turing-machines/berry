import {execFile, spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdir, open, readFile, realpath, rm, stat, writeFile} from 'node:fs/promises'
import {once} from 'node:events'
import {findPackageJSON} from 'node:module'
import {setTimeout as wait} from 'node:timers/promises'
import {basename, dirname, join, resolve} from 'node:path'
import {promisify} from 'node:util'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {replaceFile} from '../adapters/files/replace.ts'
import {databaseLease, databaseLeaseHeld} from '../adapters/storage/sqlite-lease.ts'
import {syncDirectory} from '../adapters/files/directory-sync.ts'
import {directoryName} from '../utils/directory-name.ts'
import {installedBuild, type Build} from '../host/build.ts'
import {readCommand, type Invocation} from './arguments.ts'
import {commands, options} from './help.ts'
import {cliNotice, Progress, reportFailure} from './output.ts'
import {interactive, prompt} from './prompt.ts'
import {LocalEndpoint} from './local-endpoint.ts'
import {startLocalProcess} from './local-process.ts'

// The installation module sits under cli/ in source and in the package.
export const packageRoot = fileURLToPath(new URL('../', import.meta.url))
export const defaultPackage = 'agents/code'
const installationTimeout = 10 * 60 * 1000
const execute = promisify(execFile)
const commandCheckInterval = 60 * 60 * 1000
const interruptQuestion = 'Some local work cannot resume after a restart. Interrupt it and update now? [y/N] (Enter keeps the update queued)'
const binary = process.platform === 'win32' ? 'node.exe' : 'node'
const bootstrapDirectory = 'download'
type Update = Readonly<{installed: Build} | {pending: Build}>
type Pending = Readonly<{directory: string; profile: string}>
type ConfirmUpdate = (current: Build, candidate: Build) => Promise<boolean>

export async function cliVersion(command: string, root = packageRoot): Promise<string> {
  const build = await installedBuild(resolve(root, '../../..'))
  return build ? `${command} build ${build.build} (${build.revision.slice(0, 12)})` : command + ' (unversioned)'
}

async function save(path: string, value: string, signal: AbortSignal, mode = 0o600): Promise<void> {
  const temporary = path + '.' + randomUUID()
  try {
    await writeFile(temporary, value, {mode, flush: true, signal})
    await replaceFile(temporary, path, signal)
    await syncDirectory(dirname(path))
  } finally {await rm(temporary, {force: true})}
}

async function selected(base: string): Promise<string> {
  const name = (await readFile(join(base, 'current'), 'utf8')).trim()
  directoryName(name)
  return join(base, name)
}

// Relaunch the Berry command declared by the installed package.
export async function berryEntry(directory: string): Promise<string> {
  const root = join(directory, 'node_modules/@berry/cli')
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const entry = manifest.bin?.berry
  if (typeof entry !== 'string' || !/^(?:\.\/)?[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.js$/.test(entry)) throw new Error('Invalid installed Berry command')
  return join(root, entry)
}

// The outgoing managed host owns its argv, environment and working directory.
// Keep them in the process, including credentials supplied only at launch.
export async function localHostRestart() {
  if (!process.connected) return
  const entry = await realpath(process.argv[1]!)
  const manifest = findPackageJSON(pathToFileURL(entry).href, import.meta.url)
  if (!manifest) return
  // Node's package lookup may return an extended-length Windows path while
  // argv points to the same executable through its ordinary drive path.
  const running = resolve(dirname(await realpath(manifest)), '../../..')
  if (!await installedBuild(running) || await berryEntry(running) !== entry) return
  return async () => {
    // The updater holds the profile through store inspection. The replacement's
    // startup budget starts only after the selected build is available.
    await LocalEndpoint.withProfile(AbortSignal.timeout(installationTimeout), async access => {
      if (access) return
      const current = await selected(dirname(running))
      await startLocalProcess({entry: await berryEntry(current), binary: join(current, binary), args: process.argv.slice(2),
        log: LocalEndpoint.log}, AbortSignal.timeout(LocalEndpoint.restartTimeout))
    })
  }
}

// Publish and retire launchers using the same package manifest and exact bytes.
async function launchers(directory: string, base: string) {
  const manifest = JSON.parse(await readFile(join(directory, 'node_modules/@berry/cli/package.json'), 'utf8'))
  return Object.keys(manifest.bin).map(name => {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error('Invalid CLI command')
    const file = name + (process.platform === 'win32' ? '.cmd' : '')
    const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
    const script = process.platform === 'win32'
      ? '@echo off\r\nsetlocal DisableDelayedExpansion\r\nset "berry_build="\r\nset /p berry_build=<"' + join(base, 'current').replaceAll('%', '%%') + '"\r\nif not defined berry_build exit /b 1\r\n'
        + '"' + base.replaceAll('%', '%%') + '\\%berry_build%\\' + name + '.cmd" %*\r\n'
      : '#!/bin/sh\nIFS= read -r berry_build < ' + quote(join(base, 'current')) + ' || exit 1\n'
        + 'exec ' + quote(base) + '/"$berry_build"/' + name + ' "$@"\n'
    return {file, script}
  })
}

// Bootstrap and subsequent updates publish the same pointer. Executable trees
// remain immutable, including the tree held by an already running local host.
export async function installCLI(directory: string, bin: string, signal: AbortSignal): Promise<void> {
  directory = resolve(directory); bin = resolve(bin)
  const candidate = await installedBuild(directory)
  if (!candidate) throw new Error('The CLI package has no build identity')
  const base = dirname(directory)
  await mkdir(bin, {recursive: true})
  const release = await databaseLease(join(base, 'update.lock'), signal)
  try {
    // Bootstrap creates the first selection. Reinstallation repairs discovery
    // from that selection and leaves every later transition to the updater.
    const current = await selected(base).catch(error => {if (error.code !== 'ENOENT') throw error})
    const installed = current ? await installedBuild(current) : candidate
    if (!installed) throw new Error('The selected CLI package has no build identity')
    const {readRepositorySource} = await import('../adapters/distribution/feed.ts')
    const repository = current ? undefined : await readRepositorySource(join(directory, 'repository.json'))
    for (const {file, script} of await launchers(current ?? directory, base)) await save(join(bin, file), script, signal, 0o755)
    if (repository) {
      await save(join(base, 'repository.json'), JSON.stringify(repository), signal)
      await save(join(base, 'current'), basename(directory) + '\n', signal)
    }
    if (installed.build >= candidate.build) return
  } finally {release()}
  await updateCLI(base, signal)
}

async function pendingUpdate(base: string): Promise<Pending | undefined> {
  try {
    const pending = JSON.parse(await readFile(join(base, 'pending'), 'utf8'))
    directoryName(pending.directory)
    if (typeof pending.profile !== 'string' || resolve(pending.profile) !== pending.profile) throw new Error('Invalid pending CLI update')
    return pending
  } catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error}
}

// Both foreground activation and deferred activation hold the installation
// lease. The profile lease fences local startup through inspection and selection.
async function activate(base: string, pending: Pending, signal: AbortSignal, interrupt?: ConfirmUpdate, progress?: Progress): Promise<Update> {
  const directory = join(base, pending.directory)
  const candidate = await installedBuild(directory)
  if (!candidate) throw new Error('The prepared CLI has no build identity')
  const current = await selected(base)
  const installed = await installedBuild(current)
  if (!installed) throw new Error('The selected CLI has no build identity')
  if (installed.build >= candidate.build) return {installed}
  if (resolve(LocalEndpoint.directory) !== pending.profile) throw new Error('This update is waiting for the local runtime in ' + pending.profile)
  const applied = await LocalEndpoint.whileStopped(signal, async store => {
    // Decode saved work with the candidate's own reader before publishing it.
    progress?.start('Checking saved sessions with Berry build ' + candidate.build + '…')
    await execute(join(directory, binary), [await berryEntry(directory), '--inspect-store', store], {windowsHide: true, signal})
    progress?.start('Activating Berry build ' + candidate.build + '…')
    await save(join(base, 'current'), pending.directory + '\n', signal)
  }, interrupt && (() => interrupt(installed, candidate)))
  return applied ? {installed: candidate} : {pending: candidate}
}

// A detached owner survives the initiating terminal. The OS lease prevents
// repeated invocations from accumulating watchers for the same installation.
async function startUpdateWorker(base: string, signal: AbortSignal, prepare = false) {
  // A retiring activation worker only observes durable pending updates. A
  // launcher probe still needs a writer to prepare its candidate after it exits.
  if (!prepare && databaseLeaseHeld(join(base, 'worker.lock'))) return
  const current = await selected(base)
  const log = await open(join(base, 'update.log'), 'a', 0o600)
  try {
    const child = spawn(join(current, binary), [import.meta.filename, base, ...(prepare ? ['prepare'] : [])],
      {detached: true, windowsHide: true, stdio: ['ignore', 'ignore', log.fd, 'ipc']})
    const done = new AbortController()
    const ready = AbortSignal.any([signal, done.signal, AbortSignal.timeout(15000)])
    try {
      await Promise.race([once(child, 'message', {signal: ready}), once(child, 'exit', {signal: ready}).then(() => {
        throw new Error('The CLI update worker stopped before accepting the update. See ' + join(base, 'update.log'))
      })])
    } finally {
      done.abort()
      if (child.connected) child.disconnect()
      child.unref()
    }
  } finally {await log.close()}
}

async function finishPending(base: string, pending: Pending, signal: AbortSignal, interrupt?: ConfirmUpdate, progress?: Progress) {
  let result: Update
  try {result = await activate(base, pending, signal, interrupt, progress)}
  catch (error) {
    // A rejected candidate must not prevent a later corrected release. An
    // interrupted attempt retains the prepared bytes and its durable intent.
    if (!signal.aborted && resolve(LocalEndpoint.directory) === pending.profile) await rm(join(base, 'pending'), {force: true})
    throw error
  }
  if ('installed' in result) await rm(join(base, 'pending'), {force: true})
  else await startUpdateWorker(base, signal)
  return result
}

export async function updateCLI(base: string, signal: AbortSignal,
  offer?: {check: 'always' | 'hourly'; confirm: ConfirmUpdate}, progress?: Progress, interrupt?: ConfirmUpdate): Promise<Update> {
  progress?.start('Waiting for CLI update lock…')
  // Shell joins an activation already in progress before choosing which build
  // to run. Only the opportunistic check on other commands can leave early.
  const lockTimeout = offer?.check === 'hourly' ? 2000 : installationTimeout
  const release = await databaseLease(join(base, 'update.lock'), AbortSignal.any([signal, AbortSignal.timeout(lockTimeout)]))
  try {
    const pending = await pendingUpdate(base)
    if (pending && (!offer || offer.check === 'always' && pending.profile === resolve(LocalEndpoint.directory)))
      return await finishPending(base, pending, signal, interrupt, progress)
    const current = await selected(base), build = await installedBuild(current)
    if (!build) throw new Error('The selected CLI package has no build identity')
    if (pending) return {installed: build}
    const checked = join(base, 'checked')
    if (offer?.check === 'hourly') {
      const last = await stat(checked, {throwIfNoEntry: false})
      if (last && Date.now() - last.mtimeMs < commandCheckInterval) return {installed: build}
    }
    progress?.start('Checking CLI updates…')
    // An offer needs several signed metadata requests. Give discovery
    // its own deadline after acquiring the lock, separate from installation.
    const checking = offer ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : signal
    // A failed/offline lookup is also rate limited across short-lived commands.
    await save(checked, '', checking)
    const {Feed} = await import('../adapters/distribution/feed.ts')
    const {packageTarget, targetPlatform} = await import('../adapters/distribution/release.ts')
    const feed = await Feed.open(join(base, 'repository.json'), join(base, 'metadata'))
    const target = packageTarget(process.platform, process.arch)
    const candidate = await feed.latest('cli', target, build.build, checking)
    if (!candidate) return {installed: build}
    if (offer && !await offer.confirm(build, candidate)) return {installed: build}
    progress?.start('Fetching CLI update manifest…')
    const platform = targetPlatform(target), {manifest} = await feed.manifest(candidate.identity, platform, signal)
    // The archive bootstraps machines without Berry. Updates acquire only its
    // native tree; revalidate links after removing the published root prefix.
    const {manifestSubtree} = await import('../adapters/distribution/package.ts')
    const runtime = manifestSubtree(manifest, 'runtime')
    // The released bootstrap may still execute download/node.exe while its
    // background update starts. Only the updater writes this resumable tree.
    const temporary = join(base, 'update.partial')
    const {pull} = await import('../adapters/distribution/pull.ts')
    await pull(feed, runtime, platform, current, temporary, signal,
      ({completed, total}, phase) => progress?.start(phase === 'reuse' ? 'Verifying installed files…' : 'Assembling changed files…',
        total ? completed / total : 1))
    const name = candidate.build + '-' + randomUUID(), directory = join(base, name)
    progress?.start('Verifying Berry runtime…')
    const actual = await installedBuild(temporary)
    if (actual?.build !== candidate.build || actual.revision !== candidate.revision)
      throw new Error('The CLI package differs from its authenticated release')
    progress?.start('Installing Berry runtime…')
    // Failed/interrupted pulls keep verified files for the next attempt. Only
    // a complete runnable tree leaves this disposable directory.
    await replaceFile(temporary, directory, signal)
    await syncDirectory(base)
    const prepared = {directory: name, profile: resolve(LocalEndpoint.directory)}
    await save(join(base, 'pending'), JSON.stringify(prepared), signal)
    return await finishPending(base, prepared, signal, interrupt, progress)
  } finally {release()}
}

export async function readCLICommand(args: readonly string[], root = packageRoot): Promise<Invocation | undefined> {
  const directory = resolve(root, '../../..')
  if (args.length === 3 && args[0] === '--relocate-install' && await installedBuild(directory)) {
    const source = resolve(args[1]!), destination = resolve(args[2]!)
    const signal = AbortSignal.timeout(installationTimeout)
    await LocalEndpoint.withProfile(signal, async access => {
      const current = await selected(source)
      if (!await installedBuild(current)) throw new Error('The previous Berry installation has no build identity')
      if (await stat(destination, {throwIfNoEntry: false})) throw new Error('The destination already exists: ' + destination)
      const idle = async () => {
        if (databaseLeaseHeld(join(source, 'update.lock')) || databaseLeaseHeld(join(source, 'worker.lock'))) throw new Error('A Berry update is still running')
      }
      await idle()
      const previous = await launchers(current, source)
      if (access && !await LocalEndpoint.stop(signal, {access, idleOnly: true})) throw new Error('Finish active local sessions before moving Berry')
      // Windows refuses the rename while SQLite holds a file inside the old tree.
      // Fence host startup here and recheck the updater on each attempted rename.
      await replaceFile(source, destination, signal, idle)
      for (const {file, script} of previous) {
        const path = join(destination, 'bin', file)
        if ((await stat(path, {throwIfNoEntry: false}))?.isFile() && await readFile(path, 'utf8') === script) await rm(path)
      }
    })
    return
  }
  // Released updaters launch this exact command in their staging tree before
  // moving the selection. The candidate owns the check, including on upgrades
  // from launchers which predate its session or storage format.
  if (args.length === 2 && args[0] === '--inspect-store' && await installedBuild(directory)) {
    await LocalEndpoint.inspectStore(args[1]!, AbortSignal.timeout(installationTimeout))
    return
  }
  if (args.length === 1 && args[0] === '--help' && basename(directory) === bootstrapDirectory && await installedBuild(directory)) {
    const signal = AbortSignal.timeout(25000)
    // This launcher probe cannot commit the selection or restart the host.
    // A live placement belongs to the activation worker for the whole change.
    const inspected = await LocalEndpoint.withProfile(signal, async access => {
      if (access) return false
      await LocalEndpoint.inspectStore(LocalEndpoint.store, signal)
      return true
    })
    if (!inspected) {
      await startUpdateWorker(dirname(directory), signal, true)
      throw new Error('Update queued. Berry will update automatically when local work can stop safely.')
    }
  }
  if (args[0] === '--install') {
    if (args.length !== 2) throw new Error('Expected the CLI command directory')
    await installCLI(directory, args[1]!, AbortSignal.timeout(installationTimeout))
    return
  }
  let invocation: Invocation | undefined
  try {
    invocation = !args.length && process.stdin.isTTY && process.stdout.isTTY
      ? {command: 'shell', args: [], options: new Map()}
      : await readCommand(args, commands, options, () => cliVersion('berry', root))
  }
  finally {
    // An explicit update owns activation. Every other launch can revive deferred
    // work after a restart, including help, usage errors and noninteractive commands.
    if (invocation?.command !== 'update' && invocation?.command !== 'runtime current') {
      const base = dirname(directory)
      if (basename(directory) !== bootstrapDirectory && await stat(join(base, 'pending'), {throwIfNoEntry: false})
        && !databaseLeaseHeld(join(base, 'update.lock')) && !databaseLeaseHeld(join(base, 'worker.lock')) && await installedBuild(directory)) {
        const signal = AbortSignal.timeout(15000)
        const release = await databaseLease(join(base, 'update.lock'), signal)
        try {if ((await pendingUpdate(base))?.profile === resolve(LocalEndpoint.directory)) await startUpdateWorker(base, signal)}
        finally {release()}
      }
      if (invocation && await offerCLIUpdate(args, invocation, directory)) invocation = undefined
    }
  }
  return invocation
}

async function confirmUpdate(current: Build, candidate: Build, question: string, signal: AbortSignal): Promise<boolean> {
  console.error('Berry update available: build ' + current.build + ' → ' + candidate.build + '.')
  return /^y(es)?$/i.test((await prompt(question, signal)).trim())
}

async function offerCLIUpdate(args: readonly string[], invocation: Invocation, directory: string): Promise<boolean> {
  if (!interactive(invocation.options) || !process.stdout.isTTY || process.env.BERRY_AUTO_UPDATE === '0') return false
  const build = await installedBuild(directory)
  if (!build) return false
  const base = dirname(directory), abort = new AbortController(), progress = new Progress(invocation.options)
  const interrupt = () => {process.exitCode = 130; abort.abort(new Error('Client interrupted'))}
  const terminate = () => {process.exitCode = 143; abort.abort(new Error('Client terminated'))}
  process.once('SIGINT', interrupt); process.once('SIGTERM', terminate)
  let updating = false
  try {
    const signal = abort.signal
    const ask = async (current: Build, candidate: Build, question: string) => {
      progress.stop()
      try {
        updating = await confirmUpdate(current, candidate, question, AbortSignal.any([signal, AbortSignal.timeout(installationTimeout)]))
        return updating
      }
      catch (error) {abort.abort(error); throw error}
    }
    const confirm: ConfirmUpdate = (current, candidate) =>
      ask(current, candidate, 'Update now? [y/N] (Enter to skip and run build ' + current.build + ')')
    const result = await updateCLI(base, signal, {check: args.length ? 'hourly' : 'always', confirm}, progress,
      (current, candidate) => ask(current, candidate, interruptQuestion))
    progress.stop()
    if ('pending' in result) {
      console.error('Running Berry build ' + build.build + '. Build ' + result.pending.build + ' is queued until local work can stop safely.')
      return false
    }
    const {installed} = result
    if (installed.build === build.build) return false
    console.error('Using Berry build ' + installed.build + '.')
    const current = await selected(base)
    // The replacement continues this launch. It must not check or prompt twice.
    const child = spawn(join(current, binary), [await berryEntry(current), ...args],
      {windowsHide: true, stdio: 'inherit', signal: abort.signal, env: {...process.env, BERRY_AUTO_UPDATE: '0'}})
    process.exitCode = await new Promise<number>((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (code, signal) => resolve(code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1)))
    })
    return true
  } catch (error) {
    progress.stop()
    if (abort.signal.aborted) {reportFailure(abort.signal.reason); return true}
    if ((await installedBuild(await selected(base)))?.revision !== build.revision) {
      console.error('Berry was updated, but could not continue: ' + cliNotice(error))
      process.exitCode = 1
      return true
    }
    if (updating) console.error('Could not update Berry: ' + cliNotice(error) + '\nContinuing with the installed version.')
    else if (!args.length) console.error('Could not check for updates. Using Berry build ' + build.build + '.')
    return false
  } finally {
    progress.stop()
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', terminate)
  }
}

export async function updateInstalledCLI(root: string, signal: AbortSignal, progress?: Progress, interactive = !!(process.stdin.isTTY && process.stderr.isTTY)) {
  signal = AbortSignal.any([signal, AbortSignal.timeout(installationTimeout)])
  const directory = resolve(root, '../../..')
  if (!await installedBuild(directory)) throw new Error('Use the package manager that installed Berry to update it')
  try {
    return await updateCLI(dirname(directory), signal, undefined, progress, interactive ? (current, candidate) => {
      progress?.stop()
      return confirmUpdate(current, candidate, interruptQuestion, signal)
    } : undefined)
  } catch (error) {
    if (signal.reason?.name === 'TimeoutError')
      throw new Error('Berry update timed out. Run berry update again to resume.', {cause: error})
    throw error
  }
}

if (import.meta.main) {
  const base = process.argv[2]!
  const prepare = process.argv[3] === 'prepare'
  const release = prepare ? undefined : await databaseLease(join(base, 'worker.lock'), AbortSignal.timeout(10000))
  try {
    process.send?.('ready')
    if (prepare) await updateCLI(base, AbortSignal.timeout(installationTimeout))
    else for (;;) {
      const signal = AbortSignal.timeout(installationTimeout)
      const unlock = await databaseLease(join(base, 'update.lock'), signal)
      try {
        const pending = await pendingUpdate(base)
        if (!pending || 'installed' in await finishPending(base, pending, signal)) break
      } finally {unlock()}
      await wait(5000)
    }
  } finally {release?.()}
}
