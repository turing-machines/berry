import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Step, Binding } from '../machine/control/step.ts'
import { setup, limits, program, tool } from './helpers.ts'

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
