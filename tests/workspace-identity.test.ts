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
