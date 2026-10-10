import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Host} from '../composition/host.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import type {HostChannel} from '../server/channel.ts'

function channel(id: string, events: string[]): HostChannel {
  return {name: 'selected', open: async () => {events.push('open ' + id)}, close: async () => {events.push('close ' + id)},
    read: async () => null, send: async () => null, subscribe: async function* () {}}
}

for (const dynamic of [false, true]) test(`host retains original channel ownership across ${dynamic ? 'discovery changes' : 'caller array mutation'}`, async t => {
  const events: string[] = [], original = channel('original', events), replacement = channel('replacement', events)
  const selected = [original]
  const machine = await compose(new MemoryStore(), [], 1)
  const host = new Host(machine, {token: 'a'.repeat(32), limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}},
    new SystemClock(), dynamic ? () => selected : selected)
  t.after(() => host.close())
  if (!dynamic) selected[0] = replacement
  await host.listen()
  if (dynamic) selected[0] = replacement
  original.close = async () => {throw new Error('The original admitted cleanup was replaced')}
  await host.close()
  await host.closed
  assert.deepEqual(events, dynamic ? ['open original', 'close replacement', 'close original'] : ['open original', 'close original'])
})

test('failed current discovery does not prevent releasing original channels and the machine', async t => {
  const events: string[] = [], original = channel('original', events)
  let fail = false
  const machine = await compose(new MemoryStore(), [], 1)
  const host = new Host(machine, {token: 'a'.repeat(32), limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}},
    new SystemClock(), () => {if (fail) throw new Error('Current discovery is unavailable'); return [original]})
  t.after(async () => {await host.close().catch(() => {}); await machine.close()})
  await host.listen()
  fail = true
  await host.close()
  await assert.rejects(host.closed, /Current discovery is unavailable/)
  assert.deepEqual(events, ['open original', 'close original'])
  assert.equal(machine.available, false)
})

test('channel admission captures matching open and close hooks before awaiting another channel', async t => {
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>(), events: string[] = []
  const first = {...channel('first', events), name: 'first'}, second = channel('second', events)
  first.open = async () => {entered.resolve(); await resume.promise}
  const machine = await compose(new MemoryStore(), [], 1)
  const host = new Host(machine, {token: 'a'.repeat(32), limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}},
    new SystemClock(), [first, second])
  const opening = host.listen()
  t.after(async () => {resume.resolve(); await opening.catch(() => {}); await host.close()})
  await entered.promise
  second.open = second.close = async () => {throw new Error('Replaced lifecycle hook')}
  resume.resolve()
  await opening
  await host.close(); await host.closed
  assert.deepEqual(events, ['open second', 'close second', 'close first'])
})

test('repeated listener attachment retains its original cleanup callback', async t => {
  const machine = await compose(new MemoryStore(), [], 1), stopped = Promise.withResolvers<void>()
  const host = new Host(machine, {token: 'a'.repeat(32), limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}}, new SystemClock())
  let closes = 0
  const listener = {closed: stopped.promise, close: async () => {closes++; stopped.resolve()}}
  t.after(() => host.close())
  host.attach(listener)
  listener.close = async () => {throw new Error('Replaced listener cleanup')}
  host.attach(listener)
  await host.close(); await host.closed
  assert.equal(closes, 1)
})
