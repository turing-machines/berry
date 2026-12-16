import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as turn, setTimeout as delay} from 'node:timers/promises'
import {Revalidation} from '../adapters/clock/revalidation.ts'

test('consumers share a read; invalidation during it schedules new work without overlap', async () => {
  let now = 1, reads = 0
  const first = Promise.withResolvers<void>()
  const owner = new Revalidation({interval: 100, timeout: 1000, now: () => now,
    read: async () => {reads++; if (reads === 1) await first.promise}})
  const a = owner.read(), b = owner.read()
  assert.equal(a, b)
  await turn(); assert.equal(reads, 1)
  owner.invalidate(); assert.equal(owner.read(), a)
  first.resolve(); await a
  await owner.read(); assert.equal(reads, 2)
  await owner.read(); assert.equal(reads, 2)
  now += 100
  await owner.read(); assert.equal(reads, 3)
  owner.close()
})

test('failures preserve owner data and cannot cause a request on every render', async () => {
  let now = 1, reads = 0, value = 'last accepted observation'
  const owner = new Revalidation({interval: 100, timeout: 1000, now: () => now,
    read: async () => {if (++reads === 1) throw new Error('Offline'); value = 'recovered'}})
  await assert.rejects(owner.read(), /Offline/)
  for (let index = 0; index < 20; index++) await owner.read()
  assert.equal(reads, 1); assert.equal(value, 'last accepted observation')
  now += 100; await owner.read()
  assert.equal(reads, 2); assert.equal(value, 'recovered')
  owner.close()
})

test('observation interest shares one periodic lifetime and the last release stops it', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: 1})
  let reads = 0, available = true
  const owner = new Revalidation({interval: 100, timeout: 1000, available: () => available, read: async () => {reads++}})
  const a = new AbortController(), b = new AbortController()
  owner.watch(a.signal); owner.watch(a.signal); const release = owner.watch(b.signal)
  await turn(); assert.equal(reads, 1)
  t.mock.timers.tick(100); await turn(); assert.equal(reads, 2)
  a.abort(); available = false
  t.mock.timers.tick(1000); await turn(); assert.equal(reads, 2)
  available = true; await owner.read(); assert.equal(reads, 3)
  release(); release()
  t.mock.timers.tick(1000); await turn(); assert.equal(reads, 3)
  owner.close()
})

test('closing an owner cancels its read, and every read receives a terminal deadline', async () => {
  const options = {interval: 100, timeout: 20, read: async (signal: AbortSignal) => {await delay(10000, undefined, {signal})}}
  const owner = new Revalidation(options), pending = owner.read()
  owner.close()
  await assert.rejects(pending, {name: 'AbortError'})
  await assert.rejects(owner.read(), {name: 'AbortError'})
  const bounded = new Revalidation(options)
  await assert.rejects(bounded.read(), {name: 'AbortError'})
  bounded.close()
})

test('closing joins cancellation cleanup before the owner can release its dependencies', async () => {
  const entered = Promise.withResolvers<void>(), cleanup = Promise.withResolvers<void>()
  const owner = new Revalidation({interval: 100, timeout: 1000, read: async signal => {
    entered.resolve()
    try {await delay(10000, undefined, {signal})} finally {await cleanup.promise}
  }})
  const reading = assert.rejects(owner.read(), {name: 'AbortError'})
  await entered.promise
  let closed = false
  const closing = owner.close().then(() => {closed = true})
  await turn()
  assert.equal(closed, false)
  cleanup.resolve()
  await closing; await reading
  assert.equal(closed, true)
})
