import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Step, Binding } from '../machine/control/step.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { setup, limits, program, tool, flush } from './helpers.ts'

test('a pending computation does not hold the pump, other executions, tools or deadline admission', { timeout: 3000 }, async () => {
  const entered = Promise.withResolvers<void>(), computed = Promise.withResolvers<Step>()
  let computations = 0, effects = 0
  const slow = program(() => { computations++; entered.resolve(); return computed.promise }, 'slow')
  const fast = program(({ results }) => results.length
    ? { state: null, calls: [], consume: results.map(result => result.id), result: { status: 'completed', content: ['done'] } }
    : { state: null, calls: [{ target: 'echo' }], consume: [] }, 'fast')
  const { control, clock } = await setup([slow, fast, tool(async () => { effects++; return { isError: false, content: 'done' } })], undefined, undefined, 1)
  let pumping: Promise<void> | undefined
  try {
    const waiting = await control.start('slow', undefined, [], limits)
    const running = await control.start('fast', undefined, ['echo'], limits)
    let passed = false
    pumping = control.pump().then(() => { passed = true })
    await entered.promise
    await flush()
    assert.equal(passed, true, 'pump must finish without awaiting the computation')
    await pumping
    assert.deepEqual(await control.run(running), { status: 'completed', content: ['done'] })
    assert.equal(effects, 1)
    assert.equal(computations, 1, 'repeated passes must share one pending computation per execution')
    clock.time = limits.deadline
    assert.equal((await control.run(waiting)).status, 'deadline')
    computed.reject(new Error('Late computation failure'))
    await flush()
    assert.equal(control.view(waiting).outcome?.status, 'deadline')
    assert.equal(control.available, true)
  } finally {
    computed.resolve({ state: null, consume: [], calls: [] })
    await pumping?.catch(() => {})
    await control.close()
  }
})

test('run returns cancellation without waiting for a computing binding to settle', { timeout: 3000 }, async () => {
  const entered = Promise.withResolvers<void>(), computed = Promise.withResolvers<Step>()
  const { control } = await setup([program(() => { entered.resolve(); return computed.promise })])
  let running: ReturnType<typeof control.run> | undefined
  try {
    const id = await control.start('main', undefined, [], limits)
    let finished = false
    running = control.run(id).then(outcome => { finished = true; return outcome })
    await entered.promise
    await control.cancel(id)
    // run polls at most every 20 ms through the injected clock.
    await new Promise(resolve => setTimeout(resolve, 80))
    assert.equal(finished, true)
    assert.equal((await running).status, 'cancelled')
  } finally {
    computed.resolve({ state: null, consume: [], calls: [] })
    await running?.catch(() => {})
    await control.close()
  }
})

test('a settled computation retains its value while waiting for admission', { timeout: 3000 }, async () => {
  const computed = Promise.withResolvers<Step>()
  const { control } = await setup([program(() => computed.promise)])
  try {
    const id = await control.start('main', undefined, [], limits)
    await control.pump()
    const content = ['original']
    computed.resolve({ state: null, calls: [], consume: [], result: { status: 'completed', content } })
    await flush()
    content[0] = 'mutated'
    assert.deepEqual(await control.run(id), { status: 'completed', content: ['original'] })
  } finally { computed.resolve({ state: null, calls: [], consume: [] }); await control.close() }
})

test('reopening recomputes an unaccepted proposal and a late result cannot write into the closed machine', { timeout: 3000 }, async () => {
  const computed = Promise.withResolvers<Step>()
  let computations = 0
  const binding = program(() => ++computations === 1 ? computed.promise
    : Promise.resolve({ state: null, calls: [], consume: [], result: { status: 'completed', content: ['recomputed'] } }))
  const first = await setup([binding])
  try {
    const id = await first.control.start('main', undefined, [], limits)
    await first.control.pump()
    const records = await Array.fromAsync(first.store.read())
    await first.control.close()
    computed.resolve({ state: null, calls: [], consume: [], result: { status: 'completed', content: ['obsolete'] } })
    await flush()
    assert.equal(first.control.view(id).outcome, null)
    const reopened = await setup([binding], new MemoryStore(records))
    try {
      assert.deepEqual(await reopened.control.run(id), { status: 'completed', content: ['recomputed'] })
      assert.equal(computations, 2)
    } finally { await reopened.control.close() }
  } finally { computed.resolve({ state: null, calls: [], consume: [] }); await first.control.close() }
})

test('cancellation commits while code computes; its late proposal cannot admit calls', { timeout: 3000 }, async () => {
  const entered = Promise.withResolvers<void>(), computed = Promise.withResolvers<Step>()
  let effects = 0
  const binding = program(() => { entered.resolve(); return computed.promise })
  const { control } = await setup([binding, tool(async () => { effects++; return { isError: false, content: 'effect' } })])
  try {
    const id = await control.start('main', undefined, ['echo'], limits)
    const pumping = control.pump()
    await entered.promise
    await control.cancel(id)
    assert.equal(control.view(id).outcome?.status, 'cancelled')
    computed.resolve({ state: null, consume: [], calls: [{ target: 'echo' }] })
    await pumping
    assert.equal(control.view(id).calls.length, 0)
    assert.equal(effects, 0)
  } finally { computed.resolve({ state: null, consume: [], calls: [] }); await control.close() }
})

test('new input invalidates an asynchronous proposal and the next computation sees the accepted message', { timeout: 3000 }, async () => {
  const entered = Promise.withResolvers<void>(), computed = Promise.withResolvers<Step>()
  let first = true
  const binding: Binding = { id: 'main', version: '1', definition: { name: 'main', description: 'Async input witness' },
    port: { input: true, output: false, limits: { messages: 8, bytes: 4096, pending: 4 } },
    step: ({ messages }) => {
      if (first) { first = false; entered.resolve(); return computed.promise }
      return { state: null, calls: [], consume: [], consumeMessages: messages.map(message => message.id),
        result: { status: 'completed', content: String(messages[0]!.content) } }
    } }
  const { control } = await setup([binding])
  try {
    const id = await control.start('main', undefined, [], limits)
    const pumping = control.pump()
    await entered.promise
    await control.send(id, { id: 'new-input', content: 'Accepted input' })
    computed.resolve({ state: null, calls: [], consume: [], result: { status: 'completed', content: 'Stale result' } })
    await pumping
    assert.equal(control.view(id).outcome, null)
    assert.deepEqual(await control.run(id), { status: 'completed', content: 'Accepted input' })
  } finally { computed.resolve({ state: null, consume: [], calls: [] }); await control.close() }
})
