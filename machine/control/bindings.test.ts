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
  pending.prepare([{...original, version: '2'}])()
  assert.equal(pending.get(target), undefined, 'A same-name replacement cannot resolve the original hold')
  first(); first()
  assert.equal(pending.preparing(target), true)
  second()
  assert.equal(pending.preparing(target), false)
  assert.equal(pending.get(target), undefined)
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
