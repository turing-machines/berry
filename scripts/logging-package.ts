import {guardWorkload} from './workload.ts'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {stripTypeScriptTypes} from 'node:module'
import {spawnSync} from 'node:child_process'

await guardWorkload()
const [output, ...extra] = process.argv.slice(2)
if (!output || extra.length) throw new Error('Usage: node scripts/logging-package.ts <new-output-directory>')
const root = process.cwd(), directory = resolve(output), stage = join(directory, 'package')
// Publish one explicit source closure. Cloud consumes this pinned local package,
// never parent source imports or a separately maintained copy of the logger.
const sources = ['utils/log.ts', 'utils/utf8.ts', 'adapters/log/queue.ts', 'adapters/log/node.ts']
await mkdir(directory)
const identities: Record<string, string> = {}
for (const source of sources) {
  const bytes = await readFile(join(root, source)), target = join(stage, source.replace(/\.ts$/, '.js'))
  identities[source] = createHash('sha256').update(bytes).digest('hex')
  await mkdir(dirname(target), {recursive: true})
  await writeFile(target, stripTypeScriptTypes(bytes.toString()).replace(/(from\s+['"][^'"]+)\.ts(['"])/g, '$1.js$2'))
}
const configuration = join(directory, 'tsconfig.json')
await writeFile(configuration, JSON.stringify({compilerOptions: {target: 'ES2024', module: 'NodeNext', moduleResolution: 'NodeNext',
  rootDir: root, outDir: stage, declaration: true, emitDeclarationOnly: true, allowImportingTsExtensions: true,
  strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, skipLibCheck: true,
  types: ['node'], typeRoots: [join(root, 'node_modules/@types')]}, files: sources.map(source => join(root, source))}))
function run(args: string[]): string {
  const result = spawnSync(process.execPath, args, {cwd: root, encoding: 'utf8', timeout: 120000})
  if (result.status !== 0) throw new Error('Logging package build failed: ' + result.stderr + result.stdout)
  return result.stdout
}
run([join(root, 'node_modules/typescript/bin/tsc'), '--project', configuration])
await writeFile(join(stage, 'package.json'), JSON.stringify({name: '@berry/logging', version: '1.0.0', type: 'module',
  description: 'Bounded structured platform diagnostics with explicit host outputs.', engines: {node: '>=24'},
  exports: {'.': {types: './utils/log.d.ts', default: './utils/log.js'},
    './node': {types: './adapters/log/node.d.ts', default: './adapters/log/node.js'},
    './queue': {types: './adapters/log/queue.d.ts', default: './adapters/log/queue.js'}}}, null, 2) + '\n')
await writeFile(join(stage, 'source.json'), JSON.stringify({schemaVersion: 1, files: identities}, null, 2) + '\n')
await writeFile(join(stage, 'README.md'), '# Berry logging\n\nThis package is built from the source files identified in source.json. Logger admits fixed metadata fields and never serializes error messages or payloads. NodeLogging owns bounded stderr and optional rotating file output. Hosts compose it explicitly and close it through their existing lifecycle. No remote collector, billing or machine authority is included.\n')
const npm = process.env.npm_execpath
if (!npm) throw new Error('Use npm run logging:build')
const packed = JSON.parse(run([npm, 'pack', stage, '--pack-destination', directory, '--json', '--ignore-scripts'])) as {filename: string}[]
const filename = packed[0]?.filename
if (!filename || filename.includes('/') || filename.includes('\\')) throw new Error('Invalid logging package receipt')
const artifact = await readFile(join(directory, filename))
await writeFile(join(directory, 'receipt.json'), JSON.stringify({package: '@berry/logging', version: '1.0.0', filename,
  sha256: createHash('sha256').update(artifact).digest('hex'), files: identities}, null, 2) + '\n')
process.stdout.write(JSON.stringify({directory, filename, sha256: createHash('sha256').update(artifact).digest('hex')}) + '\n')
