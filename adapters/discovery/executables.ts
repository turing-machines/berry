import {lstat, opendir, realpath, open} from 'node:fs/promises'
import {constants, type BigIntStats} from 'node:fs'
import {createHash} from 'node:crypto'
import {posix, win32} from 'node:path'
import {Content} from '../../runtime/memory/content.ts'
import {capture} from '../../runtime/memory/value.ts'
import {resolveEntrypoint} from './entrypoints.ts'
import {validLocations, type Locations} from './search-paths.ts'

export type RuntimeProfile = Readonly<{
  id: string
  title: string
  commands: Readonly<Record<string, readonly string[]>>
  args: readonly string[]
  // npm packages whose Windows cmd-shims start their Node bin; resolution checks the declared package bin.
  packages?: readonly string[]
  // Directories this program's own installers use, in every execution scope.
  locations?: Locations
}>
export type DiscoveryScope = Readonly<{
  platform: string
  paths: readonly string[]
  workspace: string
}>
export type RuntimeCandidate = Readonly<{
  id: string
  profile: string
  title: string
  platform: string
  path: string
  resolved: string
  args: readonly string[]
  link?: string
  interpreter?: 'node'
  observation: Readonly<{device: string; inode: string; bytes: string; modified: string; changed: string}>
}>

// How a reviewed entrypoint starts: a Node script on the given Node runtime,
// anything else as the program itself.
export function entrypointLaunch(candidate: RuntimeCandidate, node: string): Readonly<{command: string; args: readonly string[]}> {
  return candidate.interpreter === 'node' ? {command: node, args: [candidate.resolved, ...candidate.args]} : {command: candidate.path, args: candidate.args}
}

// Whether an observed entrypoint is the approved installation updated in place:
// the same command still starts the same kind of entrypoint from the same
// installation directory. Self-updating installers rewrite the file there or
// switch the command to a versioned file beside it. Anything else, including
// a command that now leads into another directory, is a different installation.
export function sameInstallation(approved: RuntimeCandidate, current: RuntimeCandidate): boolean {
  const path = approved.platform === 'win32' ? win32 : posix
  return approved.profile === current.profile && approved.platform === current.platform && approved.path === current.path
    && approved.interpreter === current.interpreter && path.dirname(approved.resolved) === path.dirname(current.resolved)
}

export function validateProfiles(profiles: readonly RuntimeProfile[], platform: string): void {
  const path = platform === 'win32' ? win32 : posix
  if (profiles.length > 64 || new Set(profiles.map(profile => profile.id)).size !== profiles.length)
    throw new Error('Discovery requires at most 64 distinct supported profiles')
  for (const profile of profiles) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(profile.id) || !profile.title.trim() || profile.title.length > 200
      || profile.args.length > 16 || profile.args.some(arg => typeof arg !== 'string' || arg.length > 1024 || arg.includes('\0'))
      || profile.packages !== undefined && (!Array.isArray(profile.packages) || profile.packages.length > 8
        || profile.packages.some(name => typeof name !== 'string' || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]{0,213}$/.test(name)))
      || profile.locations !== undefined && !validLocations(profile.locations))
      throw new Error('Invalid runtime discovery profile')
    const commands = profile.commands[platform] ?? []
    if (commands.length > 8 || commands.some(command => !command || path.basename(command) !== command
      || command === '.' || command === '..' || command.includes('\0')))
      throw new Error('Invalid runtime discovery command')
  }
}

