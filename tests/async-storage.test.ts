import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { FileStore } from '../adapters/stores/file.ts'
import { History } from '../machine/history/history.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { address } from '../machine/memory/value.ts'
import { batch, limits, program, tool, TestClock } from './helpers.ts'

class PausedStore extends MemoryStore {
  #gate: { entered: () => void; resume: Promise<void>; sequence?: number } | undefined
  pause(sequence?: number) {
    const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
    this.#gate = { entered: entered.resolve, resume: resume.promise, ...(sequence === undefined ? {} : { sequence }) }
    return { entered: entered.promise, resume: resume.resolve }
  }
  override async append(sequence: number, record: string): Promise<void> {
    const gate = this.#gate
    if (gate && (gate.sequence === undefined || gate.sequence === sequence)) {
      this.#gate = undefined
      gate.entered()
      await gate.resume
    }
    await super.append(sequence, record)
  }
}

test('file restoration owns the submitted records before waiting for its worker', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-restore-admission-'))
  const source = new MemoryStore(), history = await History.open(source, () => 'restore-admission')
  await history.commit(1, [{type: 'original'}])
  const records = []
  for await (const record of source.read()) records.push({sequence: records.length, record})
  const expected = records.map(({record}) => record)
  const path = join(directory, 'history.sqlite'), store = new FileStore(path)
  t.after(async () => {await store.close(); await history.close(); await rm(directory, {recursive: true, force: true})})
  const restoring = store.initialize(records)
  records[0]!.record = records[0]!.record.replace('restore-admission', 'replacement')
  records.pop()
  await restoring
  assert.deepEqual(await Array.fromAsync(store.read()), expected)
  await store.close()
  const reopened = await History.open(new FileStore(path), () => {throw new Error('Original identity must survive')})
  try {assert.deepEqual(reopened.commits[1]!.events, [{type: 'original'}])}
  finally {await reopened.close()}
})

test('delayed storage keeps accepted reads and the event loop available; concurrent starts publish in order', { timeout: 5000 }, async t => {
  const store = new PausedStore(), history = await History.open(store, () => 'async-start')
  const control = (await Control.open(history, new Bindings([program(batch)]), new TestClock(), 4))
  const gate = store.pause()
  t.after(() => { gate.resume(); return control.close() })
  const first = control.start('main', 'first', [], limits)
  await gate.entered
  const second = control.start('main', 'second', [], limits)
  assert.equal(history.revision, 1)
  assert.equal(control.executions.length, 0)
  await assert.rejects(async () => (await history.value(address('first'))), /Unknown/)
  let ticks = 0
  const timer = setInterval(() => ticks++, 1)
  try { await delay(20); assert.ok(ticks > 0) } finally { clearInterval(timer) }
  gate.resume()
  assert.deepEqual(await Promise.all([first, second]), ['async-start/execution/1', 'async-start/execution/2'])
  assert.deepEqual(await Promise.all(control.executions.map(value => control.value(value.input!))), ['first', 'second'])
  assert.equal(history.pending, 0)
})

test('cancellation queued during persistence prevents later dispatch without publishing an unacknowledged intent', { timeout: 5000 }, async t => {
  const store = new PausedStore(), history = await History.open(store, () => 'async-cancel')
  let effects = 0
  const control = (await Control.open(history, new Bindings([program(batch), tool(async () => {
    effects++
    return { isError: false, content: 'effect' }
  })]), new TestClock(), 4))
  const id = await control.start('main', undefined, ['echo'], limits)
  const gate = store.pause()
  t.after(() => { gate.resume(); return control.close() })
  const pumping = control.pump()
  await gate.entered
  const cancelled = control.cancel(id)
  assert.equal(control.view(id).calls.length, 0)
  assert.equal(effects, 0)
  gate.resume()
  await Promise.all([pumping, cancelled])
  assert.equal(effects, 0)
  assert.equal(control.view(id).outcome?.status, 'cancelled')
})

test('bounded admission snapshots input, rejects overload, and remains usable after a stale proposal', { timeout: 5000 }, async t => {
  const store = new PausedStore(), history = await History.open(store, () => 'bounded-history', { capacity: 2 })
  const gate = store.pause()
  t.after(() => { gate.resume(); return history.close() })
  const events = [{ type: 'original' }]
  const first = history.commit(1, events)
  events[0]!.type = 'mutated'
  await gate.entered
  const stale = assert.rejects(history.commit(1, [{ type: 'stale' }]), /Stale/)
  await assert.rejects(history.commit(1, [{ type: 'overload' }]), /capacity/)
  assert.equal(history.pending, 2)
  gate.resume()
  await first
  await stale
  assert.deepEqual(history.commits[1]!.events, [{ type: 'original' }])
  assert.equal(history.available, true)
  assert.equal(history.pending, 0)
  await history.commit(2, [{ type: 'next' }])
})

