import {createHash} from 'node:crypto'
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
import {guardWorkload, workloadWorkers} from './workload.ts'

// This script updates the vendored archive explicitly.
// Ordinary builds consume the locked npm archive, including its offline WASM.
await guardWorkload()
const args = process.argv.slice(2)
if (process.platform !== 'linux' || args.length && (args.length !== 2 || args[0] !== '--resume'))
  throw new Error('Run vendor-libarchive.ts on Linux with optional --resume <build-directory>')
const root = resolve(import.meta.dirname, '..'), recipe = join(import.meta.dirname, 'vendor-libarchive')
// Capture the recipe once. A later source edit cannot relabel the module that
// this invocation actually compiled with a newer recipe's hashes.
const recipeFiles = Object.fromEntries(['build.sh', 'exports.json', 'sources.json'].map(file => [file, readFileSync(join(recipe, file))]))
const manifest = JSON.parse(recipeFiles['sources.json']!.toString()) as {
  image: string
  sources: Record<string, {url: string; sha256: string; notices: string[]; headers?: string[]}>
}
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
mkdirSync(join(root, '.tmp'), {recursive: true})
const directory = args[1] ? resolve(args[1]) : mkdtempSync(join(root, '.tmp/vendor-libarchive-'))
if (args[1]) {
  if (dirname(directory) !== join(root, '.tmp')) throw new Error('Resume requires this checkout’s private vendor build directory')
  for (const file of Object.keys(recipeFiles))
    if (!readFileSync(join(directory, file)).equals(recipeFiles[file]!)) throw new Error('The captured vendor recipe changed: ' + file)
}
console.log('Vendor build: ' + directory)
const run = (command: string, args: string[], cwd = directory, capture = false) => {
  // Cold Emscripten/CMake feature detection can exceed fifteen minutes. Keep
  // its bounded compile separate from acquisition commands; SIGKILL makes the
  // deadline terminal even when Docker forwards an ignored SIGTERM to a shell.
  const result = spawnSync(command, args, {cwd, encoding: 'utf8', timeout: command === 'docker' ? 1800000 : 900000,
    killSignal: 'SIGKILL', stdio: capture ? 'pipe' : 'inherit'})
  if (result.error || result.status !== 0) throw new Error('Vendor command failed: ' + command + '\n' + (result.error?.message ?? result.stderr ?? ''))
  return result.stdout
}
const sources = await Promise.all(Object.entries(manifest.sources).map(async ([name, source]) => {
  const response = await fetch(source.url, {signal: AbortSignal.timeout(60000)})
  if (!response.ok) throw new Error('Vendor download failed: ' + source.url + ' (' + response.status + ')')
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (sha256(bytes) !== source.sha256) throw new Error('Vendor source integrity mismatch: ' + name)
  const filename = new URL(source.url).pathname.split('/').at(-1)!
  writeFileSync(join(directory, filename), bytes)
  return {name, source, filename, folder: filename.replace(/\.tar\.gz$/, '')}
}))
// Resume executes the same verified-source recipe. CMake owns incremental
// reuse; no hand-packaged binary or skipped compile becomes a successful build.
for (const source of sources) run('tar', ['-xzf', source.filename])
for (const [file, bytes] of Object.entries(recipeFiles)) writeFileSync(join(directory, file), bytes)
run('docker', ['run', '--rm', '--network', 'none', '--user', process.getuid!() + ':' + process.getgid!(),
  '--volume', directory + ':/work', '--workdir', '/work', '--env', 'BERRY_WORKLOAD_WORKERS=' + workloadWorkers(),
  ...sources.flatMap(source => ['--env', 'BERRY_VENDOR_' + source.name.toUpperCase() + '=' + source.folder]),
  manifest.image, 'bash', 'build.sh'])

const output = join(directory, 'out'), modulePath = join(output, 'libarchive.mjs')
const {default: initialize} = await import(pathToFileURL(modulePath).href)
const engine = await initialize(), details: string = engine.UTF8ToString(engine._archive_version_details())
const version = /^libarchive (\d+\.\d+\.\d+)\b/.exec(details)?.[1]
if (!version) throw new Error('Vendor module did not identify its libarchive version')
const notices = new Set<string>()
for (const {name, source, folder} of sources) {
  for (const file of source.notices) notices.add(name + ' — ' + file + '\n' + readFileSync(join(directory, folder, file), 'utf8'))
  // Individual C source notices control over a distribution's summary. Keep
  // their authors and terms with the binary; the UI's existing notice collector
  // then includes this package like every other preview dependency.
  for (const relative of source.headers ?? []) {
    const base = join(directory, folder, relative)
    for (const file of readdirSync(base).filter(file => /\.[ch]$/.test(file))) {
      const preamble = readFileSync(join(base, file), 'utf8').split(/#\s*include/)[0]!
      for (const block of preamble.matchAll(/\/\*[\s\S]*?\*\//g))
        if (/copyright|redistribution|permission|license/i.test(block[0])) notices.add(block[0])
    }
  }
}
for (const file of ['LICENSE.emscripten', 'LICENSE.musl', 'LICENSE.compiler-rt'])
  notices.add(file + '\n' + readFileSync(join(output, file), 'utf8'))
writeFileSync(join(output, 'LICENSE'), [...notices].join('\n\n') + '\n')
writeFileSync(join(output, 'package.json'), JSON.stringify({name: '@berry/libarchive', version, private: true, type: 'module',
  exports: {types: './libarchive.d.ts', import: './libarchive.mjs'}, files: ['libarchive.mjs', 'libarchive.d.ts', 'LICENSE', 'provenance.json'], license: 'SEE LICENSE IN LICENSE'}, null, 2) + '\n')
writeFileSync(join(output, 'provenance.json'), JSON.stringify({...manifest, details, moduleSha256: sha256(readFileSync(modulePath)),
  recipe: Object.fromEntries(Object.entries(recipeFiles).map(([file, bytes]) => [file, sha256(bytes)]))}, null, 2) + '\n')
const destination = join(root, 'adapters/archive/vendor')
mkdirSync(destination, {recursive: true})
const packed = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', destination], output, true)!)
console.log(JSON.stringify({details, moduleBytes: readFileSync(modulePath).length, package: packed[0]}))
