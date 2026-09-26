import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Binding } from '../machine/control/step.ts'
import type { Port } from '../machine/ports/port.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { setup, limits, tool, FaultStore } from './helpers.ts'

const port = { input: false, output: true, limits: { messages: 8, bytes: 8192, pending: 1 } }
function caller(id: string, target: string, output = true): Binding {
  return { id, version: '1', port, definition: { name: id, description: 'Forward selected output' },
    step: ({ state, results }) => state === null ? { state: true, consume: [], calls: [{ target, output }] }
      : { state, consume: results.map(r => r.id), calls: [], result: results[0]!.outcome } }
}

test('explicit forwarding composes through children, isolates siblings and preserves duplicate receipts', async () => {
  let endpoint!: Port
  const producer = { ...tool(async (_, call) => {
    endpoint = call.port!
    return new Promise<never>(() => {})
  }), port }
  const bindings = [producer, caller('child', 'echo'), caller('main', 'child'), caller('private', 'echo', false)]
  const { control } = await setup(bindings)
  try {
    const id = await control.start('main', undefined, bindings.map(b => b.id), limits)
    await control.pump()
    await control.pump()
    const child = control.view(id).calls[0]!.childId!
    const call = control.view(child).calls[0]!.id
    const data = { id: 'fragment', kind: 'message' as const, content: { parts: [{ mediaType: 'audio/wav', raw: 'AAAA' }] } }
    assert.equal(await endpoint.emit(data), 1)
    assert.equal(await endpoint.emit(data), 1)
    for (const target of [id, child, call]) assert.deepEqual((await control.read(target)).records.map(r => r.content), [data.content])
    const unrelated = await control.start('private', undefined, ['echo'], limits)
    await control.pump()
    await endpoint.emit({ id: 'hidden', kind: 'message', content: 'private' })
    assert.deepEqual((await control.read(unrelated)).records, [])
    assert.equal((await control.read(id)).records.length, 1)
    await control.cancel(id)
    await assert.rejects(async () => await control.send(id, { id: 'late', content: 'ignored' }))
  } finally { await control.close() }
})

test('forwarding respects caller bounds and does not record a source-only fragment', async () => {
  let endpoint!: Port
  const producer = { ...tool(async (_, call) => {
    endpoint = call.port!
    return new Promise<never>(() => {})
  }), port }
  const main = { ...caller('main', 'echo'), port: { ...port, limits: { ...port.limits, messages: 1 } } }
  const { control, history } = await setup([main, producer])
  try {
    const id = await control.start('main', undefined, ['echo'], limits)
    await control.pump()
    const call = control.view(id).calls[0]!.id
    await endpoint.emit({ id: 'one', kind: 'message', content: 'one' })
    const revision = history.revision
    await assert.rejects(async () => await endpoint.emitBatch([{ id: 'two', kind: 'message', content: 'two' }, { id: 'three', kind: 'message', content: 'three' }]))
    assert.equal(history.revision, revision)
    assert.equal((await control.read(id)).records.length, 1)
    assert.equal((await control.read(call)).records.length, 1)
    await control.cancel(id)
    await assert.rejects(async () => await endpoint.emit({ id: 'late', kind: 'message', content: 'late' }), /closed/)
  } finally { await control.close() }
})

test('lost forwarding acknowledgement restores both endpoints once and never repeats the producer', async () => {
  for (const after of [false, true]) {
    let endpoint!: Port, dispatched = 0
    const producer = { ...tool(async (_, call) => {
      dispatched++
      endpoint = call.port!
      return new Promise<never>(() => {})
    }), port }
    const bindings = [caller('main', 'echo'), producer]
    const store = new FaultStore(), first = await setup(bindings, store)
    const id = await first.control.start('main', undefined, ['echo'], limits)
    await first.control.pump()
    const call = first.control.view(id).calls[0]!.id
    store.failAt = first.history.revision
    store.after = after
    await assert.rejects(async () => await endpoint.emit({ id: 'one', kind: 'message', content: 'one' }), /Injected/)
    await first.control.close()
    const restored = await setup(bindings, new MemoryStore((await Array.fromAsync(store.read()))))
    try {
      assert.equal((await restored.control.read(id)).records.length, after ? 1 : 0)
      assert.equal((await restored.control.read(call)).records.length, after ? 1 : 0)
      assert.equal((await restored.control.run(id)).status, 'unknown')
      assert.equal(dispatched, 1)
    } finally { await restored.control.close() }
  }
})

test('child step output exceeding its caller quota fails finitely without a partial publication', async () => {
  const child: Binding = { id: 'child', version: '1', port, definition: { name: 'child', description: 'Publish a batch' },
    step: () => ({ state: null, consume: [], calls: [], updates: [{ kind: 'message', content: 'one' }, { kind: 'message', content: 'two' }],
      result: { status: 'completed', content: 'done' } }) }
  const main = { ...caller('main', 'child'), port: { ...port, limits: { ...port.limits, messages: 1 } } }
  const { control } = await setup([main, child])
  try {
    const id = await control.start('main', undefined, ['child'], limits)
    assert.equal((await control.run(id)).status, 'failed')
    const childId = control.view(id).calls[0]!.childId!
    assert.deepEqual((await control.read(id)).records, [])
    assert.deepEqual((await control.read(childId)).records, [])
    assert.equal(control.view(childId).outcome?.status, 'failed')
  } finally { await control.close() }
})
