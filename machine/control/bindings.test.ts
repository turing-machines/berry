import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Bindings } from './bindings.ts'
import type { ToolResult } from './tool.ts'

test('registration pins the callable contract and method while preserving the adapter state', async () => {
  class Counter {
    definition = { name: 'counter', description: 'Count calls' }
    count = 0
    async execute(): Promise<ToolResult> { return { isError: false, content: String(++this.count) } }
  }
  const counter = new Counter()
  const bindings = new Bindings([{ id: 'counter', version: '1', tool: counter }])
  counter.definition.description = 'Changed after registration'
  counter.execute = async () => ({ isError: false, content: 'Replacement' })
  const binding = bindings.get('counter')!
  assert.ok('tool' in binding.implementation)
  const call = { id: 'test-call', signal: new AbortController().signal }
  assert.deepEqual(await binding.implementation.tool.execute(undefined, call), { isError: false, content: '1' })
  assert.deepEqual(await binding.implementation.tool.execute(undefined, call), { isError: false, content: '2' })
  assert.equal(binding.implementation.tool.definition.description, binding.target.definition.description)
  assert.equal(counter.count, 2)
})

test('a delayed publication cannot replace an already configured implementation under the same target', async () => {
  const bindings = new Bindings([])
  const first = { id: 'main', version: '1', definition: { name: 'main', description: 'Pinned step' },
    step: () => ({ state: 'first', consume: [], calls: [] }) }
  const publishFirst = bindings.prepare([first])
  const publishSecond = bindings.prepare([{ ...first, step: () => ({ state: 'second', consume: [], calls: [] }) }])
  publishFirst()
  const configured = bindings.get('main')
  publishSecond()
  const current = bindings.get('main')!.implementation
  assert.ok('step' in current)
  assert.equal((await current.step({ state: null, input: undefined, calls: [], results: [], messages: [], budget: { calls: 20, steps: 20, time_ms: 9000 } })).state, 'first')
  assert.equal(bindings.get('main'), configured)
})

test('preparation holds only an exact pending identity and each borrower releases its own hold', () => {
  const original = {id: 'operation', version: '1', tool: {definition: {name: 'operation', description: 'Original identity'},
    execute: async () => ({isError: false, content: null})}}
  const target = new Bindings([original]).targets[0]!, pending = new Bindings([])
  const first = pending.defer([target, target]), second = pending.defer([target])
  assert.equal(pending.preparing(target), true)
  assert.equal(pending.get(target), undefined)
  assert.deepEqual(pending.targets, [], 'Waiting publishes no callable or capability')
  assert.deepEqual(pending.describe(target), target, 'The accepted contract is readable without a callable')
  pending.prepare([{...original, version: '2'}])()
  assert.equal(pending.get(target), undefined, 'A same-name replacement cannot resolve the original hold')
  first(); first()
  assert.equal(pending.preparing(target), true)
  second()
  assert.equal(pending.preparing(target), false)
  assert.equal(pending.get(target), undefined)
})

test('historical descriptions never select an ambiguous name or install a callable', () => {
  const source = {id: 'operation', version: '1', tool: {definition: {name: 'operation', description: 'Original'},
    execute: async () => ({isError: false, content: null})}}
  const first = new Bindings([source]).targets[0]!, second = {...first, version: '2'}
  const bindings = new Bindings([]), release = bindings.defer([first, second])
  assert.equal(bindings.has(first.id), true)
  assert.equal(bindings.describe(first.id), undefined)
  assert.deepEqual(bindings.describe(first), first)
  assert.deepEqual(bindings.describe(second), second)
  assert.equal(bindings.get(first), undefined)
  assert.deepEqual(bindings.implementations, [])
  release()
  assert.equal(bindings.preparing(first), false)
  assert.deepEqual(bindings.describe(first), first, 'Release ends loading, not accepted History')
})

test('an exact implementation is usable while another preparation still holds the same Target', () => {
  const original = {id: 'operation', version: '1', tool: {definition: {name: 'operation', description: 'Original identity'},
    execute: async () => ({isError: false, content: null})}}
  const target = new Bindings([original]).targets[0]!, pending = new Bindings([])
  const release = pending.defer([target])
  pending.prepare([original])()
  assert.equal(pending.preparing(target), false)
  assert.ok(pending.get(target))
  release()
  assert.ok(pending.get(target))
})

test('a prepared implementation is prepared again as itself, under the contract it was pinned with', async () => {
  const executed: unknown[] = []
  const tool = { definition: { name: 'echo', description: 'Echo input' }, async execute(args: unknown): Promise<ToolResult> {executed.push(args); return { isError: false, content: 'done' }} }
  const first = new Bindings([{ id: 'echo', version: '1', tool }]).implementations[0]!
  const again = new Bindings([first]), reused = again.implementations[0]!
  assert.equal(reused, first, 'Preparing a pinned implementation adds no wrapper')
  assert.equal(again.get('echo')!.target, new Bindings([first]).get('echo')!.target)
  assert.ok('tool' in reused)
  await reused.tool.execute('input', { id: 'call', signal: new AbortController().signal })
  assert.deepEqual(executed, ['input'])
  // The pinned contract still decides identity: another version is another Target.
  assert.throws(() => again.prepare([{ id: 'echo', version: '2', tool }]), /identity cannot change/)
})
