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
