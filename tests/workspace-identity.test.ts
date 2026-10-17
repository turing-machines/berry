import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp, mkdir, rename, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {hostConfiguration} from '../composition/host-configuration.ts'
import {fileTools} from '../adapters/workspace/files.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import {limits, program, setup} from './helpers.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {digest, encode} from '../machine/memory/value.ts'
import {statSync} from 'node:fs'
import {LocalComputerResource} from '../components/computer/resource.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {buildComposition} from '../native/build.ts'

test('host workspace scope survives remount identity while live replacement still refuses', async () => {
  const root = await mkdtemp(join(tmpdir(), 'berry-workspace-identity-'))
  try {
    const path = join(root, 'workspace'), identity = 'sha256:' + 'a'.repeat(64)
    await mkdir(path)
    await writeFile(join(path, 'original.txt'), 'retained')
    const original = new Workspace(path, undefined, identity), physical = new Workspace(path)
    await rename(path, join(root, 'old-mount'))
    await mkdir(path)
    await writeFile(join(path, 'original.txt'), 'retained')
    const reopened = new Workspace(path, undefined, identity)
    assert.equal(reopened.version, original.version)
    assert.notEqual(new Workspace(path).version, physical.version)
    assert.notEqual(new Workspace(path, undefined, 'sha256:' + 'b'.repeat(64)).version, original.version)
    await assert.rejects(original.path('original.txt'), /Workspace root has changed/)
    await assert.rejects(physical.path('original.txt'), /Workspace root has changed/)
    assert.equal((await reopened.read('original.txt', new AbortController().signal)).content, 'retained')
    // Equal host assertions do not attest storage continuity. The supplier must
    // independently validate its volume and fence the previous writer.
    assert.throws(() => new Workspace(path, undefined, ''), /host scope digest/)
  } finally {await rm(root, {recursive: true, force: true})}
})

test('only explicit validated host configuration selects workspace scope', () => {
  assert.equal(hostConfiguration({}).workspaceIdentity, undefined)
  const identity = 'sha256:' + 'c'.repeat(64)
  assert.equal(hostConfiguration({BERRY_WORKSPACE_IDENTITY: identity}).workspaceIdentity, identity)
  for (const value of ['', '/data/workspace', '23:5', identity + '\n']) {
    assert.throws(() => hostConfiguration({BERRY_WORKSPACE_IDENTITY: value}), /Invalid host workspace identity/)
  }
})

test('portable workspace contracts preserve unscoped identities and never alias old scoped grants', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-workspace-contract-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const local = new Workspace(root), scope = 'sha256:' + 'f'.repeat(64), scoped = new Workspace(root, undefined, scope)
  t.after(async () => {await local.close(); await scoped.close()})
  const oldVersion = (identity: string) => digest(encode({implementation: 1, root: local.root, identity,
    maxBytes: local.maxBytes, maxTextBytes: local.maxTextBytes, paths: ['relative', 'absolute']}))
  const stat = statSync(local.root)
  assert.equal(local.version, oldVersion(`${stat.dev}:${stat.ino}`))
  const operation = fileTools('computer', scoped).find(tool => tool.definition.name === 'computer.read_text')!
  const current: Binding = {id: operation.definition.name, version: scoped.version, tool: operation}
  const old = targetOf({...current, version: oldVersion(scope), tool: {...operation,
    definition: {...operation.definition, description: operation.definition.description.replace(scoped.pathDescription, local.pathDescription)}}})
  const bindings = new Bindings([current])
  assert.equal(bindings.get(old), undefined, 'A retained physical-mount grant must require its original contract or an explicit update')
  assert.deepEqual(bindings.get(current.id)?.target, targetOf(current))
})

test('a relocated volume retains file grants and accepted relative work while old mount paths gain no alias', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-workspace-relocation-')), scope = 'sha256:' + 'd'.repeat(64)
  const first = join(root, 'first-host'), second = join(root, 'second-host')
  await mkdir(first)
  await writeFile(join(first, 'retained.txt'), 'original volume content')
  const original = new Workspace(first, undefined, scope)
  t.after(async () => {await original.close(); await rm(root, {recursive: true, force: true})})
  const reader: Binding = {...program(({state, results}) => state === null
    ? {state: 'reading', calls: [{target: 'computer.read_text', args: {path: 'retained.txt'}}], consume: []}
    : {state, calls: [], consume: results.map(result => result.id), result: results[0]!.outcome}),
    definition: {name: 'main', description: 'Read the retained workspace file', output: {type: 'object'}}}
  const bindings = (workspace: Workspace) => [reader,
    ...fileTools('computer', workspace).map(tool => ({id: tool.definition.name, version: workspace.version, tool} satisfies Binding))]
  const before = bindings(original), store = new MemoryStore(), active = await setup(before, store)
  const id = await active.control.start('main', undefined, ['computer.read_text'], limits)
  const accepted = active.control.view(id), records = await Array.fromAsync(store.read())
  await active.control.close()
  await rename(first, second)
  const moved = new Workspace(second, undefined, scope)
  t.after(() => moved.close())
  const after = bindings(moved)
  assert.deepEqual(after.map(targetOf), before.map(targetOf), 'All file capability identities must survive a mount change')
  assert.notEqual(new Workspace(second, undefined, 'sha256:' + 'e'.repeat(64)).version, moved.version)
  const restored = await setup(after, new MemoryStore(records))
  t.after(() => restored.control.close())
  assert.deepEqual(restored.control.view(id), accepted)
  const outcome = await restored.control.run(id)
  assert.equal(outcome.status, 'completed', JSON.stringify(outcome))
  assert.equal((outcome.content as {content: string}).content, 'original volume content')
  assert.deepEqual((await Array.fromAsync(restored.store.read())).slice(0, records.length), records)
  await assert.rejects(moved.read(join(first, 'retained.txt'), new AbortController().signal), /leaves the workspace/)
  await assert.rejects(original.read('retained.txt', new AbortController().signal), /ENOENT|root has changed/)
})

