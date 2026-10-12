import assert from 'node:assert/strict'
import {readFile, writeFile, mkdir} from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {buildFile} from '../composition/build.ts'
import {importBundle, exportBundle} from '../machine/memory/bundle.ts'
import {packageBundle, readPackage} from '../machine/package.ts'
import {guardWorkload} from './workload.ts'

// Build explicit source replacements from an observed desktop selection. Public
// package metadata, grants and connections belong to that original selection.
await guardWorkload()
const [baseline, output, ...entries] = process.argv.slice(2)
if (!baseline || !output || !entries.length || entries.some(entry => !/^[^=]+=.+$/.test(entry)))
  throw Error('Usage: desktop-source.ts <snapshot.json> <new-directory> <selection=package.yaml>...')
const before = JSON.parse(await readFile(baseline, 'utf8'))
await mkdir(output)
const updates: Record<string, unknown>[] = []
for (const entry of entries) {
  const separator = entry.indexOf('='), id = entry.slice(0, separator), manifest = resolve(entry.slice(separator + 1))
  assert.ok(!updates.some(item => item.id === id), 'Each selection must occur once')
  const previous = before['/installations'].selections.find((item: any) => item.id === id)
  assert.ok(previous, 'Expected an observed selection: ' + id)
  const original = before['/preparations'].items.find((item: any) => item.root === previous.preparation)
  assert.ok(original?.package, 'Expected a retained native package: ' + id)
  const {implementation: _implementation, content: _content, agents, ...metadata} = original.package
  const permissions = original.installation.permissions, connections = original.installation.connections
  const names = [...new Set<string>([...before['/targets'].items.map((item: any) => item.id), ...Object.keys(connections ?? {})])]
  const built = importBundle(await buildFile(manifest, names)), definition = readPackage(built.memory.get(built.root))
  const bytes = packageBundle(exportBundle(built.memory, definition.content.$ref), metadata, agents)
  const root = importBundle(bytes).root, bundle = `package-${updates.length + 1}.bundle`
  await writeFile(join(output, bundle), bytes, {mode: 0o600, flag: 'wx'})
  updates.push({id, manifest, previous, root, bundle, permissions, ...(connections ? {connections} : {})})
}
await writeFile(join(output, 'plan.json'), JSON.stringify({source: process.cwd(), baseline: resolve(baseline), updates}, null, 2), {mode: 0o600, flag: 'wx'})
console.log(JSON.stringify({directory: resolve(output), packages: updates.length, activated: false}))
