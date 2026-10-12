import {createHash, randomUUID} from 'node:crypto'
import {closeSync, lstatSync, openSync, readFileSync, readlinkSync, readSync, readdirSync, realpathSync, statSync, existsSync} from 'node:fs'
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {lease} from '../evals/lease.ts'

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

// One bounded receipt per stage; outputs stay in their normal build directory.
// Shared captures can reuse generated outputs they already contain. A missing
// or edited output rebuilds. Failed work never replaces a successful receipt.
export async function cachedBuild(options: {name: string; root?: string; inputs: () => string;
  outputs: () => readonly string[]; build: () => void | Promise<void>}): Promise<{reused: boolean; elapsedMs: number; input: string; output: string}> {
  const root = resolve(options.root ?? process.cwd()), cache = resolve(process.env.BERRY_BUILD_CACHE ?? join(root, '.build-cache'))
  if (!/^[a-z0-9-]+$/.test(options.name)) throw new Error('Invalid build stage')
  await mkdir(cache, {recursive: true})
  // Writers share an output tree, not the receipt cache. An isolated test or
  // capture must never reserve every other checkout's build of the same stage.
  const started = Date.now(), release = await lease('build:' + options.name, root, join(root, '.build-cache'), AbortSignal.timeout(600000))
  const receipt = join(cache, options.name + '.json')
  try {
    const identity = () => hash(JSON.stringify([process.version, process.platform, process.arch, hash(readFileSync(ownSource)), options.inputs()]))
    const input = identity(), paths = options.outputs()
    const previous = await readFile(receipt, 'utf8').then(JSON.parse).catch(error => {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    })
    if (previous?.input === input && paths.length && paths.every(path => existsSync(resolve(root, path)))) {
      const output = fingerprint(root, paths)
      if (previous.output === output && JSON.stringify(previous.paths) === JSON.stringify(paths)) {
        const result = {reused: true, elapsedMs: Date.now() - started, input, output}
        console.log(JSON.stringify({build: options.name, ...result})); return result
      }
    }
    console.log(JSON.stringify({build: options.name, status: 'building'}))
    await options.build()
    if (identity() !== input) throw new Error('Build inputs changed during ' + options.name + '; result was not cached')
    const completed = options.outputs()
    if (!completed.length || completed.some(path => !existsSync(resolve(root, path)))) throw new Error('Build outputs missing: ' + options.name)
    const output = fingerprint(root, completed), result = {reused: false, elapsedMs: Date.now() - started, input, output}
    const temporary = receipt + '.' + randomUUID() + '.tmp'
    await writeFile(temporary, JSON.stringify({...result, paths: completed}) + '\n')
    await rename(temporary, receipt)
    console.log(JSON.stringify({build: options.name, ...result})); return result
  } finally {await release()}
}
