import {guardWorkload} from './workload.ts'
import {publicCheckoutFiles} from './source-files.ts'
import {runnerBridges} from './computer-worker.ts'
import {buildBridges} from './acp-bridges.ts'
import {chmod, cp, mkdir, readFile, readdir, writeFile} from 'node:fs/promises'
import {dirname, join, relative, resolve, sep} from 'node:path'
import {createHash} from 'node:crypto'
import {findPackageJSON, stripTypeScriptTypes} from 'node:module'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {spawnSync} from 'node:child_process'
import {build} from 'esbuild'

const sdkEntry = {browser: 'sdk/client/index', default: 'sdk/node/index'}
const packages = {
  ui: {description: 'Composable Berry agent interfaces for React and React Native.',
    sources: ['berry-ui/shared/index.ts', 'berry-ui/shared/web.ts'],
    exports: {'.': 'berry-ui/shared/index', './web': 'berry-ui/shared/web'}},
  logging: {description: 'Bounded structured platform diagnostics with explicit host outputs.',
    sources: ['utils/log.ts', 'utils/error.ts', 'utils/utf8.ts', 'adapters/log/queue.ts', 'adapters/log/node.ts', 'adapters/storage/sqlite-database.ts'],
    exports: {'.': 'utils/log', './node': 'adapters/log/node', './queue': 'adapters/log/queue'}},
  distribution: {description: 'Berry package content, release identities and validated repository contracts.',
    sources: ['adapters/distribution/package.ts', 'adapters/distribution/release.ts', 'adapters/distribution/feed.ts', 'adapters/distribution/publish.ts',
      'adapters/distribution/transport.ts', 'adapters/distribution/download-activity.ts', 'adapters/http/retry-after.ts', 'adapters/http/transport-code.ts',
      'adapters/distribution/concurrency.ts', 'adapters/storage/sqlite-database.ts', 'adapters/storage/sqlite-lease.ts',
      'adapters/files/directory-sync.ts', 'adapters/files/physical-path.ts', 'utils/directory-name.ts', 'utils/string.ts', 'utils/object.ts', 'utils/log.ts', 'utils/error.ts'],
    exports: {'./package': 'adapters/distribution/package', './release': 'adapters/distribution/release', './feed': 'adapters/distribution/feed',
      './publish': 'adapters/distribution/publish', './transport': 'adapters/distribution/transport'}},
  sdk: {description: 'Embed Berry execution or connect to your own runtime from Node.js.',
    sources: [sdkEntry.default + '.ts', sdkEntry.browser + '.ts', 'sdk/client/connection.ts', 'sdk/node/runtime.ts', 'adapters/http/problem-body.ts', 'server/routes.ts', 'adapters/audio/handshake.ts'],
    exports: {'.': sdkEntry, './connection': 'sdk/client/connection', './runtime': 'sdk/node/runtime', './problem': 'adapters/http/problem-body', './routes': 'server/routes', './audio': 'adapters/audio/handshake'}},
  cli: {description: 'Run Berry agents locally.', sources: ['cli/main.ts', 'cli/local-server.ts', 'evals/worker.ts', 'adapters/storage/sqlite-worker.ts', 'adapters/workspace/search-worker.ts', 'adapters/computer/owner-worker.ts',
    'adapters/browser/server.mjs', 'adapters/pdf/worker.ts', 'adapters/models/gemini-live/worker.ts'], exports: {},
    runtime: {assets: ['mise.toml', 'cli/shell/ink.LICENSE', 'evals/agent', ...runnerBridges.map(file => 'adapters/runners/' + file)], bundledDependencies: []}},
} as const
export const sdkSources = packages.sdk.sources
export const uiEntries = packages.ui.exports
export function publicSourceImports(name: 'ui' | 'sdk', root: string, target: keyof typeof sdkEntry = 'browser'): Record<string, string> {
  return Object.fromEntries(Object.entries(packages[name].exports).map(([entry, file]) =>
    [entry === '.' ? '@berry/' + name : '@berry/' + name + '/' + entry.slice(2), join(root, (typeof file === 'string' ? file : file[target]) + '.ts')]))
}
type PublicPackage = Readonly<{description: string; sources: readonly string[]; exports: Readonly<Record<string, string | typeof sdkEntry>>;
  runtime?: Readonly<{assets: readonly string[]; bundledDependencies?: readonly string[]}>}>

