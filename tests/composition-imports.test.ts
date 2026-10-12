import {buildFixture} from './fixtures/build.ts'
import {callTool} from './fixtures/tool-call.ts'
import { developmentAccess } from '../composition/development.ts'
import { after, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stringify } from 'yaml'
import { JavaScript } from '../adapters/code/javascript.ts'
import { compose } from '../composition/compose.ts'
import { buildAssembly, openAssembly, checkAssembly } from '../composition/assembly.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'
import { address, type Json } from '../machine/memory/value.ts'
import { reference } from '../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { buildComposition } from '../native/build.ts'
import { compositionLoader } from '../composition/native.ts'
import { Development } from '../composition/development.ts'
import type { Source } from '../native/compile.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { tool } from './helpers.ts'

const javascript = new JavaScript()
after(() => javascript.close())

const catalog = new ModelCatalog([])
const budget = () => ({ calls: 24, steps: 30, concurrency: 4, deadline: Date.now() + 20000 })
function directory(t: TestContext): string {
  const path = mkdtempSync(join(tmpdir(), 'berry-imports-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}
function code(name: string, body: string, tools: readonly string[] = []): Source {
  return { path: `${name}.md`, content: `---\n${stringify({ name, description: 'Portable code witness', language: 'javascript', tools })}---\n${body}` }
}
const echo = (suffix = '') => `export default function(input) { return input + ${JSON.stringify(suffix)} }`
function delegate(name: string, target: string): Source {
  return code(name, `export default async function(input, tools) { return tools[${JSON.stringify(target)}](input) }`, [target])
}
const library = (suffix = '') => buildComposition([delegate('check', 'private'), code('private', echo(suffix))], null, ['check'])
const agent = (name: string, bundle: Uint8Array, exported = 'check') => buildComposition([delegate(name, 'validate')], name, [], [],
  [{ name: 'validate', bundle, export: exported }])

const builds = buildFixture()

test('two agents reuse one installed library identity; revisions, reopening and portable exchange retain exact dependencies', async t => {
  const path = join(directory(t), 'state.sqlite'), options = { load: compositionLoader(catalog, [], javascript) }
  const machine = await compose(path, [], 4, options)
  t.after(async () => await machine.close())
  const original = library(' original'), installedLibrary = await machine.prepare(original, [])
  const exported = machine.installations.find(item => item.root === installedLibrary)!.installation.exports[0]!
  const firstBytes = agent('first', original), secondBytes = agent('second', original)
  const first = await machine.prepare(firstBytes, []), second = await machine.prepare(secondBytes, [])
  const before = await machine.invoke(first, 'first', 'A', budget())
  const revised = library(' revised')
  await machine.prepare(revised, [])
  const third = await machine.prepare(agent('third', revised), [])
  for (const [root, name, input, expected] of [[first, 'first', 'A', 'A original'], [second, 'second', 'B', 'B original'],
    [third, 'third', 'C', 'C revised']]) {
    const id = name === 'first' ? before : await machine.invoke(root!, name!, input, budget())
    assert.deepEqual(await machine.run(id), { status: 'completed', content: expected })
    if (name !== 'third') assert.equal(machine.inspect(id).calls[0]!.target!.id, exported.target)
  }
  assert.equal(machine.targets.filter(target => target.id === exported.target).length, 1)
  const snapshot = (await machine.export())
  await machine.close()
  const reopened = await compose(path, [], 4, options)
  try {
    assert.deepEqual((await reopened.export()), snapshot)
    const id = await reopened.invoke(first, 'first', 'Reopened', budget())
    assert.deepEqual(await reopened.run(id), { status: 'completed', content: 'Reopened original' })
  } finally { await reopened.close() }
  const receiver = await compose(join(directory(t), 'receiver.sqlite'), [], 4, options)
  try {
    const root = await receiver.prepare(firstBytes, [])
    assert.equal(receiver.installations.length, 1, 'content dependency does not import a foreign installation record')
    const id = await receiver.invoke(root, 'first', 'Transferred', budget())
    assert.deepEqual(await receiver.run(id), { status: 'completed', content: 'Transferred original' })
  } finally { await receiver.close() }
})

test('nested imports and a diamond preserve one library binding and parallel child calls', async t => {
  const leaf = library(' shared'), left = agent('left', leaf), right = agent('right', leaf)
  const root = buildComposition([code('both', `export default async function(input, tools) { return (await Promise.all([tools.left(input), tools.right(input)])).join(' | ') }`, ['left', 'right'])], 'both', [], [], [{ name: 'left', bundle: left, export: 'left' }, { name: 'right', bundle: right, export: 'right' }])
  const machine = await compose(join(directory(t), 'state.sqlite'), [], 4, { load: compositionLoader(catalog, [], javascript) })
  try {
    const installation = await machine.prepare(root, [])
    const id = await machine.invoke(installation, 'both', 'Input', budget())
    assert.deepEqual(await machine.run(id), { status: 'completed', content: 'Input shared | Input shared' })
    assert.equal(machine.inspect(id).calls.length, 2)
    assert.equal(machine.targets.filter(target => target.definition.name === 'check').length, 1)
    assert.equal(machine.executions.filter(execution => execution.target.definition.name === 'check').length, 2)
  } finally { await machine.close() }
})

test('namespaced code calls use the same dependency resolution as their declarations', async t => {
  const bytes = buildComposition([delegate('library.main', 'echo'), code('library.echo', echo(' local'))], 'library.main')
  const machine = await compose(join(directory(t), 'state.sqlite'), [], 1, { load: compositionLoader(catalog, [], javascript) })
  try {
    const root = await machine.prepare(bytes, [])
    const id = await machine.invoke(root, 'library.main', 'Input', budget())
    assert.deepEqual(await machine.run(id), { status: 'completed', content: 'Input local' })
    assert.equal(machine.inspect(id).calls[0]!.target!.definition.name, 'library.echo')
  } finally { await machine.close() }
})

test('qualified code calls index the literal offered tool name across namespaces', async t => {
  const bytes = buildComposition([code('app.main',
    `export default (input, tools) => tools['library.echo'](input)`, ['library.echo']),
    code('library.echo', echo(' qualified'))], 'app.main')
  const machine = await compose(join(directory(t), 'state.sqlite'), [], 1, {load: compositionLoader(catalog, [], javascript)})
  try {
    const root = await machine.prepare(bytes, [])
    const id = await machine.invoke(root, 'app.main', 'Input', budget())
    assert.deepEqual(await machine.run(id), {status: 'completed', content: 'Input qualified'})
    assert.equal(machine.inspect(id).calls[0]!.target!.definition.name, 'library.echo')
  } finally {await machine.close()}
})

test('private exports, collisions, corrupt imports and denied transitive permissions fail before installation', async t => {
  const bytes = library()
  assert.throws(() => agent('consumer', bytes, 'private'), /not a public export/)
  assert.throws(() => buildComposition([code('check', echo())], 'check', [], [], [{ name: 'check', bundle: bytes, export: 'check' }]), /collide/)
  assert.throws(() => buildComposition([], null, [], [], Array(2).fill({ name: 'check', bundle: bytes, export: 'check' })), /Duplicate import/)
  const external = tool(async args => ({ isError: false, content: args as Json ?? '' }), 'external')
  const privileged = buildComposition([delegate('check', 'external')], null, ['check'], ['external'])
  const machine = await compose(join(directory(t), 'state.sqlite'), [external], 2, { load: compositionLoader(catalog, ['external'], javascript) })
  try {
    await machine.prepare(privileged, ['external'])
    const before = machine.revision, targets = machine.targets
    await assert.rejects(machine.prepare(agent('consumer', privileged), []), /not granted/)
    const imported = importBundle(agent('consumer', bytes))
    const bad = imported.memory.put({ ...(imported.memory.get(imported.root) as Record<string, Json>),
      imports: [{ name: 'validate', composition: reference(importBundle(bytes).root), export: 'private' }] })
    await assert.rejects(machine.prepare(exportBundle(imported.memory, bad), []), /not a public export/)
    assert.equal(machine.revision, before)
    assert.deepEqual(machine.targets, targets)
    const installed = await machine.prepare(agent('consumer', privileged), ['external'])
    const id = await machine.invoke(installed, 'consumer', 'Allowed', budget())
    assert.deepEqual(await machine.run(id), { status: 'completed', content: 'Allowed' })
  } finally { await machine.close() }
})

test('development build imports an accepted installation without copying its grants or using host source paths', async t => {
  const machine = await compose(join(directory(t), 'state.sqlite'), [], 2, { load: compositionLoader(catalog, [], javascript) })
  try {
    const root = await machine.prepare(library(' installed'), [])
    const tools = new Development(developmentAccess(machine), [], { calls: 12, steps: 20, concurrency: 2, timeout: 20000 }, new SystemClock(), undefined, builds.files).bindings
    async function execute(name: string, args: Json) {
      const binding = tools.find(binding => binding.id === name)!
      assert.ok('tool' in binding)
      const result = await callTool(machine, binding, args)
      assert.equal(result.isError, false, JSON.stringify(result.content))
      return result.content as Record<string, Json>
    }
    const built = await execute("machine.package.build", builds.capture({ sources: [delegate('agent', 'validate')], entry: 'agent',
      imports: [{ name: 'validate', root, export: 'check' }] }))
    const installed = await execute("machine.package.prepare", { root: built.root! })
    const started = await execute("machine.package.start", { root: installed.root!, entry: 'agent', input: 'Development' })
    assert.deepEqual(await machine.run(started.executionId as string), { status: 'completed', content: 'Development installed' })
    const packaged = (await machine.value(built.root as string)) as {content: {$ref: string}}
    const accepted = (await machine.value(packaged.content.$ref)) as { imports: { composition: { $ref: string } }[] }
    assert.equal(accepted.imports[0]!.composition.$ref, importBundle(library(' installed')).root)
  } finally { await machine.close() }
})

test('startup loads the same imported code closure after all original source and library files are removed', async t => {
  const path = directory(t)
  writeFileSync(join(path, 'library.bundle'), library(' startup'))
  writeFileSync(join(path, 'main.md'), delegate('main', 'validate').content)
  writeFileSync(join(path, 'package.yaml'), stringify({kind: 'agent', name: 'test/main', version: '1', title: 'Test agent', description: 'Controlled application fixture', entry: 'main', imports: [{name: 'validate', bundle: 'library.bundle', export: 'check'}]}))
  writeFileSync(join(path, 'machine.yaml'), stringify({ packages: {"test/main": {version: "1", source: './package.yaml'}}, entry: "test/main", permissions: [],
    limits: { calls: 12, steps: 20, concurrency: 2, timeout: 20000 } }))
  const bytes = await buildAssembly(join(path, 'machine.yaml'))
  for (const name of ['main.md', 'library.bundle', 'machine.yaml']) rmSync(join(path, name))
  await assert.rejects(() => openAssembly(join(path, 'refused.sqlite'), bytes, [], {}, async () => { throw new Error('Unexpected network') }), /runtime is unavailable/)
  const {machine, assembly} = await openAssembly(join(path, 'state.sqlite'), bytes, [], {}, async () => { throw new Error('Unexpected network') }, javascript)
  try {
    checkAssembly(machine, assembly)
    const id = await machine.start(assembly.entry!.target, 'Loaded', assembly.entry!.permissions, budget())
    assert.deepEqual(await machine.run(id), { status: 'completed', content: 'Loaded startup' })
    assert.equal(address(machine.inspect(id).target), address(machine.targets.find(target => target.id === assembly.entry!.target)))
  } finally { await machine.close() }
})
