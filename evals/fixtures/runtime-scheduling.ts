import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {setImmediate as nextTurn, setTimeout as delay} from 'node:timers/promises'
import {guardWorkload} from '../../scripts/workload.ts'
import {Scheduler} from '../../runtime/scheduler/scheduler.ts'
import {RunQueue} from '../../runtime/scheduler/run-queue.ts'
import {assembleControl} from '../../runtime/runtime.ts'

await guardWorkload()
const counts = process.argv.slice(2).map(Number)
if (!counts.length || counts.some(count => !Number.isSafeInteger(count) || count < 1 || count > 1_000_000)) {
  throw new Error('Usage: node evals/fixtures/runtime-scheduling.ts <count up to 1000000> [...]')
}

// Measure the actual queue implementation with the same finite dispatch unit
// as Control. These results say nothing about CPU or provider resource fairness.
for (const count of counts) for (const shape of ['calls', 'threads', 'sessions'] as const) {
  const stop = new AbortController()
  const timeout = setTimeout(() => stop.abort(new Error('Scheduling workload expired')), 60_000)
  try {
    const batch = 64
    let turns = 0, completed = 0, previous = 0, maxBatchMs = 0, interactiveAt = 0
    const clock = {now: Date.now, wait: async (_: number, signal: AbortSignal) => {
      const time = performance.now()
      if (previous) maxBatchMs = Math.max(maxBatchMs, time - previous)
      turns++
      await nextTurn(undefined, {signal})
      previous = performance.now()
    }}
    const scheduler = new Scheduler(batch, clock)
    const queue = new RunQueue(1)
    const pending: Promise<void>[] = []
    const cpu = process.cpuUsage(), start = performance.now()
    const latencies: number[] = []
    for (let index = 0; index < count; index++) {
      const selected = shape === 'sessions' ? new RunQueue(1) : queue
      const thread = shape === 'threads' ? String(index) : 'thread'
      // Calls own individual cancellation signals in the runtime. Sharing one
      // EventTarget would benchmark listener registration instead of scheduling.
      pending.push(scheduler.wait(selected, thread, AbortSignal.any([stop.signal])).then(() => {
        completed++
        latencies.push(performance.now() - start)
      }))
    }
    const queued = performance.now()
    previous = queued
    // New interactive work must progress while a previously queued backlog
    // drains. Its position also exposes accidental FIFO across session shares.
    pending.push(scheduler.wait(new RunQueue(1), 'interactive', stop.signal).then(() => {interactiveAt = completed}))
    await Promise.all(pending)
    assert.equal(completed, count)
    assert.ok(queue.empty)
    assert.equal(turns, Math.floor(count / batch))
    if (shape !== 'sessions') assert.equal(interactiveAt, 1)
    const elapsed = performance.now() - start, used = process.cpuUsage(cpu)
    latencies.sort((a, b) => a - b)
    console.log(JSON.stringify({shape, count, completed, turns, interactiveAt,
      enqueueMs: queued - start, dispatchMs: elapsed - (queued - start),
      elapsedMs: elapsed, cpuMs: (used.user + used.system) / 1000,
      p99Ms: latencies[Math.ceil(count * 0.99) - 1], maxBatchMs,
      rssBytes: process.memoryUsage().rss}))
  } finally {
    clearTimeout(timeout)
    stop.abort()
  }
}

// Cross the embedding boundary as well: admission, dispatch, returned value,
// native release and session completion, with a bounded number of live sessions.
for (const count of counts) {
  const concurrency = Math.min(count, 128), deadline = Date.now() + 60_000
  let issued = 0, completed = 0, released = 0
  const runtime = assembleControl({id: 'load', identify: randomUUID, clock: {now: Date.now,
    wait: (ms, signal) => ms === 0 ? nextTurn(undefined, {signal}) : delay(ms, undefined, {signal})},
  bindings: [{id: 'increment', body: null, executor: {
    execute: async ctx => ({status: 'completed', value: Number(ctx.input) + 1}),
    release: async () => {released++},
  }}], limits: {sessions: concurrency, calls: 1, receipts: count, dispatches: 64,
    cleanupMs: 1000, valueBytes: 1024, io: {messages: 1, bytes: 1024}}})
  const latencies: number[] = [], cpu = process.cpuUsage(), start = performance.now()
  try {
    await Promise.all(Array.from({length: concurrency}, async () => {
      for (;;) {
        const input = issued++
        if (input >= count) return
        const began = performance.now()
        const accepted = await runtime.start('increment', input, {permissions: ['increment'], deadline})
        const result = await accepted.attachment!.done
        assert.deepEqual(result.thread.call.outcome, {status: 'completed', value: input + 1})
        assert.equal(result.thread.call.release, 'released')
        completed++
        latencies.push(performance.now() - began)
      }
    }))
    assert.equal(completed, count)
    assert.equal(released, count)
    assert.equal(runtime.active, 0)
    const elapsed = performance.now() - start, used = process.cpuUsage(cpu)
    latencies.sort((a, b) => a - b)
    console.log(JSON.stringify({shape: 'runtime', count, concurrency, completed, released,
      elapsedMs: elapsed, cpuMs: (used.user + used.system) / 1000,
      p99Ms: latencies[Math.ceil(count * 0.99) - 1], rssBytes: process.memoryUsage().rss}))
  } finally {await runtime.close()}
}
