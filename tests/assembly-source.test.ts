import assert from 'node:assert/strict'
import {test} from 'node:test'
import {AssemblySource, assemblyConfiguration, openAssembly} from '../composition/assembly.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {program} from './helpers.ts'
import type {Binding} from '../machine/control/step.ts'

const limits = {calls: 4, steps: 8, concurrency: 2, timeout: 10000}
const noNetwork: typeof fetch = async () => {throw new Error('Source preparation must not perform model requests')}
function bytes(permissions = ['owner']) {
  const memory = new Memory()
  const root = memory.put({implementation: 'assembly-v1', packages: [], capabilities: ['main', 'owner'],
    entry: 'main', permissions, limits})
  return exportBundle(memory, root)
}
function bindings(owner: string): readonly Binding[] {
  return [program(({state, results}) => state === null
    ? {state: 'reading', consume: [], calls: [{target: 'owner'}]}
    : {state, consume: results.map(result => result.id), calls: [],
      result: {status: 'completed', content: results.map(result => String(result.outcome.content))}}),
  {id: 'owner', version: '1', tool: {definition: {name: 'owner', description: 'Read the current machine owner', output: {type: 'string'}},
    execute: async () => ({isError: false, content: owner})}}]
}

test('a prepared assembly retains its own immutable bytes and configuration', () => {
  const input = bytes(), expected = new Uint8Array(input), source = new AssemblySource(input)
  input.fill(0)
  const exported = source.bundle()
  assert.deepEqual(exported, expected)
  exported.fill(0)
  assert.deepEqual(source.bundle(), expected)
  assert.strictEqual(assemblyConfiguration(source), source.configuration)
  assert.deepEqual(assemblyConfiguration(expected), source.configuration)
  assert.throws(() => (source.data.permissions as string[]).push('foreign-owner'), TypeError)
  assert.throws(() => (source.data.limits as {calls: number}).calls = 100, TypeError)
  assert.deepEqual(source.data.permissions, ['owner'])
  assert.equal(source.data.limits.calls, limits.calls)
  assert.throws(() => new AssemblySource(input), /bundle/i)
})

test('machines share the prepared source while keeping bindings, usage and durable state separate', async t => {
  const source = new AssemblySource(bytes()), leftStore = new MemoryStore(), rightStore = new MemoryStore()
  const left = await openAssembly(leftStore, source, bindings('left'), {}, noNetwork)
  t.after(() => left.machine.close())
  const right = await openAssembly(rightStore, source, bindings('right'), {}, noNetwork)
  t.after(() => right.machine.close())
  assert.strictEqual(left.assembly.source, source)
  assert.strictEqual(right.assembly.source, source)
  assert.notEqual(left.machine.id, right.machine.id)
  assert.notStrictEqual(left.assembly.catalog, right.assembly.catalog)
  assert.notStrictEqual(left.assembly.usage, right.assembly.usage)
  assert.notStrictEqual(left.assembly.bindings, right.assembly.bindings)
  const run = async (machine: typeof left.machine) => machine.run(await machine.start('main', undefined, ['owner'],
    {calls: limits.calls, steps: limits.steps, concurrency: limits.concurrency, deadline: Date.now() + limits.timeout}))
  assert.deepEqual(await run(left.machine), {status: 'completed', content: ['left']})
  assert.deepEqual(await run(right.machine), {status: 'completed', content: ['right']})
  await left.machine.state!.set('owner', 'witness', 0, 'left only')
  assert.equal((await right.machine.state!.get('owner', 'witness')).version, 0)
  const leftHistory = await Array.fromAsync(leftStore.read())
  await left.machine.close()
  assert.deepEqual(await run(right.machine), {status: 'completed', content: ['right']})
  assert.deepEqual(await Array.fromAsync(leftStore.read()), leftHistory)
})

test('a shared current distribution cannot replace a machine retained source or another machine grants', async t => {
  const original = new AssemblySource(bytes()), replacement = new AssemblySource(bytes([])), firstStore = new MemoryStore()
  const installed = {managed: true as const, bind: () => bindings('controlled owner')}
  const first = await openAssembly(firstStore, original, installed, {}, noNetwork)
  const identity = first.machine.id, history = await Array.fromAsync(firstStore.read())
  await first.machine.close()
  const restoredStore = new MemoryStore(history)
  const restored = await openAssembly(restoredStore, replacement, installed, {}, noNetwork)
  t.after(() => restored.machine.close())
  assert.equal(restored.machine.id, identity)
  assert.equal(restored.assembly.source.root, original.root)
  assert.deepEqual(restored.assembly.grants, ['owner'])
  assert.deepEqual((await Array.fromAsync(restoredStore.read())).slice(0, history.length), history)
  const fresh = await openAssembly(new MemoryStore(), replacement, installed, {}, noNetwork)
  t.after(() => fresh.machine.close())
  assert.strictEqual(fresh.assembly.source, replacement)
  assert.deepEqual(fresh.assembly.grants, [])
  assert.deepEqual(replacement.data.permissions, [])
})
