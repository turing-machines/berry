import {dirname, join, resolve, sep} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {lstatSync, existsSync, readFileSync, readSync, closeSync, openSync, linkSync, renameSync, rmSync, mkdirSync} from 'node:fs'
import {createHash, randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {deployDesktop, inspectDesktop} from './desktop-deploy.ts'
import {verifyUICatalogs} from './ui-catalogs.ts'

if (process.argv[1] === fileURLToPath(import.meta.url))
  throw new Error('Use npm run desktop -- --source <verified-distribution>')

// One native owner verifies before stopping Berry, then holds the staged
// reader's SQLite transaction until replacement publishes its receipt.
export async function updateDesktop(source: string, destination: string, state: string, stop: () => void, expectedHead?: string, expectedInstalled?: string, repack = false) {
  source = resolve(source); destination = resolve(destination); state = resolve(state)
  if (source === destination || source.startsWith(destination + sep) || destination.startsWith(source + sep))
    throw new Error('Desktop paths must be separate')
  if (state === destination || state.startsWith(destination + sep) || state === source || state.startsWith(source + sep))
    throw new Error('Machine data must be outside the desktop distribution')
  if (expectedInstalled !== undefined && !/^sha256:[a-f0-9]{64}$/.test(expectedInstalled)) throw new Error('Invalid installed desktop identity')
  const requireInstalled = () => {
    if (expectedInstalled === undefined) return
    const identity = 'sha256:' + createHash('sha256').update(readFileSync(join(destination, '.berry-desktop-files.json'))).digest('hex')
    if (identity !== expectedInstalled) throw new Error('Installed desktop changed; combine and qualify the current release before replacement')
  }
  const started = performance.now(), candidate = inspectDesktop(source)
  await verifyDesktopCatalogs(join(destination, 'resources/runtime/host'), join(source, 'resources/runtime/host'))
  const verifiedMs = performance.now() - started
  requireInstalled()
  stop()
  const replacing = performance.now()
  const {publication: changed, ...receipt} = await withDesktopHistory(join(source, 'resources/runtime/host'), state, candidate,
    () => deployDesktop(source, destination, false, candidate), {...(expectedHead === undefined ? {} : {expectedHead}),
      beforePublish: requireInstalled, repack})
  return {candidate, changed, ...receipt, verifiedMs, installMs: performance.now() - replacing}
}

export async function verifyDesktopCatalogs(previousHost: string, candidateHost: string): Promise<void> {
  const installedCatalog = join(previousHost, 'adapters/json-render/dist')
  if (existsSync(join(installedCatalog, 'catalog.json')))
    await verifyUICatalogs(installedCatalog, join(candidateHost, 'adapters/json-render/dist'),
      pathToFileURL(join(candidateHost, 'adapters/json-render/catalog.ts')).href)
}

// OS-specific payload writers borrow this one compatibility and writer-fence
// owner. They never translate History or acquire a second machine writer.
export async function withDesktopHistory<T>(host: string, state: string, candidate: string, publish: () => T | Promise<T>,
  options: Readonly<{expectedHead?: string; repack?: boolean; beforePublish?: () => void; closeReaderBeforePublish?: boolean}> = {}) {
  let present = true
  try {lstatSync(state)}
  catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; present = false}
  const {RuntimeCompatibility} = await import(pathToFileURL(join(host, 'composition/runtime-compatibility.ts')).href)
  let guard: DatabaseSync | undefined, reader: InstanceType<typeof RuntimeCompatibility> | undefined
  let packed: string | undefined, conversion: unknown, backup: string | undefined
  try {
    if (present) {
      const file = openSync(state, 'r'), header = Buffer.alloc(20)
      try {readSync(file, header, 0, header.length, 0)} finally {closeSync(file)}
      if (header[18] === 2 || header[19] === 2) {
        // A forced exit can leave committed WAL pages. Only the verified
        // candidate's ordinary storage owner recovers them under its writer
        // exclusion; no History operation, component or Control is activated.
        // The following read-only inspection acquires its own fence before
        // replacement and observes every commit accepted before that fence.
        const {FileStore} = await import(pathToFileURL(join(host, 'adapters/stores/file.ts')).href)
        await new FileStore(state).close()
      }
    }
    {
      // Keep the stable sidecar fence even when a bundle writer must close its
      // staged reader before moving that reader's application directory.
      mkdirSync(dirname(state), {recursive: true, mode: 0o700})
      try {closeSync(openSync(state + '.lock', 'wx', 0o600))}
      catch (error) {if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error}
      guard = new DatabaseSync(state + '.lock', {readOnly: true, allowExtension: false})
      guard.exec('PRAGMA busy_timeout=0; BEGIN')
      guard.prepare('SELECT name FROM sqlite_schema').all()
      if (!present && existsSync(state)) throw new Error('Machine history appeared during installation; inspect the new owner before retrying')
      if (present && options.repack) {
        const probe = new DatabaseSync(state, {readOnly: true, allowExtension: false})
        let version: unknown
        try {version = probe.prepare('PRAGMA user_version').get()!.user_version} finally {probe.close()}
        // The candidate's repacker names the earlier layouts it converts.
        const {repackHistory, repackedLayouts} = await import(pathToFileURL(join(host, 'composition/history-repack.ts')).href)
        if (repackedLayouts.includes(version)) {
          packed = state + '.repacked-' + randomUUID()
          conversion = await repackHistory(state, packed)
        }
      }
    }
    reader = present ? await RuntimeCompatibility.open(packed ?? state) : undefined
    // Check again while the existing SQLite writer exclusion is held. Another
    // delivery may have completed between candidate verification and this lock.
    options.beforePublish?.()
    if (!reader && options.expectedHead !== undefined) throw new Error('The prepared machine history is missing')
    const compatibility = reader ? reader.inspect(candidate, options.expectedHead) : null
    if (packed) {
      // The staged reader has verified the same exact commits and original
      // content. Retain the writer fence, release file handles, preserve the
      // original inode, then publish by a single same-volume rename.
      await reader!.close(); reader = undefined
      backup = state + '.before-pages-' + randomUUID()
      linkSync(state, backup)
    }
    if (options.closeReaderBeforePublish) {await reader?.close(); reader = undefined}
    const publication = await publish()
    if (packed) {renameSync(packed, state); rmSync(packed + '.lock', {force: true}); packed = undefined}
    return {publication, compatibility, ...(conversion ? {conversion, backup} : {})}
  } finally {
    await reader?.close()
    guard?.close()
    if (packed) {rmSync(packed, {force: true}); rmSync(packed + '.lock', {force: true})}
  }
}
