import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import * as embedding from '@berry/sdk/runtime'
import {randomUUID} from 'node:crypto'

let handled = 0
const runtime = new embedding.Runtime({id: 'embedded', identify: randomUUID, clock: {now: Date.now, wait: (ms, signal) => delay(ms, undefined, {signal})},
  limits: {sessions: 2, calls: 4, dispatches: 1, receipts: 8, cleanupMs: 1000, valueBytes: 8192, io: {messages: 2, bytes: 1024}},
  bindings: [
    {id: 'increment', input: {type: 'integer'}, output: {type: 'integer'}, body: null,
      executor: {release: async () => {}, execute: async ctx => {
        handled++
        return {status: 'completed', value: Number(ctx.input) + 1}
      }}},
    {id: 'receive', body: null, imports: {increment: 'increment'},
      executor: {release: async () => {}, execute: async ctx => {
        let count = 0
        for (;;) {
          const message = await ctx.io.read()
          if (message.done) return {status: 'completed', value: count}
          const outcome = await (await ctx.call('increment', message.value)).wait()
          if (outcome.status !== 'completed') return outcome
          await ctx.io.write(outcome.value)
          count++
        }
      }}},
  ]})
try {
  assert.ok(!('resident' in runtime) && !('start' in runtime) && !('assembleControl' in embedding))
  const grant = {scope: 'owner', entries: ['receive', 'increment'], permissions: ['receive', 'increment'], deadline: Date.now() + 10000}
  const client = runtime.connect(grant)
  assert.deepEqual(Object.getOwnPropertyNames(Object.getPrototypeOf(client)).filter(key => key !== 'constructor').sort(),
    ['closeSessionInput', 'configureSession', 'deleteSession', 'dispose', 'forkSession', 'listSessionModels', 'listSessions', 'readSession', 'renameSession', 'startSession', 'stopCurrentChildCall',
      'stopSession', 'streamSessionEvents', 'writeSessionInput'].sort())
  assert.deepEqual(Object.keys(client.history).sort(), ['readEntries', 'readFile', 'readValue', 'searchEntries'])
  const resident = await client.startSession({binding: 'receive', input: null, requestId: 'mail'})
  assert.deepEqual(Object.keys(resident).sort(), ['receipt', 'sessionId'])
  await client.renameSession(resident.sessionId, 'Increment inputs')
  assert.equal((await client.readSession(resident.sessionId)).title, 'Increment inputs')
  const finite = await client.startSession({binding: 'increment', input: 40, requestId: 'finite'}, undefined, {attach: true})
  assert.deepEqual((await finite.attachment!.done).thread.call.outcome, {status: 'completed', value: 41})
  client.dispose()
  const successor = runtime.connect(grant)
  const signal = AbortSignal.timeout(2000)
  const events = await successor.streamSessionEvents(resident.sessionId, {}, signal)
  const nextEvent = async () => {
    for (;;) {
      const event = (await events.next()).value
      if (!event || !['activity', 'progress', 'telemetry'].includes(event.type)) return event
    }
  }
  for (const input of [41, 42]) {
    await successor.writeSessionInput(resident.sessionId, {value: input, requestId: String(input)})
    assert.equal((await nextEvent())?.value, input + 1)
    assert.equal((await successor.readSession(resident.sessionId)).call.outcome, null)
  }
  await successor.closeSessionInput(resident.sessionId)
  assert.deepEqual(await nextEvent(), {type: 'outcome', value: {status: 'completed', value: 2}})
  assert.equal(handled, 3)
  successor.dispose()
} finally {await runtime.close()}
console.log('embedded execution completed')
