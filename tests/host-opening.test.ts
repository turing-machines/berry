import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay, setImmediate as nextTurn} from 'node:timers/promises'
import {Host} from '../host/host.ts'
import {Extension} from '../adapters/extension.ts'
import type {Executor} from '../runtime/control/executor.ts'
import {Logger} from '../utils/log.ts'

const clock = {now: Date.now, wait: (ms: number, signal: AbortSignal) => ms === 0 ? nextTurn(undefined, {signal}) : delay(ms, undefined, {signal})}
const limits = {receipts: 8, sessions: 2, calls: 4, dispatches: 2, cleanupMs: 2000, valueBytes: 65536, io: {messages: 2, bytes: 1024}}

test('host supplies facilities to the engine and joins calls before releasing those facilities', {timeout: 5000}, async t => {
  const ready = Promise.withResolvers<void>(), releasing = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
  const events: string[] = []
  class Facility extends Extension<Executor> {
    start(): Executor {
      events.push('facility opened')
      return {execute: async ctx => {ready.resolve(); await ctx.io.read(); return {status: 'completed', value: ctx.input}},
        release: async () => {events.push('call releasing'); releasing.resolve(); await release.promise; events.push('call released')}}
    }
    async close() {events.push('facility released')}
  }
  const facility = new Facility('facility')
  let reentrant: Promise<void> | undefined
  const log = new Logger({level: 'trace', timestamp: () => new Date().toISOString(), monotonic: performance.now.bind(performance), sink: {write(record) {
    if (record.name === 'operation.started' && record.attributes.operation === 'host.close') reentrant = host.close()
  }}})
  const host = await Host.open({extensions: [facility], log, configure: context => ({id: 'host', identify: randomUUID, clock, limits,
    bindings: [{id: 'entry', body: null, executor: context.get(facility)}]})}, t.signal)
  t.after(async () => {release.resolve(); await host.close()})
  await assert.rejects(host.runtime.start('entry', null, {permissions: [], deadline: Date.now() + 3000}))
  const session = (await host.runtime.start('entry', 'input', {permissions: ['entry'], deadline: Date.now() + 3000})).attachment!
  await ready.promise
  const closing = host.close()
  assert.equal(host.close(), closing)
  await assert.rejects(host.runtime.start('entry', null, {permissions: ['entry'], deadline: Date.now() + 3000}), /closed/)
  await releasing.promise
  assert.deepEqual(events, ['facility opened', 'call releasing'])
  release.resolve()
  await closing
  assert.equal(reentrant, closing)
  assert.deepEqual(events, ['facility opened', 'call releasing', 'call released', 'facility released'])
  assert.equal((await session.done).thread.call.release, 'released')
  assert.equal(host.runtime.active, 0)
})

test('failed host assembly releases its acquired graph, while another host remains usable', {timeout: 5000}, async t => {
  const events: string[] = []
  class Facility extends Extension<Executor> {
    start(): Executor {return {execute: async ctx => ({status: 'completed', value: ctx.input}), release: async () => {}}}
    async close() {events.push(this.id)}
  }
  const root = new Facility('root'), dependent = new Facility('dependent', [root]), peer = new Facility('peer')
  const running = await Host.open({extensions: [peer], configure: context => ({id: 'peer', identify: randomUUID, clock, limits,
    bindings: [{id: 'entry', body: null, executor: context.get(peer)}]})}, t.signal)
  t.after(() => running.close())
  await assert.rejects(Host.open({extensions: [dependent], configure: () => {throw new Error('Invalid host configuration')}}, t.signal), /Invalid host configuration/)
  assert.deepEqual(events, ['dependent', 'root'])
  const stopped = new AbortController(), reason = new Error('Placement withdrawn')
  await assert.rejects(Host.open({extensions: [new Facility('withdrawn')], configure() {
    stopped.abort(reason)
    return {id: 'withdrawn', identify: randomUUID, clock, limits, get bindings(): never {throw new Error('Engine constructed after cancellation')}}
  }}, stopped.signal), error => error === reason)
  assert.deepEqual(events, ['dependent', 'root', 'withdrawn'])
  const sessions = await Promise.all([41, 99].map(async input => (await running.runtime.start('entry', input,
    {permissions: ['entry'], deadline: Date.now() + 3000})).attachment!))
  assert.deepEqual((await Promise.all(sessions.map(session => session.done))).map(view => view.thread.call.outcome),
    [41, 99].map(value => ({status: 'completed', value})))
  await running.close()
  assert.deepEqual(events, ['dependent', 'root', 'withdrawn', 'peer'])
})

test('late session release closes the host supplier exactly once after the shutdown report', {timeout: 5000}, async t => {
  const closing = Promise.withResolvers<void>(), receipt = Promise.withResolvers<void>(), released = Promise.withResolvers<void>()
  let releases = 0
  class Facility extends Extension<Executor> {
    start(): Executor {return {execute: async () => ({status: 'completed', value: 'accepted'}),
      async releaseRetained() {closing.resolve(); await receipt.promise}}}
    async close() {releases++; released.resolve()}
  }
  const facility = new Facility('facility')
  const host = await Host.open({extensions: [facility], configure: context => ({id: 'late', identify: randomUUID, clock,
    limits: {...limits, cleanupMs: 50}, bindings: [{id: 'entry', body: null, executor: context.get(facility)}]})}, t.signal)
  try {
    const session = (await host.runtime.start('entry', null, {permissions: ['entry'], deadline: Date.now() + 3000})).attachment!
    await closing.promise
    const report = host.close()
    await assert.rejects(report, /resource release deadline/)
    assert.equal(releases, 0)
    receipt.resolve()
    await released.promise
    assert.equal(session.view.thread.call.outcome?.value, 'accepted')
    assert.equal(host.runtime.idle, true)
    assert.equal(host.close(), report)
    assert.equal(releases, 1)
  } finally {receipt.resolve(); await host.close().catch(() => {})}
})

test('host keeps facilities owned when the runtime reports unconfirmed call cleanup', {timeout: 5000}, async t => {
  let releases = 0
  class Facility extends Extension<Executor> {
    start(): Executor {
      return {execute: async () => ({status: 'completed', value: 'Accepted result'}),
        release: async () => {throw new Error('Native release acknowledgement lost')}}
    }
    async close() {releases++}
  }
  const facility = new Facility('facility')
  const host = await Host.open({extensions: [facility], configure: context => ({id: 'uncertain', identify: randomUUID, clock, limits,
    bindings: [{id: 'entry', body: null, executor: context.get(facility)}]})}, t.signal)
  const session = (await host.runtime.start('entry', null, {permissions: ['entry'], deadline: Date.now() + 3000})).attachment!
  assert.equal((await session.done).thread.call.release, 'failed')
  const closing = host.close()
  await assert.rejects(closing, /release is unconfirmed/)
  assert.equal(host.close(), closing)
  assert.equal(releases, 0)
  assert.equal(session.view.thread.call.outcome?.value, 'Accepted result')
})
