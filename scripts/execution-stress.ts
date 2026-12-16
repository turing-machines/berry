import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {setImmediate as nextTurn, setTimeout as delay} from 'node:timers/promises'
import {parseArgs} from 'node:util'
import {assembleControl} from '../runtime/runtime.ts'
import type {Executor} from '../runtime/control/executor.ts'
import type {Outcome} from '../runtime/control/outcome.ts'
import type {SessionHandle} from '../runtime/control/session/session.ts'
import {guardWorkload} from './workload.ts'

await guardWorkload()
const {values} = parseArgs({options: {
  sessions: {type: 'string', default: '1000'}, calls: {type: 'string', default: '100'},
  window: {type: 'string', default: '16'}, dispatches: {type: 'string', default: '64'},
}})
const sessions = Number(values.sessions), calls = Number(values.calls)
const window = Number(values.window), dispatches = Number(values.dispatches)
if ([sessions, calls, window, dispatches].some(value => !Number.isSafeInteger(value) || value < 1)) throw new Error('Workload dimensions must be positive integers')
const expected = calls * (calls + 1) / 2
if (!Number.isSafeInteger(expected) || !Number.isSafeInteger(sessions * (calls + 1) + 1)) throw new Error('Workload exceeds exact count range')

const identities = new Set<string>(), threads = new Set<string>(), resumed = new Set<string>(), latency: number[] = []
let releases = 0, finished = 0, yields = 0, continuations = 0
const executor: Executor = {
  execute: async ctx => {
    if (ctx.continuation) {
      assert.ok(identities.has(ctx.id), 'Resumption retains the admitted identity')
      if (ctx.body.value === 'increment') {
        assert.equal(resumed.has(ctx.id), false, 'A timer firing cannot dispatch twice')
        resumed.add(ctx.id)
        assert.equal(ctx.continuation.position, 'increment')
        return {status: 'completed', value: (ctx.continuation.state as number) + 1}
      }
    } else {
      assert.equal(identities.has(ctx.id), false, 'No dispatch may repeat an accepted identity')
      identities.add(ctx.id)
      threads.add(ctx.threadId)
    }
    if (ctx.body.value === 'increment') {
      const input = ctx.input as {value: number; queued: number}
      latency.push(performance.now() - input.queued)
      // Controlled external waits exercise overlap without claiming provider
      // latency, CPU preemption or native-resource capacity measurements.
      if (input.value % 17 === 0) return {
        continuation: {position: 'increment', state: input.value}, wait: {operation: 'timer.delay', ms: 1},
      }
      if (input.value % 53 === 0) await ctx.timer.delay(1)
      return {status: 'completed', value: input.value + 1}
    }
    if (ctx.input === 'explicit') {
      if (!ctx.continuation) return {continuation: {position: 'input', state: {offset: 0, sum: 0}}, wait: {operation: 'io.read'}}
      continuations++
      let {offset, sum} = ctx.continuation.state as {offset: number; sum: number}
      if (ctx.resumption?.operation === 'call') {
        assert.equal(ctx.resumption.outcome.status, 'completed')
        sum += ctx.resumption.outcome.value as number
        offset++
      } else {
        assert.equal(ctx.resumption?.operation, 'io.read')
        assert.equal(ctx.continuation.position, 'input')
      }
      if (offset === calls) return {status: 'completed', value: sum}
      return {continuation: {position: 'child', state: {offset, sum}},
        wait: {operation: 'call', binding: 'increment', input: {value: offset, queued: performance.now()}, access: {calls: 1}}}
    }
    let sum = 0
    for (let offset = 0; offset < calls; offset += window) {
      const pending = Array.from({length: Math.min(window, calls - offset)}, async (_, index) => {
        const value = offset + index, input = {value, queued: performance.now()}
        // Mix calls in the current flow with independently scheduled Threads
        // under the same Session budget and weight.
        if (value % 2 === 0) return (await ctx.call('increment', input)).wait()
        const spawned = await (await ctx.call('thread_spawn', {routine: 'increment', input})).wait()
        if (spawned.status !== 'completed') return spawned
        const {thread} = spawned.value as {thread: string}
        const joined = await (await ctx.call('thread_read', {thread, mode: 'wait'})).wait()
        return joined.status === 'completed' ? (joined.value as {outcome: Outcome}).outcome : joined
      })
      for (const outcome of await Promise.all(pending)) {
        assert.equal(outcome.status, 'completed')
        sum += outcome.value as number
      }
    }
    return {status: 'completed', value: sum}
  },
  release: async () => {releases++},
}
const runtime = assembleControl({id: 'stress', identify: randomUUID, clock: {
  now: () => Date.now(), wait: (ms, signal) => {
    if (ms === 0) {yields++; return nextTurn(undefined, {signal})}
    return delay(ms, undefined, {signal})
  },
}, bindings: [{id: 'sum', body: 'sum', imports: {increment: 'increment', 'thread_spawn': 'thread_spawn', 'thread_read': 'thread_read'}, executor}, {id: 'increment', body: 'increment', executor}],
limits: {receipts: Math.max(64, sessions + 1), sessions: sessions + 1, calls: calls + 1 + 2 * Math.floor(calls / 2), dispatches, cleanupMs: 5000, valueBytes: 8192,
  io: {messages: 1, bytes: 1024}}})