// A discovery result describes an entrypoint, not its dependencies, identity,
// credentials or protocol compatibility. Review and handshake are separate.
export async function discoverRuntimes(profiles: readonly RuntimeProfile[], scope: DiscoveryScope, signal: AbortSignal) {
  signal.throwIfAborted()
  // Type-level readonly does not capture inputs across filesystem waits.
  // Reuse the platform's JSON snapshot law before validating or yielding.
  profiles = capture(profiles, Number.MAX_SAFE_INTEGER) as typeof profiles
  scope = capture(scope, Number.MAX_SAFE_INTEGER) as DiscoveryScope
  if (scope.platform !== process.platform) throw new Error('Discovery must run in the selected runtime execution scope')
  const path = scope.platform === 'win32' ? win32 : posix
  const absolute = (value: string) => scope.platform === 'win32' ? /^[a-z]:[\\/]/i.test(value) : path.isAbsolute(value)
  // An explicitly supplied workspace may be a WSL share. Search locations
  // remain local drive paths; this does not enumerate network shares.
  if (!path.isAbsolute(scope.workspace)) throw new Error('Discovery requires an absolute workspace boundary')
  validateProfiles(profiles, scope.platform)
  const inside = (root: string, candidate: string) => {
    const relative = path.relative(root, candidate)
    return !relative || relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
  }
  // Windows and default macOS volumes match names regardless of case.
  const fold = scope.platform === 'linux' ? (name: string) => name : (name: string) => name.toLowerCase()
  const workspace = await realpath(scope.workspace)
  const eligible = [...new Set(scope.paths.filter(absolute).map(directory => path.normalize(directory)))]
  const directories = eligible.slice(0, 128)
  const candidates: RuntimeCandidate[] = []
  let inaccessible = 0, truncated = eligible.length > directories.length
  for (const directory of directories) {
    signal.throwIfAborted()
    if (inside(scope.workspace, directory)) continue
    let physical: string
    try {physical = await realpath(directory)}
    catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') inaccessible++; continue}
    if (inside(workspace, physical)) continue
    // One listing per directory, not one lookup per command: the search path
    // is long and the catalog grows, while a directory is read only once.
    const names = new Set<string>()
    try {
      const listing = await opendir(physical)
      for await (const entry of listing) {
        if (names.size >= 65536) {truncated = true; break}
        names.add(fold(entry.name))
      }
    } catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') inaccessible++; continue}
    for (const profile of profiles) for (const command of profile.commands[scope.platform] ?? []) {
      if (!names.has(fold(command))) continue
      signal.throwIfAborted()
      if (candidates.length >= 128) return Object.freeze({candidates: Object.freeze(candidates), incomplete: true, inaccessible})
      const location = path.join(directory, command)
      try {
        const entry = await resolveEntrypoint(location, profile, scope.platform, path)
        if (!entry || inside(workspace, entry.resolved)) continue
        const file = await lstat(entry.resolved, {bigint: true})
        // Current standalone Codex binaries exceed 256 MiB. Discovery reads
        // metadata only; explicit review still streams a bounded 512 MiB file.
        if (!file.isFile() || file.isSymbolicLink() || file.size === 0n || file.size > 536_870_912n) continue
        if (scope.platform !== 'win32' && !entry.interpreter && !(file.mode & 0o111n)) continue
        const observation = Object.freeze({device: String(file.dev), inode: String(file.ino), bytes: String(file.size), modified: String(file.mtimeNs), changed: String(file.ctimeNs)})
        const value = {profile: profile.id, title: profile.title, platform: scope.platform, path: location, resolved: entry.resolved,
          args: profile.args, observation, ...(entry.link === undefined ? {} : {link: entry.link}),
          ...(entry.interpreter ? {interpreter: entry.interpreter} : {})}
        candidates.push(Object.freeze({id: new Content(value, Number.MAX_SAFE_INTEGER).ref, ...value}))
      } catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') inaccessible++}
    }
  }
  signal.throwIfAborted()
  return Object.freeze({candidates: Object.freeze(candidates), incomplete: truncated || inaccessible > 0, inaccessible})
}

// Called after a person chooses the observed candidate. Pin only bytes that
// were actually read; a digest of this entrypoint is not a dependency-closure
// attestation for a borrowed runtime. No version command or login is executed.
export async function inspectRuntime(candidate: RuntimeCandidate, scope: DiscoveryScope, profiles: readonly RuntimeProfile[], signal: AbortSignal) {
  signal.throwIfAborted()
  candidate = capture(candidate, Number.MAX_SAFE_INTEGER) as RuntimeCandidate
  const found = (await discoverRuntimes(profiles, scope, signal)).candidates.find(item => item.id === candidate.id)
  if (!found || new Content(found, Number.MAX_SAFE_INTEGER).ref !== new Content(candidate, Number.MAX_SAFE_INTEGER).ref) throw new Error('The detected runtime changed; refresh and review it again before connecting')
  const file = await open(found.resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const info = await file.stat({bigint: true})
    const same = (info: BigIntStats) => info.isFile()
      && String(info.dev) === found.observation.device && String(info.ino) === found.observation.inode
      && String(info.size) === found.observation.bytes && String(info.mtimeNs) === found.observation.modified
      && String(info.ctimeNs) === found.observation.changed
    if (!same(info)) throw new Error('The detected runtime changed while opening')
    const digest = createHash('sha256'), buffer = Buffer.alloc(65536)
    let offset = 0
    for (;;) {
      signal.throwIfAborted()
      const part = await file.read(buffer, 0, buffer.length, offset)
      if (!part.bytesRead) break
      offset += part.bytesRead
      if (offset > Number(info.size)) throw new Error('The detected runtime grew during review')
      digest.update(buffer.subarray(0, part.bytesRead))
    }
    if (offset !== Number(info.size) || !same(await file.stat({bigint: true}))) throw new Error('The detected runtime changed during review')
    const path = scope.platform === 'win32' ? win32 : posix, profile = profiles.find(item => item.id === found.profile)!
    if ((await resolveEntrypoint(found.path, profile, scope.platform, path))?.resolved !== found.resolved || !same(await lstat(found.resolved, {bigint: true})))
      throw new Error('The detected runtime location changed during review')
    signal.throwIfAborted()
    return Object.freeze({candidate: found, integrity: 'sha256:' + digest.digest('hex')})
  } finally {await file.close()}
}
