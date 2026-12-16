import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {Scheduler} from './scheduler.ts'
import {RunQueue} from './run-queue.ts'

test('weighted queues share dispatches, preserve FIFO and yield after a bounded batch', {timeout: 5000}, async () => {
  const gate = Promise.withResolvers<void>(), batch = Promise.withResolvers<void>()
  let waits = 0
  const scheduler = new Scheduler(4, {now: () => 0, wait: async (_, signal) => {
    waits++
    if (waits === 1) await gate.promise
    await nextTurn(undefined, {signal})
  }})
  const light = new RunQueue(1), heavy = new RunQueue(3)
  const order: string[] = []
  const pending: Promise<void>[] = []
  const signal = new AbortController().signal
  for (const [name, queue, count] of [['light', light, 3], ['heavy', heavy, 9]] as const) {
    for (let i = 0; i < count; i++) pending.push(scheduler.wait(queue, name, signal).then(() => {
      order.push(`${name}/${i}`)
      if (order.length === 4) batch.resolve()
    }))
  }
  await batch.promise
  assert.deepEqual(order, ['light/0', 'heavy/0', 'heavy/1', 'heavy/2'])
  gate.resolve()
  await Promise.all(pending)
  assert.equal(waits, 2)
  assert.deepEqual(order.slice(4, 8), ['light/1', 'heavy/3', 'heavy/4', 'heavy/5'])
  assert.deepEqual(order.slice(8), ['light/2', 'heavy/6', 'heavy/7', 'heavy/8'])
  assert.equal(light.credit, 0)
  assert.equal(heavy.credit, 0, 'An idle queue cannot bank credit')
})

test('queued cancellation releases the host wait; a clock failure refuses pending dispatch', {timeout: 5000}, async () => {
  const waiting = Promise.withResolvers<void>(), released = Promise.withResolvers<void>()
  const scheduler = new Scheduler(1, {now: () => 0, wait: (_, signal) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => {released.resolve(); reject(signal.reason)}, {once: true})
    waiting.resolve()
  })})
  const queue = new RunQueue(1)
  await scheduler.wait(queue, 'thread', new AbortController().signal)
  const stop = new AbortController()
  const rejected = assert.rejects(scheduler.wait(queue, 'thread', stop.signal), /Stop/)
  await waiting.promise
  stop.abort(new Error('Stop'))
  await Promise.all([rejected, released.promise])
  assert.ok(queue.empty)

  const failing = new Scheduler(1, {now: () => 0, wait: async () => {throw new Error('Clock failed')}})
  await failing.wait(queue, 'thread', new AbortController().signal)
  await assert.rejects(failing.wait(queue, 'thread', new AbortController().signal), /Clock failed/)
  await assert.rejects(failing.wait(queue, 'thread', new AbortController().signal), /Clock failed/)
  assert.ok(queue.empty)
})

test('threads alternate within one session share without adding shares against a peer', async () => {
  const scheduler = new Scheduler(20, {now: () => 0, wait: (_, signal) => nextTurn(undefined, {signal})})
  const session = new RunQueue(1), peer = new RunQueue(1)
  const order: string[] = []
  const signal = new AbortController().signal
  const pending: Promise<void>[] = []
  // Enqueue one entire backlog first: FIFO across all calls would starve the
  // second thread; one outer queue per thread would inflate the Session share.
  for (const [queue, thread, count] of [[session, 'one', 3], [session, 'two', 3], [peer, 'peer', 6]] as const) {
    for (let index = 0; index < count; index++) pending.push(scheduler.wait(queue, thread, signal).then(() => {order.push(thread)}))
  }
  await Promise.all(pending)
  assert.deepEqual(order, ['one', 'peer', 'two', 'peer', 'one', 'peer', 'two', 'peer', 'one', 'peer', 'two', 'peer'])
  assert.ok(session.empty)
  assert.ok(peer.empty)
})

test('cancellation and new arrivals preserve progress across active and refilled queues', {timeout: 5000}, async () => {
  const yielded = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  let turns = 0
  const scheduler = new Scheduler(2, {now: () => 0, wait: async (_, signal) => {
    if (++turns === 1) {yielded.resolve(); await resume.promise}
    await nextTurn(undefined, {signal})
  }})
  const session = new RunQueue(1), peer = new RunQueue(1), newcomer = new RunQueue(1)
  const removed = new AbortController(), live = new AbortController()
  const order: string[] = [], pending: Promise<unknown>[] = []
  const enqueue = (queue: RunQueue, thread: string, label: string, signal = live.signal) => {
    const wait = scheduler.wait(queue, thread, signal).then(() => {order.push(label)})
    pending.push(signal === removed.signal ? assert.rejects(wait, /Withdrawn/) : wait)
  }
  enqueue(session, 'one', 'one/1')
  enqueue(session, 'one', 'one/2', removed.signal)
  enqueue(session, 'one', 'one/3')
  enqueue(session, 'two', 'two', removed.signal)
  enqueue(peer, 'peer', 'peer/1')
  enqueue(peer, 'peer', 'peer/2', removed.signal)
  enqueue(peer, 'peer', 'peer/3')
  try {
    await yielded.promise
    assert.deepEqual(order, ['one/1', 'peer/1'])
    // Remove the next item and a whole thread after their queues have already
    // made progress, then append work while the scheduler is yielding.
    removed.abort(new Error('Withdrawn'))
    enqueue(session, 'one', 'one/4')
    enqueue(session, 'three', 'three')
    enqueue(newcomer, 'new', 'new')
    resume.resolve()
    await Promise.all(pending)
    assert.deepEqual(order, ['one/1', 'peer/1', 'one/3', 'peer/3', 'new', 'three', 'one/4'])
    assert.ok([session, peer, newcomer].every(queue => queue.empty && queue.credit === 0))
    pending.length = 0
    enqueue(session, 'one', 'refilled')
    enqueue(peer, 'peer', 'refilled peer')
    await Promise.all(pending)
    assert.deepEqual(order.slice(-2), ['refilled', 'refilled peer'])
  } finally {
    resume.resolve()
    removed.abort(new Error('Withdrawn'))
    live.abort()
  }
})