const access = {permissions: ['sum', 'increment', 'thread_spawn', 'thread_read'], deadline: Date.now() + 60_000}
const started = performance.now(), cpu = process.cpuUsage()
try {
  const residents: SessionHandle[] = []
  const work = Promise.allSettled(Array.from({length: sessions}, async (_, index) => {
    const session = (await runtime.start('sum', index % 2 === 0 ? 'explicit' : null, {...access, weight: 1 << (index % 3)})).attachment!
    if (index % 2 === 0) residents.push(session)
    return session.done.then(report => {
      assert.deepEqual(report.thread.call.outcome, {status: 'completed', value: expected})
      assert.equal(report.callBudget.used, calls + 1 + (index % 2) * 2 * Math.floor(calls / 2))
      assert.equal(report.thread.call.release, 'released')
      finished++
    })
  }))
  // Admission after the first host yield tests a new arrival behind ready bulk
  // work. Its latency is reported, not compared with an invented hardware SLO.
  await nextTurn()
  for (const resident of residents) {await resident.send(null, 'input-1'); await resident.endInput()}
  const interactiveAt = performance.now()
  const interactive = (await runtime.start('increment', {value: 41, queued: interactiveAt}, access)).attachment!
  assert.equal((await interactive.done).thread.call.outcome?.value, 42)
  const interactiveMs = performance.now() - interactiveAt, finishedAtInteractive = finished
  for (const result of await work) if (result.status === 'rejected') throw result.reason
  assert.equal(runtime.active, 0)
  assert.equal(identities.size, sessions * (calls + 1) + 1)
  assert.equal(threads.size, sessions + Math.floor(sessions / 2) * Math.floor(calls / 2) + 1)
  assert.equal(releases, identities.size)
  assert.equal(resumed.size, sessions * Math.ceil(calls / 17))
  assert.equal(continuations, Math.ceil(sessions / 2) * (calls + 1))
  latency.sort((left, right) => left - right)
  const elapsedMs = performance.now() - started, used = process.cpuUsage(cpu)
  console.log(JSON.stringify({sessions, calls, window, dispatches, executed: identities.size, threads: threads.size, resumed: resumed.size, continuations, releases,
    elapsedMs, cpuMs: (used.user + used.system) / 1000, callsPerSecond: identities.size / (elapsedMs / 1000),
    peakRssKiB: process.resourceUsage().maxRSS, yields, interactiveMs, finishedAtInteractive,
    queueP99Ms: latency[Math.floor(latency.length * .99)]}))
} finally {
  await runtime.close()
}
