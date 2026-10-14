import {createHash, randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {closeSync, constants, cpSync, lstatSync, openSync, readFileSync, readlinkSync, readSync, readdirSync, realpathSync, statSync, existsSync} from 'node:fs'
import {mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises'
import {dirname, isAbsolute, join, relative, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {lease} from '../evals/lease.ts'
import {beginTiming} from '../evals/timing.ts'

const ownSource = fileURLToPath(import.meta.url)
export const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

// Content, names and executable bits participate; timestamps never certify a
// cache hit. Missing paths also participate, so adding an optional input misses.
export function fingerprint(root: string, paths: readonly string[], exclude: (path: string) => boolean = () => false): string {
  const digest = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024)
  const visit = (path: string, ancestors: readonly string[] = []) => {
    if (exclude(path)) return
    const absolute = resolve(root, path)
    digest.update(JSON.stringify(path))
    if (!existsSync(absolute)) {digest.update('missing'); return}
    let stat = lstatSync(absolute)
    if (stat.isSymbolicLink()) {
      digest.update('link:' + JSON.stringify(readlinkSync(absolute)))
      stat = statSync(absolute)
    }
    if (stat.isDirectory()) {
      const real = realpathSync(absolute)
      if (ancestors.includes(real)) throw new Error('Build file tree contains a symbolic link cycle: ' + path)
      digest.update('directory')
      for (const name of readdirSync(absolute).sort()) visit(path + '/' + name, [...ancestors, real])
    } else if (stat.isFile()) {
      digest.update('file:' + (stat.mode & 0o111) + ':' + stat.size + ':')
      const fd = openSync(absolute, 'r')
      try {for (;;) {const n = readSync(fd, buffer); if (!n) break; digest.update(buffer.subarray(0, n))}}
      finally {closeSync(fd)}
    } else throw new Error('Build requires ordinary files: ' + path)
  }
  for (const path of [...new Set(paths)].sort()) visit(path)
  return digest.digest('hex')
}

// Broad source closures deliberately favour a miss over an undeclared import.
// Generated/runtime outputs are listed separately by each build owner.
export const sourceOnly = (path: string) => /(^|\/)(node_modules|\.git|\.expo|dist|runtime|release|generated|\.downloads)(\/|$)/.test(path)
  || /\/public\/diagram-runtime-[a-f0-9]+\.js$/.test(path)

export function buildEnvironment(): string {
  return JSON.stringify(Object.entries(process.env).filter(([name]) => /^(NODE_OPTIONS|NODE_ENV|BABEL_ENV|CI|EXPO_|METRO_|BERRY_WEBRTC_NATIVE_ARCHIVE)/.test(name)).sort())
}

// Worktrees share receipts through Git's common directory. Output ownership and
// writer exclusion remain local; non-Git fixtures retain a private cache.
export function buildCacheDirectory(root: string): string {
  if (process.env.BERRY_BUILD_CACHE) return resolve(process.env.BERRY_BUILD_CACHE)
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim()
    return join(common, 'berry-build-cache')
  } catch {return join(resolve(root), '.build-cache')}
}

// Borrow only a complete matching output closure. Copy-on-write (or ordinary
// copies) keeps captures independent; hardlinks would let a build edit its donor.
async function restoreOutputs(root: string, previous: {root: string; paths: string[]; output: string}): Promise<boolean> {
  if (previous.root === root || previous.paths.some(path => isAbsolute(path) || !path
    || relative(root, resolve(root, path)).startsWith('..'))) return false
  const temporary = await mkdtemp(join(root, '.build-cache/restore-'))
  try {
    for (const path of previous.paths) {
      await mkdir(dirname(join(temporary, path)), {recursive: true})
      // Build workers copy synchronously: per-entry worker round trips dominate
      // large dependency trees. Node retains the same clone/copy semantics.
      cpSync(join(previous.root, path), join(temporary, path), {recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE})
    }
    // A concurrently edited, retired or corrupt donor is a miss, never evidence.
    if (fingerprint(temporary, previous.paths) !== previous.output) return false
    // Missing siblings do not authorize replacing an edited local output.
    for (const path of previous.paths) if (existsSync(join(root, path))
      && fingerprint(root, [path]) !== fingerprint(temporary, [path])) return false
    for (const path of previous.paths) {
      await mkdir(dirname(join(root, path)), {recursive: true})
      await rm(join(root, path), {recursive: true, force: true})
      await rename(join(temporary, path), join(root, path))
    }
    return fingerprint(root, previous.paths) === previous.output
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    return false
  } finally {await rm(temporary, {recursive: true, force: true})}
}

// Bounded input-keyed receipts prevent concurrent branches from evicting each
// other's current result. Outputs stay with their owner, without another archive.
// A new capture restores those bytes instead of invoking the compiler/packager.
// Edited existing outputs rebuild. Failed work never certifies a new result.
export async function cachedBuild(options: {name: string; root?: string; inputs: () => string;
  outputs: () => readonly string[]; build: () => void | Promise<void>}): Promise<{reused: boolean; elapsedMs: number; input: string; output: string; restoredFrom?: string}> {
  const timing = beginTiming(options.name.startsWith('check-') ? 'check' : 'build', options.name)
  try {
    const result = await buildStage(options)
    timing.finish('pass', {cached: result.reused, input: result.input, output: result.output})
    return result
  } finally {timing.finish('error')}
}

async function buildStage(options: {name: string; root?: string; inputs: () => string;
  outputs: () => readonly string[]; build: () => void | Promise<void>}): Promise<{reused: boolean; elapsedMs: number; input: string; output: string; restoredFrom?: string}> {
  const root = resolve(options.root ?? process.cwd()), cache = buildCacheDirectory(root)
  if (!/^[a-z0-9-]+$/.test(options.name)) throw new Error('Invalid build stage')
  await mkdir(cache, {recursive: true})
  // Writers share an output tree, not the receipt cache. An isolated test or
  // capture must never reserve every other checkout's build of the same stage.
  const started = Date.now(), release = await lease('build:' + options.name, root, join(root, '.build-cache'), AbortSignal.timeout(600000))
  try {
    const identity = () => hash(JSON.stringify([process.version, process.platform, process.arch, hash(readFileSync(ownSource)), options.inputs()]))
    const input = identity(), paths = options.outputs()
    const receipts = join(cache, 'stages', options.name), receipt = join(receipts, input + '.json')
    await mkdir(receipts, {recursive: true})
    const publish = async (result: {input: string; output: string}, paths: readonly string[]) => {
      const temporary = receipt + '.' + randomUUID() + '.tmp'
      await writeFile(temporary, JSON.stringify({...result, root, paths}) + '\n')
      await rename(temporary, receipt)
      // Timestamps choose eviction order only; content always decides validity.
      const entries = readdirSync(receipts).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).flatMap(name => {
        try {return [{name, time: statSync(join(receipts, name)).mtimeMs}]}
        catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return []}
      }).sort((a, b) => b.time - a.time || a.name.localeCompare(b.name))
      for (const entry of entries.slice(8)) await rm(join(receipts, entry.name), {force: true})
    }
    const previous = await readFile(receipt, 'utf8').then(JSON.parse).catch(error => {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    })
    if (previous?.input === input && paths.length && paths.every(path => existsSync(resolve(root, path)))) {
      const output = fingerprint(root, paths)
      if (previous.output === output && JSON.stringify(previous.paths) === JSON.stringify(paths)) {
        if (identity() !== input) throw new Error('Build inputs changed during ' + options.name + '; result was not cached')
        const result = {reused: true, elapsedMs: Date.now() - started, input, output}
        await publish(result, paths)
        console.log(JSON.stringify({build: options.name, ...result})); return result
      }
    }
    if (previous?.input === input && typeof previous.root === 'string' && paths.length && Array.isArray(previous.paths)
      && paths.every(path => previous.paths.includes(path)) && paths.some(path => !existsSync(resolve(root, path)))
      && await restoreOutputs(root, previous)) {
      // Some owners discover content-addressed filenames from generated outputs.
      // Re-evaluate their closure after restoring it, before certifying a hit.
      const restored = options.outputs()
      if (JSON.stringify(restored) === JSON.stringify(previous.paths)) {
        if (identity() !== input) throw new Error('Build inputs changed during ' + options.name + '; restored result was not cached')
        const result = {reused: true, elapsedMs: Date.now() - started, input, output: previous.output as string, restoredFrom: previous.root as string}
        await publish(result, restored)
        console.log(JSON.stringify({build: options.name, ...result})); return result
      }
    }
    console.log(JSON.stringify({build: options.name, status: 'building'}))
    await options.build()
    if (identity() !== input) throw new Error('Build inputs changed during ' + options.name + '; result was not cached')
    const completed = options.outputs()
    if (!completed.length || completed.some(path => !existsSync(resolve(root, path)))) throw new Error('Build outputs missing: ' + options.name)
    const output = fingerprint(root, completed), result = {reused: false, elapsedMs: Date.now() - started, input, output}
    await publish(result, completed)
    console.log(JSON.stringify({build: options.name, ...result})); return result
  } finally {await release()}
}
