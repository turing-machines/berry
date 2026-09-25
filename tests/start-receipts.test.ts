import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { batch, FaultStore, limits, program, setup, tool } from './helpers.ts'

test('start receipts preserve one execution and the first deadline, including after completion and reopen', async () => {
  let effects = 0
  const bindings = [program(batch), tool(async () => {
    effects++
    return { isError: false, content: 'done' }
  })]
  const first = setup(bindings)
  const id = first.control.start('main', 'input', ['echo'], limits, 'request-1')
  const revision = first.history.revision
  assert.equal(first.control.start('main', 'input', ['echo'], { ...limits, deadline: 20_000 }, 'request-1'), id)
  assert.equal(first.history.revision, revision)
  assert.equal(first.control.view(id).limits.deadline, limits.deadline)
  for (const attempt of [
    () => first.control.start('main', 'changed', ['echo'], limits, 'request-1'),
    () => first.control.start('main', 'input', [], limits, 'request-1'),
    () => first.control.start('main', 'input', ['echo'], { ...limits, calls: 21 }, 'request-1'),
  ]) assert.throws(attempt, /Conflicting/)
  await first.control.run(id)
  const records = [...first.store.read()]
  first.control.close()
  const restored = setup(bindings, new MemoryStore(records))
  restored.clock.time = 30_000
  assert.equal(restored.control.start('main', 'input', ['echo'], limits, 'request-1'), id)
  assert.equal(restored.history.revision, records.length)
  assert.equal(restored.control.view(id).requestId, 'request-1')
  await restored.control.run(id)
  assert.equal(effects, 2)
  restored.control.close()
  const changed = setup([{ ...bindings[0]!, version: '2' }, bindings[1]!], new MemoryStore(records))
  assert.throws(() => changed.control.start('main', 'input', ['echo'], limits, 'request-1'), /Conflicting/)
  changed.control.close()
})

test('lost start acknowledgement commits the receipt and execution together or neither', () => {
  for (const after of [false, true]) {
    const store = new FaultStore()
    const bindings = [program(batch)]
    const first = setup(bindings, store)
    store.failAt = first.history.revision
    store.after = after
    assert.throws(() => first.control.start('main', undefined, [], limits, 'receipt'), /Injected/)
    assert.equal(first.control.available, false)
    assert.throws(() => first.control.start('main', undefined, [], limits, 'receipt'), /reopen/)
    const records = [...store.read()]
    first.control.close()
    const restored = setup(bindings, new MemoryStore(records))
    assert.equal(restored.control.executions.length, after ? 1 : 0)
    const id = restored.control.start('main', undefined, [], limits, 'receipt')
    assert.equal(restored.control.start('main', undefined, [], limits, 'receipt'), id)
    assert.equal(restored.control.executions.length, 1)
    restored.control.close()
  }
})

test('starts without receipts stay distinct; malformed or duplicate recorded receipts are rejected', () => {
  const bindings = [program(batch)]
  const first = setup(bindings)
  assert.notEqual(first.control.start('main', undefined, [], limits), first.control.start('main', undefined, [], limits))
  assert.throws(() => first.control.start('main', undefined, [], limits, ''), /Invalid/)
  const id = first.control.start('main', undefined, [], limits, 'receipt')
  const start = first.history.commits.at(-1)!.events[0] as Record<string, any>
  first.history.commit(first.history.revision, [{ ...start, executionId: `${id}-duplicate`, rootId: `${id}-duplicate` }])
  const records = [...first.store.read()]
  first.control.close()
  assert.throws(() => setup(bindings, new MemoryStore(records)), /duplicate start receipt/)
})