test('closing joins accepted persistence and prevents a Tool from starting after shutdown', { timeout: 5000 }, async t => {
  const store = new PausedStore(), history = await History.open(store, () => 'closing')
  let effects = 0
  const control = (await Control.open(history, new Bindings([program(batch), tool(async () => {
    effects++
    return { isError: false, content: 'effect' }
  })]), new TestClock(), 1))
  await control.start('main', undefined, ['echo'], limits)
  const gate = store.pause(history.revision + 1)
  t.after(() => { gate.resume(); return control.close() })
  const pumping = control.pump()
  const stopped = assert.rejects(pumping, /closed|unavailable/)
  await gate.entered
  const closing = control.close()
  assert.equal(control.close(), closing)
  let settled = false
  void closing.then(() => { settled = true })
  await delay(10)
  assert.equal(settled, false)
  gate.resume()
  await closing
  await stopped
  assert.equal(effects, 0)
})

test('reentrant Tool cancellation joins the original close and preserves its finalizer', async t => {
  const history = await History.open(new MemoryStore(), () => 'close-owner')
  const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<{isError: boolean; content: string}>()
  let nested: Promise<void> | undefined, finalized = 0
  const control = await Control.open(history, new Bindings([program(batch), tool(async (_, call) => {
    call.signal.addEventListener('abort', () => {nested = control.close(); released.resolve({isError: false, content: 'released'})}, {once: true})
    entered.resolve()
    return released.promise
  })]), new TestClock(), 1)
  t.after(async () => {released.resolve({isError: false, content: 'cleanup'}); await control.close()})
  await control.start('main', undefined, ['echo'], limits)
  await control.pump()
  await entered.promise
  const closing = control.close(async () => {finalized++})
  await closing
  assert.equal(finalized, 1)
  assert.equal(nested, closing)
})

test('a transaction cannot release its admission slot while an unjoined write remains pending', { timeout: 5000 }, async t => {
  const store = new PausedStore(), history = await History.open(store, () => 'joined')
  const gate = store.pause()
  t.after(() => { gate.resume(); return history.close() })
  const first = history.transaction(async transaction => { void transaction.commit(1, [{ type: 'first' }]) })
  await gate.entered
  const second = history.commit(2, [{ type: 'second' }])
  await delay(10)
  assert.equal(history.revision, 1)
  gate.resume()
  await Promise.all([first, second])
  assert.equal(history.revision, 3)
})

test('a storage worker lost before dispatch or after commit never publishes an uncertain acknowledgement', { timeout: 10000 }, async t => {
  for (const after of [false, true]) await t.test(after ? 'after commit' : 'before dispatch', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'berry-worker-loss-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const path = join(directory, 'history.sqlite')
    const history = await History.open(new FileStore(path), () => 'worker-loss')
    const post = Worker.prototype.postMessage
    let armed = true
    Worker.prototype.postMessage = function(...args: Parameters<Worker['postMessage']>): void {
      const request = args[0] as { operation?: string }
      if (armed && request.operation === 'append') {
        armed = false
        if (!after) { void this.terminate(); return }
        // Receipt proves SQLite completed the transaction, but the adapter must
        // not receive that receipt. Reopening is the only source of resolution.
        this.removeAllListeners('message')
        this.once('message', () => { void this.terminate() })
      }
      post.apply(this, args)
    }
    try {
      await assert.rejects(history.commit(1, [{ type: 'accepted-on-disk' }], ['payload']), /worker exited/i)
      assert.equal(history.revision, 1)
      assert.equal(history.available, false)
      await assert.rejects(async () => (await history.value(address('payload'))), /Unknown/)
    } finally {
      Worker.prototype.postMessage = post
      await history.close()
    }
    const restored = await History.open(new FileStore(path), () => { throw new Error('Identity must survive') })
    try {
      assert.equal(restored.revision, after ? 2 : 1)
      if (after) assert.equal((await restored.value(address('payload'))), 'payload')
      await restored.commit(restored.revision, [{ type: 'continued' }])
    } finally { await restored.close() }
  })
})
