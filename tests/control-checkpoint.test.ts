import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Machine} from '../machine/machine.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {History} from '../machine/history/history.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import type {Binding} from '../machine/control/step.ts'
import {flush, limits, program, setup, tool} from './helpers.ts'

const port = {input: true, output: true, limits: {messages: 64, bytes: 65536, pending: 8}}
const resident: Binding = {...program(({state, messages}) => ({state: [...(state ?? []) as string[], ...messages.map(item => String(item.content))],
  consume: [], consumeMessages: messages.map(item => item.id), calls: [], wait: true,
  updates: messages.map(item => ({kind: 'message' as const, content: 'Answered ' + String(item.content)}))})), port, resume: ({state}) => state}
const caller = program(({calls, results}) => !calls.length ? {state: null, consume: [], calls: [{target: 'echo', args: {text: 'hi'}}]}
  : {state: null, consume: results.map(item => item.id), calls: [], result: results[0]!.outcome}, 'caller')
const bindings = () => [resident, caller, tool(async args => ({isError: false, content: [String((args as {text: string}).text)]}))]

const projection = (control: Control) => {
  const checkpoint = control.checkpoint()
  return {revision: checkpoint.revision, fold: JSON.parse(new TextDecoder().decode(checkpoint.bytes)) as Json}
}
const reopen = async (records: readonly string[], clock: Setup['clock'], checkpoint?: ReturnType<Control['checkpoint']>) =>
  Control.open(await History.open(new MemoryStore(records), () => 'test-machine'), new Bindings(bindings()), clock, 4, undefined, checkpoint)
type Setup = Awaited<ReturnType<typeof setup>>

// Sessions, a spawned thread, a completed Tool call, port traffic, a
// cancellation, a continuation another execution's message caused and a
// closed session, with the fold checkpointed between each.
async function varied() {
  const f = await setup(bindings())
  const machine = new Machine(f.control), points: ReturnType<Control['checkpoint']>[] = []
  const settle = async () => {for (let i = 0; i < 20; i++) {await f.control.pump(); await flush()}}
  const session = await machine.start('main', undefined, [], limits)
  await settle(); points.push(f.control.checkpoint())
  await machine.send(session, {id: 'first', content: 'Hello'})
  const thread = await machine.spawn(session, 'thread')
  await settle(); points.push(f.control.checkpoint())
  const call = await machine.start('caller', undefined, ['echo'], limits)
  await settle(); points.push(f.control.checkpoint())
  await machine.cancel(thread)
  await machine.sendThread(thread, {id: 'more', content: 'More', source: {execution: session, thread: session, call: 'send'}}, limits)
  await settle(); points.push(f.control.checkpoint())
  await machine.closeThread(session)
  await settle(); points.push(f.control.checkpoint())
  assert.equal(machine.inspect(call).outcome?.status, 'completed')
  await machine.close()
  return {...f, points, records: await Array.fromAsync(f.store.read())}
}

test('a checkpointed fold and the commits after it equal the fold of all of History', async () => {
  const f = await varied()
  const full = await reopen(f.records, f.clock), expected = projection(full)
  assert.equal(expected.revision, full.revision)
  await full.close()
  for (const point of f.points) {
    assert.ok(point.revision <= expected.revision)
    const restored = await reopen(f.records, f.clock, point)
    assert.deepEqual(projection(restored), expected, `Checkpoint at revision ${point.revision} replays to the full fold`)
    await restored.close()
  }
  // The fold of this History. When it changes, the fold changed: change
  // Control.fold with it, so no checkpoint of the earlier fold is applied.
  assert.equal(address(expected.fold), 'sha256:a9db4a590daf07e44e2f10f9a06f4f0773a82b5cfca989d04890f9f5b47c8cce')
})

test('a checkpoint that does not apply is discarded and History is replayed in full', async () => {
  const f = await varied(), point = f.points.at(-1)!
  const full = await reopen(f.records, f.clock), expected = projection(full)
  await full.close()
  for (const checkpoint of [{...point, fold: address('another fold')}, {...point, revision: expected.revision + 1},
    {...point, bytes: new Uint8Array([1, 2, 3])}]) {
    const control = await reopen(f.records, f.clock, checkpoint)
    assert.deepEqual(projection(control), expected)
    await control.close()
  }
})
