import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {Host} from '../composition/host.ts'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {SystemClock} from '../adapters/clock/system.ts'

async function fixture(t: TestContext) {
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), events: string[] = []
  const machine = await compose(new MemoryStore(), [], 1)
  const host = new Host(machine, {token: 'a'.repeat(32), limits: {calls: 4, steps: 8, concurrency: 1, timeout: 10000}},
    new SystemClock(), [{name: 'pending', open: async () => {events.push('opening'); entered.resolve(); await finish.promise; events.push('opened')},
      close: async () => {events.push('closed')}, read: async () => null, send: async () => null, subscribe: async function* () {}}])
  const pending: Promise<unknown>[] = []
  const listen = () => {const opening = host.listen(); pending.push(opening.catch(() => {})); return opening}
  t.after(async () => {finish.resolve(); await Promise.allSettled(pending); await host.close()})
  return {host, machine, entered, finish, events, listen}
}

test('host shutdown joins pending channel opening before releasing its machine and channels', async t => {
  const f = await fixture(t), opening = f.listen()
  await f.entered.promise
  let settled = false
  const closing = f.host.close().then(() => {settled = true})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  assert.equal(f.machine.available, true, 'The opening channel still borrows its machine')
  assert.deepEqual(f.events, ['opening'])
  f.finish.resolve()
  await assert.rejects(opening, /closing|listen/i)
  await closing
  assert.deepEqual(f.events, ['opening', 'opened', 'closed'])
  assert.equal(f.machine.available, false)
})

test('concurrent listen cannot open a second copy of the same host channels', async t => {
  const f = await fixture(t), first = f.listen()
  await f.entered.promise
  const second = f.listen()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.events, ['opening'])
  await assert.rejects(second, /opening|listen/i)
  f.finish.resolve(); await first
})

test('a closed host refuses listen before invoking any channel opening', async t => {
  const f = await fixture(t)
  await f.host.close()
  f.finish.resolve()
  await assert.rejects(f.listen(), /closing|listen/i)
  assert.deepEqual(f.events, ['closed'])
})
