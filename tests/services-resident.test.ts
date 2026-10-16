import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Services, ServiceUncertain, type ServiceDriver} from '../machine/services.ts'
import {State} from '../machine/history/state.ts'
import {History} from '../machine/history/history.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Logger} from '../utils/log.ts'
import {flush} from './helpers.ts'
import {ProcessTransport} from '../components/mcp/transport.ts'

async function until(condition: () => boolean | Promise<boolean>) {
  for (let index = 0; index < 100; index++) {if (await condition()) return; await flush()}
  throw new Error('Resident service did not reach the expected boundary')
}
async function resident() {
  const history = await History.open(new MemoryStore(), () => 'resident')
  const events: string[] = [], lifetimes: ReturnType<typeof Promise.withResolvers<void>>[] = []
  const waits: {ms: number; release(): void; signal: AbortSignal}[] = []
  let selected = true, cleanupFailure = false, now = 1000
  const clock = {now: () => now, wait: (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
    signal!.throwIfAborted(); const abort = () => reject(signal!.reason)
    signal!.addEventListener('abort', abort, {once: true})
    waits.push({ms, signal: signal!, release() {signal!.removeEventListener('abort', abort); resolve()}})
  })}
  const driver: ServiceDriver = {name: 'process', version: '1', validate: async () => {}, start: async id => {
    events.push('start:' + id); const done = Promise.withResolvers<void>(); lifetimes.push(done)
    return {read: () => null, done: done.promise, close: async () => {events.push('close:' + id); if (cleanupFailure) throw new Error('Unconfirmed termination')},
      io: {bytes: 1024, read: async () => ({cursor: 0, closed: false, content: {stdout: ''}}), acknowledge() {}, write: async () => {}}}
  }}
  const services = new Services(new State(history), [driver], clock, () => selected, Logger.silent())
  const record = await services.start('Resident', 'process', {}, 'resident', undefined, undefined, {id: 'component', version: 1})
  return {history, services, record, events, lifetimes, waits, revoke() {selected = false}, failCleanup() {cleanupFailure = true},
    advance(ms: number) {now += ms}}
}

test('a failing service restarts as each next incarnation after doubling delays capped at five minutes, without giving up', async () => {
  const f = await resident()
  try {
    const delays = [1000, 2000, 4000, 8000, 16000, 32000, 64000, 128000, 256000, 300000, 300000]
    for (const [index, delay] of delays.entries()) {
      f.lifetimes[index]!.reject(new Error('Process failed ' + index))
      await until(async () => (await f.services.record(f.record.id))?.status === 'failed')
      await until(() => f.waits.length === index + 1)
      assert.equal(f.waits[index]!.ms, delay)
      assert.equal((await f.services.record(f.record.id))!.reason, `Process failed ${index}. Services restarts it in ${delay / 1000} s`)
      f.waits[index]!.release()
      await until(async () => (await f.services.record(f.record.id))?.status === 'running')
    }
    const current = (await f.services.record(f.record.id))!
    assert.equal(current.restarts, delays.length); assert.equal(current.incarnation, delays.length)
    assert.deepEqual(f.events.slice(0, 5), ['start:' + f.record.id, 'close:' + f.record.id,
      'start:' + f.record.id + '/incarnation/1', 'close:' + f.record.id + '/incarnation/1', 'start:' + f.record.id + '/incarnation/2'])
  } finally {await f.services.close(); await f.history.close()}
})

test('ten minutes of healthy running renews the restart allowance of a long-lived service', async () => {
  const f = await resident()
  try {
    for (let index = 0; index < 2; index++) {
      f.lifetimes[index]!.reject(new Error('Early failure ' + index))
      await until(() => f.waits.length === index + 1)
      f.waits[index]!.release()
      await until(async () => (await f.services.record(f.record.id))?.status === 'running')
    }
    assert.equal((await f.services.record(f.record.id))!.restarts, 2)
    f.advance(600000)
    f.lifetimes[2]!.reject(new Error('Failure after a long healthy run'))
    await until(() => f.waits.length === 3)
    assert.equal(f.waits[2]!.ms, 1000, 'The renewed allowance starts from the first delay')
    f.waits[2]!.release()
    await until(async () => (await f.services.record(f.record.id))?.status === 'running')
    assert.equal((await f.services.record(f.record.id))!.restarts, 1)
  } finally {await f.services.close(); await f.history.close()}
})

test('revocation, explicit stop and unknown termination never launch a resident replacement', async () => {
  for (const reason of ['revoked', 'stopped', 'unknown'] as const) {
    const f = await resident()
    try {
      f.lifetimes[0]!.reject(reason === 'unknown' ? new ServiceUncertain('Owner is unconfirmed') : new Error('Exit'))
      await until(async () => (await f.services.record(f.record.id))?.status !== 'running')
      if (reason !== 'unknown') {
        await until(() => f.waits.length === 1)
        if (reason === 'revoked') f.revoke(); else await f.services.stop(f.record.id)
        f.waits[0]!.release()
      }
      await flush(); await flush()
      assert.equal(f.lifetimes.length, 1)
      if (reason === 'unknown') {assert.equal(f.waits.length, 0); await assert.rejects(f.services.restart(f.record.id), /termination is unavailable/)}
    } finally {await f.services.close(); await f.history.close()}
  }
})