test('selected project identity follows the logical volume and relative directory across relocation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-selected-workspace-')), first = join(root, 'before'), second = join(root, 'after')
  t.after(() => rm(root, {recursive: true, force: true}))
  await mkdir(join(first, 'project'), {recursive: true})
  await mkdir(join(first, 'project', 'nested'))
  await mkdir(join(first, 'other'))
  await writeFile(join(first, 'project', 'file.txt'), 'retained project')
  const workspace = new Workspace(first, undefined, 'sha256:' + 'a'.repeat(64)), clock = new SystemClock()
  const before = new LocalComputerResource('computer', {}, clock, undefined, undefined, first + '.processes', workspace)
  t.after(() => before.close())
  const project = await before.workspace('project', AbortSignal.timeout(5000))
  assert.equal((await before.workspace('.', AbortSignal.timeout(5000))).version, workspace.version)
  assert.equal((await before.workspace(join(first, 'project'), AbortSignal.timeout(5000))).version, project.version)
  assert.notEqual((await before.workspace('other', AbortSignal.timeout(5000))).version, project.version)
  const nested = await (await workspace.select('project')).select('nested')
  assert.equal(nested.version, (await workspace.select('project/nested')).version, 'Selection spelling cannot create another logical directory identity')
  await rename(first, second)
  const moved = new Workspace(second, undefined, workspace.scope), after = new LocalComputerResource('computer', {}, clock, undefined, undefined, second + '.processes', moved)
  t.after(() => after.close())
  const relocated = await after.workspace('project', AbortSignal.timeout(5000))
  assert.equal(relocated.version, project.version)
  assert.equal((await relocated.readText('file.txt', 1, undefined, 65536, AbortSignal.timeout(5000))).content, 'retained project')
  await assert.rejects(project.readText('file.txt', 1, undefined, 65536, AbortSignal.timeout(5000)), /ENOENT|root has changed/)
  await assert.rejects(after.workspace(join(first, 'project'), AbortSignal.timeout(5000)), /outside/)
  assert.notEqual(after.version, before.version, 'Native process capabilities retain their physical execution scope')
})

test('moving to scoped file contracts preserves old preparations and requires explicit selection of the new binding', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-workspace-upgrade-')), runtime = new JavaScript()
  t.after(async () => {await runtime.close(); await rm(directory, {recursive: true, force: true})})
  const workspace = new Workspace(directory, undefined, 'sha256:' + 'b'.repeat(64))
  await writeFile(join(directory, 'original.txt'), 'original file')
  const oldVersion = digest(encode({implementation: 1, root: workspace.root, identity: workspace.scope!,
    maxBytes: workspace.maxBytes, maxTextBytes: workspace.maxTextBytes, paths: ['relative', 'absolute']}))
  const current = fileTools('computer', workspace).find(tool => tool.definition.name === 'computer.read_text')!
  const predecessor = {...current, definition: {...current.definition, description: current.definition.description.replace(workspace.pathDescription,
    `Workspace root: ${JSON.stringify(workspace.root)}. Paths may be relative to this root or absolute within it.`)}}
  const oldBinding: Binding = {id: current.definition.name, version: oldVersion, tool: predecessor}
  const newBinding: Binding = {id: current.definition.name, version: workspace.version, tool: current}
  const source = buildComposition([{path: 'read.md', content: '---\nname: read\ndescription: Read one retained file\nlanguage: javascript\noutput: {type: object}\ntools: [computer.read_text]\n---\nexport default (_, tools) => tools["computer.read_text"]({path:"original.txt"})'}], 'read', [], ['computer.read_text'])
  const loader = compositionLoader(new ModelCatalog([]), ['computer.read_text'], runtime)
  const store = new MemoryStore(), original = await compose(store, [oldBinding], 1, {load: loader})
  const prepared = await original.prepare(source, ['computer.read_text'])
  await original.selectInstallation('files', 0, prepared)
  const selected = original.selections, accepted = original.installations.find(item => item.root === prepared)!.installation
  const records = await Array.fromAsync(store.read())
  await original.close()
  const restoredStore = new MemoryStore(records), restored = await compose(restoredStore, [newBinding], 1, {load: loader})
  t.after(() => restored.close())
  assert.deepEqual(restored.selections, selected)
  assert.deepEqual(restored.installations.find(item => item.root === prepared)!.installation, accepted)
  assert.equal(restored.installations.find(item => item.root === prepared)!.available, false)
  assert.equal(restored.hasTarget(targetOf(oldBinding)), false)
  const next = await restored.prepare(source, ['computer.read_text'])
  assert.notEqual(next, prepared)
  assert.deepEqual(restored.selections, selected, 'Preparing current code does not rewrite the selected capability grants')
  await restored.selectInstallation('files', selected[0]!.version, next)
  const call = await restored.invoke(next, 'read', null, {...limits, deadline: Date.now() + 10000})
  const result = await restored.run(call)
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.equal((result.content as {content: string}).content, 'original file')
  assert.deepEqual((await Array.fromAsync(restoredStore.read())).slice(0, records.length), records)
})
