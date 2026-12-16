import {lstat, mkdir, open, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises'
import {dirname, isAbsolute, join, relative, resolve, sep, toNamespacedPath} from 'node:path'
import {pathToFileURL} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {homedir} from 'node:os'
import {createInterface} from 'node:readline'
import {stripTypeScriptTypes} from 'node:module'
import {isDeepStrictEqual} from 'node:util'

const reader = createInterface({input: process.stdin, crlfDelay: Infinity})
const lines = reader[Symbol.asyncIterator]()
const first = await lines.next()
if (first.done) throw new Error('Package installation input is missing')
const input = JSON.parse(first.value)
if (!/^[a-zA-Z0-9_-]{43}$/.test(input.key) || typeof input.computer !== 'string' || !['install', 'update', 'remove'].includes(input.action)
  || !['account', 'workspace'].includes(input.storage) || !Number.isSafeInteger(input.revision) || input.revision < 1
  || input.action !== 'remove' && (typeof input.compatibility !== 'string' || !input.compatibility)
  || input.action === 'update' && !/^[a-f0-9]{64}$/.test(input.active)
  || !input.files || typeof input.files !== 'object')
  throw new Error('Invalid package installation')
const within = (root, path) => {
  const value = relative(root, resolve(root, path))
  if (!value || value === '..' || value.startsWith('..' + sep) || isAbsolute(value)) throw new Error('Invalid package file path')
  return join(root, value)
}
const exists = async path => lstat(path).catch(error => {if (error.code !== 'ENOENT') throw error})
// Supplied program bytes belong to the Computer image. Selection, removal and
// revision fences still belong to this runtime; none may mutate the image.
let supplied
if (input.action !== 'remove' && process.env.BERRY_COMPONENTS) {
  const root = process.env.BERRY_COMPONENTS
  if (!isAbsolute(root)) throw new Error('Supplied components require an absolute directory')
  const catalog = JSON.parse(await readFile(join(root, 'catalog.json'), 'utf8'))
  const selected = Object.hasOwn(catalog, input.package) ? catalog[input.package] : undefined
  if (selected?.compatibility === input.compatibility) {
    if (!/^[a-f0-9]{64}$/.test(selected.identity) || typeof selected.command !== 'string'
      || !Number.isSafeInteger(selected.build) || selected.build < 1)
      throw new Error('Invalid supplied component receipt')
    const command = within(root, selected.command)
    if (!(await exists(command))?.isFile()) throw new Error('The supplied component is damaged')
    supplied = {...selected, command}
  }
}
// A native account keeps programs outside document workspaces: project depth
// must not become executable depth for Windows vendor launchers. A sandbox's
// mounted workspace is its persistent storage; its home can be disposable.
// This storage location is independent of the public Package name. Keep accepted
// installation files and receipts reachable without downloading another copy.
const root = join(input.storage === 'workspace' ? process.cwd() : homedir(), '.berry', 'components')
// Managed paths cannot be borrowed links to user documents or another store.
for (const path of [dirname(root), root]) {
  await mkdir(path, {recursive: true, mode: 0o700})
  if (!(await lstat(path)).isDirectory()) throw new Error('Package storage requires a private directory')
}
// Only operations on this installation share a writer. Other runtimes and
// packages in the same account must not wait for its download or extractor.
const lock = join(root, input.key + '.sqlite')
if ((await exists(lock))?.isSymbolicLink()) throw new Error('Invalid package storage journal')
const writer = new DatabaseSync(toNamespacedPath(lock))
writer.exec('CREATE TABLE IF NOT EXISTS installations (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, removed INTEGER NOT NULL)')
const directory = join(root, input.key), packages = join(directory, 'packages'), staging = join(directory, 'staging')
const packagePath = identity => join(packages, Buffer.from(identity, 'hex').toString('base64url'))
// The host supplies the package collector so accepted packages can start offline.
const {collectPackages} = await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(input.files['adapters/distribution/cache.ts'])).toString('base64'))
const collect = async identity => {
  const keep = [identity, ...input.active ? [input.active] : []].map(value => Buffer.from(value, 'hex').toString('base64url'))
  return collectPackages(packages, keep)
}
const controller = new AbortController()
const abort = () => controller.abort(new Error('Package installation was cancelled'))
process.on('SIGTERM', abort); process.on('SIGINT', abort)
void (async () => {
  for await (const line of lines) {
    if (JSON.parse(line).cancel !== true) throw new Error('Invalid package cancellation')
    abort()
  }
})().catch(abort)
const emit = value => process.stdout.write(JSON.stringify(value) + '\n')
try {
  writer.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
  const previous = writer.prepare('SELECT revision, removed FROM installations WHERE id = ?').get(input.key)
  if (previous && (previous.revision > input.revision || previous.revision === input.revision && previous.removed && input.action !== 'remove'))
    throw new Error('This package operation was superseded')
  const held = await exists(directory)
  if (held && !held.isDirectory()) throw new Error('Invalid package installation directory')
  const ownerPath = join(directory, 'owner.json'), pendingOwner = join(directory, 'owner.pending')
  if (held && await exists(ownerPath)) {
    if ((await lstat(ownerPath)).isSymbolicLink()) throw new Error('Invalid package owner')
    const owner = JSON.parse(await readFile(ownerPath, 'utf8'))
    if (owner.key !== input.key || owner.computer !== input.computer) throw new Error('Package files belong to a different Computer')
  } else if (held) {
    // A crash during the first claim can leave only an empty directory or its
    // incomplete marker. Any other files are unowned and cannot be adopted.
    if ((await readdir(directory)).some(name => name !== 'owner.pending')) throw new Error('Package files have no confirmed owner')
    await rm(pendingOwner, {force: true})
  }
  writer.prepare('INSERT INTO installations VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, removed = excluded.removed')
    .run(input.key, input.revision, input.action === 'remove' ? 1 : 0)
  // Persist the fence before any payload write. After a crash, an old request
  // cannot recreate files whose removal was already accepted.
  writer.exec('COMMIT')
  writer.exec('BEGIN EXCLUSIVE')
  const current = writer.prepare('SELECT revision, removed FROM installations WHERE id = ?').get(input.key)
  if (current.revision !== input.revision || current.removed !== (input.action === 'remove' ? 1 : 0))
    throw new Error('This package operation was superseded')
  if (!held && input.action === 'remove') emit({complete: true})
  else {
    if (!held) await mkdir(directory, {mode: 0o700})
    if (!await exists(ownerPath)) {
      const marker = await open(pendingOwner, 'wx', 0o600)
      try {await marker.writeFile(JSON.stringify({key: input.key, computer: input.computer})); await marker.sync()} finally {await marker.close()}
      await rename(pendingOwner, ownerPath)
    }
    if (input.action === 'remove') {
      await rm(directory, {recursive: true})
      emit({complete: true})
    } else if (supplied) {
      emit({complete: true, identity: supplied.identity, build: supplied.build,
        ...input.action === 'install' ? {command: supplied.command} : {updated: false}})
    } else {
      for (const path of [packages, staging]) {
        const held = await exists(path)
        if (held && !held.isDirectory()) throw new Error('Package storage ownership changed')
      }
      const receiptPath = join(directory, 'installed.json'), pending = receiptPath + '.pending', marker = await exists(receiptPath)
      if (marker && !marker.isFile()) throw new Error('Package receipt ownership changed')
      let receipt = marker ? JSON.parse(await readFile(receiptPath, 'utf8')) : undefined
      const installed = receipt ? packagePath(receipt.identity) : null
      if (receipt) {
        if (!/^[a-f0-9]{64}$/.test(receipt.identity) || typeof receipt.command !== 'string'
          || typeof receipt.compatibility !== 'string' || !Number.isSafeInteger(receipt.build) || receipt.build < 1)
          throw new Error('Invalid package receipt')
        if (!(await exists(installed))?.isDirectory()) throw new Error('Package storage ownership changed')
        if (!(await exists(within(installed, receipt.command)))?.isFile())
          throw new Error('The installed package is damaged. Remove it and install it again.')
      }
      // A compatible receipt starts offline. Revalidation selects the next activation.
      const startInstalled = input.action === 'install' && receipt?.compatibility === input.compatibility
      let acquisition
      if (!startInstalled) {
        const endpoint = new URL(input.source)
        if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.username || endpoint.password
          || endpoint.search || endpoint.hash || !/^\/[A-Za-z0-9_-]{43}\/$/.test(endpoint.pathname)) throw new Error('Invalid package transfer capability')
        const request = (path, signal) => fetch(new URL(path, endpoint), {redirect: 'error', signal})
        const after = receipt?.compatibility === input.compatibility ? receipt.build : 0
        const response = await request('package/' + process.platform + '-' + process.arch + '/' + after, controller.signal)
        const program = join(directory, 'program')
        if (response.status === 204) {
          if (!receipt || receipt.compatibility !== input.compatibility) throw new Error('No compatible package release is published')
          await rm(staging, {recursive: true, force: true})
          await rm(pending, {force: true})
        } else {
          await mkdir(program, {recursive: true, mode: 0o700})
          if (!(await lstat(program)).isDirectory()) throw new Error('Invalid package preparation directory')
          // The caller owns the source closure; the receiver confines its paths.
          for (const [path, source] of Object.entries(input.files)) {
            if (typeof source !== 'string') throw new Error('Invalid package preparation source')
            const file = within(program, path)
            await mkdir(dirname(file), {recursive: true})
            if ((await exists(file))?.isSymbolicLink()) throw new Error('Invalid package preparation file')
            await writeFile(file, source, {mode: 0o600})
          }
          const {parseManifest, identity: packageIdentity, chunkLimit, manifestLimit, scanEntries} = await import(pathToFileURL(join(program, 'adapters/distribution/package.ts')).href)
          const read = async (response, limit) => {
            let size = 0
            const chunks = []
            if (!response.body) throw new Error('Package release has no body')
            for await (const chunk of response.body) {
              if ((size += chunk.length) > (response.ok ? limit : 4096)) throw new Error('Package release read exceeds its bound')
              chunks.push(chunk)
            }
            const bytes = Buffer.concat(chunks)
            if (!response.ok) throw new Error(bytes.toString('utf8') || 'Package release read failed')
            return bytes
          }
          const bytes = await read(response, manifestLimit), selected = JSON.parse(response.headers.get('berry-package'))
          if (!selected || selected.compatibility !== input.compatibility || !Number.isSafeInteger(selected.build) || selected.build <= after
            || packageIdentity(bytes) !== selected.identity || !Number.isSafeInteger(selected.executable))
            throw new Error('Package does not match its declared identity or executable')
          const manifest = parseManifest(bytes, process.platform), executable = manifest.entries[selected.executable]
          if (!executable || 'link' in executable) throw new Error('Package executable is absent from its package')
          const identity = selected.identity.slice(7), destination = packagePath(identity), held = await exists(destination)
          if (!held) {
            const {pull} = await import(pathToFileURL(join(program, 'adapters/distribution/pull.ts')).href)
            let reported = 0
            acquisition = await pull({chunk: async (name, signal) => read(await request('chunks/' + name, signal), chunkLimit)}, manifest,
              process.platform, installed, staging, controller.signal, progress => {
                const now = Date.now()
                if (!reported || now - reported >= 500 || progress.completed === progress.total) {
                  emit({stage: 'downloading', ...progress}); reported = now
                }
              })
          }
          emit({stage: 'installing'})
          if (held) {
            if (!held.isDirectory()) throw new Error('Package storage ownership changed')
            // A running or recovered package is immutable. Admit its own bytes in place.
            const started = performance.now(), remaining = new Map()
            let cacheBytes = 0
            for (const entry of manifest.entries) remaining.set(entry.path, entry)
            await scanEntries(destination, process.platform, undefined, controller.signal, entry => {
              if (!isDeepStrictEqual(entry, remaining.get(entry.path))) throw new Error('Staged package entry changed: ' + entry.path)
              remaining.delete(entry.path)
              if ('size' in entry) cacheBytes += entry.size
            })
            if (remaining.size) throw new Error('Staged package entries are missing')
            acquisition = {bytes: 0, cacheBytes, durationMs: performance.now() - started}
            await rm(staging, {recursive: true, force: true})
          }
          controller.signal.throwIfAborted()
          const command = relative(destination, within(destination, executable.path))
          const next = {identity, command, build: selected.build, compatibility: selected.compatibility}
          if ((await exists(pending))?.isSymbolicLink()) throw new Error('Package receipt ownership changed')
          // Record the pending publication before exposing a new package directory.
          // Offline startup can then preserve it across a failure of the final rename.
          const marker = await open(pending, 'w', 0o600)
          try {await marker.writeFile(JSON.stringify(next)); await marker.sync()} finally {await marker.close()}
          if (!held) {
            await mkdir(packages, {recursive: true, mode: 0o700})
            await rename(staging, destination)
          }
          await rename(pending, receiptPath)
          receipt = next
        }
        await rm(program, {recursive: true, force: true})
      }
      if (!startInstalled || !await exists(pending)) await collect(receipt.identity)
      emit({complete: true, build: receipt.build, acquisition, ...input.action === 'install'
        ? {command: within(packagePath(receipt.identity), receipt.command), identity: receipt.identity}
        : {updated: acquisition !== undefined || receipt.identity !== input.active}})
    }
  }
} finally {
  // This compact receipt fences delayed installation requests after removal.
  // It owns no payload, download cache or copy of the runtime config.
  // SQLite can roll back automatically on a full disk. Its transaction state
  // must not be shadowed here: a second COMMIT would hide the original failure.
  try {if (writer.isTransaction) writer.exec('COMMIT')}
  finally {
    writer.close(); process.off('SIGTERM', abort); process.off('SIGINT', abort)
    reader.close(); process.stdin.destroy()
  }
}