test('stdio has one consumer; an old lease cannot stop the replacement incarnation', async () => {
  const f = await resident(), first = new AbortController(), peer = new AbortController()
  try {
    const lease = await f.services.io(f.record.id, first.signal)
    await assert.rejects(f.services.io(f.record.id, peer.signal), /already has a consumer/)
    await f.services.restart(f.record.id)
    const current = await f.services.io(f.record.id, peer.signal)
    assert.notEqual(current.signal, lease.signal)
    await lease.close()
    assert.equal((await f.services.record(f.record.id))?.status, 'running')
    assert.equal(f.events.filter(event => event.startsWith('close:')).length, 1)
    await current.close()
    assert.equal((await f.services.record(f.record.id))?.status, 'stopped')
  } finally {await f.services.close(); await f.history.close()}
})

test('unconfirmed resident cleanup is retained and blocks all replacements', async () => {
  const f = await resident(), lease = await f.services.io(f.record.id, new AbortController().signal)
  f.failCleanup()
  await assert.rejects(f.services.restart(f.record.id), /Unconfirmed termination/)
  assert.equal((await f.services.record(f.record.id))?.status, 'unknown')
  assert.equal(f.lifetimes.length, 1)
  await assert.rejects(f.services.restart(f.record.id), /termination is unavailable/)
  await assert.rejects(f.services.stop(f.record.id), /Unconfirmed termination/)
  await assert.rejects(lease.close(), /Unconfirmed termination/)
  assert.equal((await f.services.record(f.record.id))?.desired, 'stopped', 'Late failed cleanup cannot resurrect revoked intent')
  await assert.rejects(f.services.close(), /cleanup is unconfirmed/)
  await f.history.close()
})

test('fresh protocol acquisition is serialized with exclusive IO and cannot replace a peer or revoked service', async () => {
  const f = await resident(), original = new AbortController(), first = new AbortController(), peer = new AbortController()
  try {
    const use = await f.services.io(f.record.id, original.signal)
    await assert.rejects(f.services.io(f.record.id, peer.signal, 'fresh'), /already has a consumer/)
    assert.equal(f.lifetimes.length, 1)
    await use.close()
    const acquired = await Promise.allSettled([f.services.io(f.record.id, first.signal, 'fresh'), f.services.io(f.record.id, peer.signal, 'fresh')])
    assert.equal(acquired.filter(item => item.status === 'fulfilled').length, 1)
    assert.equal(f.lifetimes.length, 2, 'Concurrent acquisition starts one incarnation')
    assert.equal((await f.services.record(f.record.id))!.incarnation, 1)
    await f.services.stop(f.record.id)
    await assert.rejects(f.services.io(f.record.id, new AbortController().signal, 'fresh'), /IO is unavailable/)
    assert.equal(f.lifetimes.length, 2)
  } finally {await f.services.close(); await f.history.close()}
})

test('an ended IO consumer cannot read, acknowledge, write or close a newly admitted consumer', async () => {
  const f = await resident(), first = new AbortController(), next = new AbortController()
  try {
    const old = await f.services.io(f.record.id, first.signal)
    first.abort()
    const current = await f.services.io(f.record.id, next.signal)
    assert.equal(old.signal.aborted, true)
    assert.throws(() => old.io.read(next.signal), /abort/i)
    assert.throws(() => old.io.write('late', false, next.signal), /abort/i)
    assert.throws(() => old.io.acknowledge(1), /abort/i)
    await assert.rejects(old.close(), /ownership changed/)
    assert.equal((await f.services.record(f.record.id))!.status, 'running')
    await current.close()
  } finally {await f.services.close(); await f.history.close()}
})

test('MCP stdio shutdown sends EOF, waits for exit and joins the exact service owner', async () => {
  const events: string[] = [], done = Promise.withResolvers<void>(), ended = new AbortController()
  const services = {io: async () => ({signal: ended.signal, incarnation: 0, recovered: false, done: done.promise,
    close: async () => {events.push('join'); ended.abort()}, io: {bytes: 1024, acknowledge() {},
      read: (signal: AbortSignal) => new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true})),
      write: async (chars: string, end: boolean) => {assert.equal(chars, ''); assert.equal(end, true); events.push('eof'); done.resolve()}}})}
  const transport = new ProcessTransport(services.io)
  await transport.start(); await transport.close(); await transport.close()
  assert.deepEqual(events, ['eof', 'join'])
})
