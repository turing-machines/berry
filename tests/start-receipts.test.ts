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
  const first = await setup(bindings)
  const id = await first.control.start('main', 'input', ['echo'], limits, 'request-1')
  const revision = first.history.revision
  assert.equal(await first.control.start('main', 'input', ['echo'], { ...limits, deadline: 20_000 }, 'request-1'), id)
  assert.equal(first.history.revision, revision)
  assert.equal(first.control.view(id).limits.deadline, limits.deadline)
  for (const attempt of [
    async () => await first.control.start('main', 'changed', ['echo'], limits, 'request-1'),
    async () => await first.control.start('main', 'input', [], limits, 'request-1'),
    async () => await first.control.start('main', 'input', ['echo'], { ...limits, calls: 21 }, 'request-1'),
  ]) await assert.rejects(attempt, /Conflicting/)
  await first.control.run(id)
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  const restored = await setup(bindings, new MemoryStore(records))
  restored.clock.time = 30_000
  assert.equal(await restored.control.start('main', 'input', ['echo'], limits, 'request-1'), id)
  assert.equal(restored.history.revision, records.length)
  assert.equal(restored.control.view(id).requestId, 'request-1')
  await restored.control.run(id)
  assert.equal(effects, 2)
  await restored.control.close()
  const changed = await setup([{ ...bindings[0]!, version: '2' }, bindings[1]!], new MemoryStore(records))
  await assert.rejects(async () => await changed.control.start('main', 'input', ['echo'], limits, 'request-1'), /Conflicting/)
  await changed.control.close()
})

test('lost start acknowledgement commits the receipt and execution together or neither', async () => {
  for (const after of [false, true]) {
    const store = new FaultStore()
    const bindings = [program(batch)]
    const first = await setup(bindings, store)
    store.failAt = first.history.revision
    store.after = after
    await assert.rejects(async () => await first.control.start('main', undefined, [], limits, 'receipt'), /Injected/)
    assert.equal(first.control.available, false)
    await assert.rejects(async () => await first.control.start('main', undefined, [], limits, 'receipt'), /reopen/)
    const records = await Array.fromAsync(store.read())
    await first.control.close()
    const restored = await setup(bindings, new MemoryStore(records))
    assert.equal(restored.control.executions.length, after ? 1 : 0)
    const id = await restored.control.start('main', undefined, [], limits, 'receipt')
    assert.equal(await restored.control.start('main', undefined, [], limits, 'receipt'), id)
    assert.equal(restored.control.executions.length, 1)
    await restored.control.close()
  }
})

test('starts without receipts stay distinct; malformed or duplicate recorded receipts are rejected', async () => {
  const bindings = [program(batch)]
  const first = await setup(bindings)
  assert.notEqual(await first.control.start('main', undefined, [], limits), await first.control.start('main', undefined, [], limits))
  await assert.rejects(async () => await first.control.start('main', undefined, [], limits, ''), /Invalid/)
  const id = await first.control.start('main', undefined, [], limits, 'receipt')
  const start = first.history.commits.at(-1)!.events[0] as Record<string, any>
  await first.history.commit(first.history.revision, [{ ...start, executionId: `${id}-duplicate`, rootId: `${id}-duplicate` }])
  const records = await Array.fromAsync(first.store.read())
  await first.control.close()
  await assert.rejects(async () => await setup(bindings, new MemoryStore(records)), /duplicate start receipt/)
})