export async function buildPublicPackage(name: keyof typeof packages, output: string): Promise<void> {
await guardWorkload()
const root = fileURLToPath(new URL('../', import.meta.url)), selected: PublicPackage = packages[name]
const packageName = '@berry/' + name, version = '1.0.0', directory = resolve(output), stage = join(directory, 'package')
const npm = process.env.npm_execpath
if (!npm) throw new Error('Use the public package npm build command')
// Publish one explicit source closure.
const sources: readonly string[] = selected.sources
// Released updaters verify this public executable before activating a new tree.
const packagedPath = (source: string) => source === 'cli/main.ts' ? 'berry.js' : source.replace(/\.ts$/, '.js')
const commands = {berry: './' + packagedPath('cli/main.ts')}
await mkdir(directory)
const identities: Record<string, string> = {}
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const dependencies: Record<string, string> = {}
let presentation: Record<string, unknown> = {}
if (selected.runtime) {
  // Keep the module layout: native runners and model catalogs resolve
  // their data relative to import.meta.url in source and in an installed CLI.
  const {modelAdapters} = await import('../host/models.ts')
  const {liveCatalog} = await import('../adapters/models/gemini-live/catalog.ts')
  const catalogs = [...Object.values(modelAdapters).map(adapter => adapter.catalog), liveCatalog].map(url => relative(root, fileURLToPath(url)))
  // Linked components consume the published SDK. Resolve its exports to the same
  // source modules already shipped by the standalone executable.
  const sdk = publicSourceImports('sdk', root, 'default')
  const graph = await build({absWorkingDir: root, entryPoints: [...sources], outdir: stage, bundle: true, platform: 'node',
    format: 'esm', alias: {'berry-runtime': root, ...sdk}, packages: 'external', write: false, metafile: true})
  const compiled = join(directory, 'modules')
  const base = pathToFileURL(join(root, 'package.json'))
  const checked = run([join(root, 'node_modules/typescript/bin/tsc'), '--ignoreConfig', '--noCheck', '--listFiles', '--module', 'NodeNext', '--target', 'ESNext',
    '--verbatimModuleSyntax', '--rewriteRelativeImportExtensions', '--rootDir', root, '--outDir', compiled,
    ...Object.keys(graph.metafile!.inputs).filter(path => path.endsWith('.ts'))])
  // Type-only imports are erased by the bundler but still bind the CLI to their owner.
  const foreign = [...Object.keys(graph.metafile!.inputs), ...checked.split(/\r?\n/).map(file => relative(root, file).replaceAll('\\', '/'))]
    .find(file => /^(?:runtime-old|berry-cloud|berry-ui)\//.test(file))
  if (foreign) throw new Error('CLI depends on source outside the standalone runtime: ' + foreign)
  for (const [path, input] of Object.entries(graph.metafile!.inputs)) {
    const bytes = await readFile(join(root, path)), target = join(stage, packagedPath(path))
    identities[path] = createHash('sha256').update(bytes).digest('hex')
    await mkdir(dirname(target), {recursive: true})
    let javascript = path.endsWith('.ts') ? await readFile(join(compiled, path.replace(/\.ts$/, '.js')), 'utf8') : bytes.toString('utf8')
    // Resolve internal imports against their published locations. This also
    // makes component imports of the selected runtime ordinary relative imports.
    for (const imported of input.imports) {
      if (!imported.original || imported.external) continue
      const original = path.endsWith('.ts') && imported.original.startsWith('.') ? imported.original.replace(/\.ts$/, '.js') : imported.original
      const module = relative(dirname(target), join(stage, packagedPath(imported.path))).replaceAll('\\', '/')
      const specifier = module.startsWith('.') ? module : './' + module
      if (original !== specifier) for (const quote of ["'", '"']) javascript = javascript.replaceAll(quote + original + quote, quote + specifier + quote)
    }
    await writeFile(target, javascript)
    for (const imported of input.imports) {
      if (!imported.external || imported.path.startsWith('node:')) continue
      const name = imported.path.split('/').slice(0, imported.path.startsWith('@') ? 2 : 1).join('/')
      // Nested adapters pin their own vendors. Use the importing module's
      // package scope so packaged execution resolves the same dependency.
      const owner = findPackageJSON('./' + path, base.href)
      const version = owner && JSON.parse(await readFile(owner, 'utf8')).dependencies?.[name]
      if (typeof version !== 'string') throw new Error('Unowned CLI dependency in ' + path + ': ' + name)
      if (dependencies[name] && dependencies[name] !== version) throw new Error('Conflicting CLI dependency versions for ' + name)
      if (!dependencies[name] && selected.runtime.bundledDependencies?.includes(name)) {
        const dependency = findPackageJSON(name, pathToFileURL(join(root, path)).href)
        if (!dependency) throw new Error('Missing bundled CLI dependency: ' + name)
        await cp(dirname(dependency), join(stage, 'node_modules', name), {recursive: true, dereference: true})
      }
      dependencies[name] = version
    }
  }
  await buildBridges(join(root, 'adapters/acp/bridges'), join(stage, 'adapters/acp/bridges'))
  for (const asset of [...catalogs, ...selected.runtime.assets]) await cp(join(root, asset), join(stage, asset), {recursive: true})
  const {defaultPackage} = await import('../cli/installation.ts')
  const {PackageStore} = await import('../host/package-store.ts')
  for (const pkg of await new PackageStore(stage).packClosure(join(root, defaultPackage))) {
    // Preserve source dependency paths so installed and source launches pack the same closure.
    for (const {path} of pkg.entries) {
      const source = join(pkg.rootDir, path)
      const target = join(stage, relative(root, source))
      if (!target.startsWith(stage + sep)) throw new Error('Bundled package outside the source tree')
      await cp(source, target)
    }
  }
  for (const file of await readdir(stage, {recursive: true, withFileTypes: true})) {
    if (!file.isFile()) continue
    const path = join(file.parentPath, file.name), name = relative(stage, path)
    if (!name.endsWith('.js') && !Object.hasOwn(identities, name)) identities[name] = createHash('sha256').update(await readFile(path)).digest('hex')
  }
  for (const entry of Object.values(commands)) await chmod(join(stage, entry), 0o755)
} else if (name === 'ui') {
  const {buildComponentPackage} = await import('../berry-ui/scripts/component-package.mjs')
  presentation = await buildComponentPackage(root, stage, uiEntries, identities, publicCheckoutFiles(root))
} else if (name === 'sdk') {
  const result = await build({absWorkingDir: root, entryPoints: [...sources], outdir: stage, outbase: root,
    bundle: true, preserveSymlinks: true, platform: 'node', format: 'esm', target: 'node26', metafile: true})
  for (const source of Object.keys(result.metafile!.inputs)) {
    const bytes = await readFile(join(root, source))
    identities[source] = createHash('sha256').update(bytes).digest('hex')
  }
} else {
for (const source of sources) {
  const bytes = await readFile(join(root, source)), target = join(stage, source.replace(/\.ts$/, '.js'))
  identities[source] = createHash('sha256').update(bytes).digest('hex')
  await mkdir(dirname(target), {recursive: true})
  await writeFile(target, stripTypeScriptTypes(bytes.toString()).replace(/(from\s+['"][^'"]+)\.ts(['"])/g, '$1.js$2'))
  // A relative import outside the closure would be missing from the package.
  for (const [, specifier] of bytes.toString().matchAll(/from\s+['"](\.\.?\/[^'"]+\.ts)['"]/g)) {
    const imported = join(dirname(source), specifier!).split('\\').join('/')
    if (!sources.includes(imported)) throw new Error(`${source} imports ${imported}, which ${packageName} does not ship`)
  }
  for (const [, specifier] of bytes.toString().matchAll(/from\s+['"]([^.'"][^'"]+)['"]/g)) {
    if (specifier!.startsWith('node:')) continue
    const name = specifier!.split('/').slice(0, specifier!.startsWith('@') ? 2 : 1).join('/')
    const dependency = manifest.dependencies[name]
    if (!dependency) throw new Error(`Missing runtime dependency for ${packageName} import: ${specifier}`)
    dependencies[name] = dependency
  }
}
}
if (!selected.runtime && name !== 'ui') {
const configuration = join(directory, 'tsconfig.json')
const declarations = name === 'sdk' ? join(directory, 'declarations') : stage
const {compilerOptions} = JSON.parse(await readFile(join(root, 'tsconfig.json'), 'utf8'))
await writeFile(configuration, JSON.stringify({compilerOptions: {target: 'ES2024', module: 'NodeNext', moduleResolution: 'NodeNext',
  lib: compilerOptions.lib,
  rootDir: root, outDir: declarations, declaration: true, emitDeclarationOnly: true, allowImportingTsExtensions: true,
  strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, skipLibCheck: true,
  types: ['node'], typeRoots: [join(root, 'node_modules/@types')]}, files: sources.map(source => join(root, source))}))
run([join(root, 'node_modules/typescript/bin/tsc'), '--project', configuration])
if (name === 'sdk') {
  // Only public declarations belong in the package. Type-checking the shared
  // transport may emit private runtime declarations, which consumers never use.
  const copied = new Set<string>()
  const copyDeclaration = async (source: string): Promise<void> => {
    if (copied.has(source)) return
    copied.add(source)
    const target = join(stage, relative(declarations, source)), text = await readFile(source, 'utf8')
    await mkdir(dirname(target), {recursive: true})
    await writeFile(target, text.replace(/(from\s+['"][^'"]+)\.ts(['"])/g, '$1.js$2'))
    for (const [, specifier] of text.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      if (!specifier!.startsWith('.')) throw new Error('Public SDK declarations must not depend on private packages: ' + specifier)
      await copyDeclaration(resolve(dirname(source), specifier!.replace(/\.(ts|js)$/, '.d.ts')))
    }
  }
  for (const source of sources) await copyDeclaration(join(declarations, source.replace(/\.ts$/, '.d.ts')))
}
}
const moduleEntry = (file: string) => ({types: './' + file + '.d.ts', default: './' + file + '.js'})
await writeFile(join(stage, 'package.json'), JSON.stringify({name: packageName, version, type: 'module',
  description: selected.description, license: manifest.license, ...(name !== 'ui' && {engines: manifest.engines}), dependencies,
  ...(selected.runtime ? {bin: commands, bundledDependencies: selected.runtime.bundledDependencies} : {}),
  exports: Object.fromEntries(Object.entries(selected.exports).map(([entry, file]) =>
    [entry, typeof file === 'string' ? moduleEntry(file) : {browser: moduleEntry(file.browser), ...moduleEntry(file.default)}])),
  ...presentation}, null, 2) + '\n')
await cp(join(root, 'LICENSE'), join(stage, 'LICENSE'))
await writeFile(join(stage, 'source.json'), JSON.stringify({schemaVersion: 1, files: identities}, null, 2) + '\n')
const packed = JSON.parse(run([npm, 'pack', stage, '--pack-destination', directory, '--json', '--ignore-scripts'])) as {filename: string}[]
const filename = packed[0]?.filename
if (!filename || filename.includes('/') || filename.includes('\\')) throw new Error('Invalid public package receipt')
const artifact = await readFile(join(directory, filename)), sha256 = createHash('sha256').update(artifact).digest('hex')
await writeFile(join(directory, 'receipt.json'), JSON.stringify({package: packageName, version, filename,
  sha256, files: identities}, null, 2) + '\n')
process.stdout.write(JSON.stringify({directory, filename, sha256}) + '\n')

function run(args: string[]): string {
  const result = spawnSync(process.execPath, args, {cwd: root, encoding: 'utf8', timeout: 120000})
  if (result.status !== 0) throw new Error('Public package build failed: ' + result.stderr + result.stdout)
  return result.stdout
}
}

if (import.meta.main) {
  const [name, output, ...extra] = process.argv.slice(2)
  if (!name || !Object.hasOwn(packages, name) || !output || extra.length)
    throw new Error('Usage: node scripts/public-package.ts <' + Object.keys(packages).join('|') + '> <new-output-directory>')
  await buildPublicPackage(name as keyof typeof packages, output)
}
