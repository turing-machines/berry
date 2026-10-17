import {readOutcome} from '../machine/control/call.ts'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir, release, arch } from 'node:os'
import { join } from 'node:path'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { FileStore } from '../adapters/stores/file.ts'
import { SqliteStore } from '../adapters/stores/sqlite.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { History } from '../machine/history/history.ts'
import type { Store } from '../machine/history/store.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import type { Binding } from '../machine/control/step.ts'
import { Machine } from '../machine/machine.ts'
import { Host } from '../composition/host.ts'

// A bounded storage/control benchmark, with identical SQLite settings in both
// placements. The reference adapter is confined to this benchmark.
const mainThread = process.argv.includes('--main-thread')
if (process.argv.slice(2).some(arg => arg !== '--main-thread')) throw new Error('Expected only --main-thread or no arguments')
const sessions = 50, calls = 40, concurrency = 16, timeout = 60_000
const directory = await mkdtemp(join(tmpdir(), 'berry-storage-stress-'))
const path = join(directory, 'history.sqlite')
const elapsed = monitorEventLoopDelay({ resolution: 5 })
const token = 'storage-stress-disposable-local-token'
let server: Host | undefined, history: History | undefined, probe: Promise<void> | undefined
let probing = true, active = 0, peak = 0, queued = 0
const effects = new Set<string>(), writes: number[] = [], http: number[] = []

function reference(): Store {
  const sqlite = new SqliteStore(path)
  return {
    async get(locations) { return sqlite.get(locations) },
    async *read() {
      let after = -1
      for (;;) {
        const records = sqlite.page(after)
        if (!records.length) return
        for (const item of records) yield item.record
        after = records.at(-1)!.sequence
      }
    },
    async *entries(after = -1, limit = Infinity) {
      for (;;) {
        const records = sqlite.entries(after)
        if (!records.length) return
        for (const item of records) {if (limit-- <= 0) return; yield item.record}
        after = records.at(-1)!.sequence
      }
    },
    async loadSnapshot() { return sqlite.loadSnapshot() },
    async saveSnapshot(snapshot) { sqlite.saveSnapshot(snapshot.revision, snapshot.head, snapshot.bytes) },
    async initialize(records) { sqlite.initialize(records) },
    async append(sequence, record) { sqlite.append(sequence, record) },
    async reset(sequence, record) { sqlite.reset(sequence, record) },
    async close() { sqlite.close() },
  }
}

function distribution(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (percent: number) => Number((sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * percent) - 1)] ?? 0).toFixed(2))
  return { samples: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) }
}

const bindings: readonly Binding[] = [{
  id: 'stress', version: '1',
  definition: { name: 'stress', description: 'Bounded concurrent storage witness', output: { type: 'array', items: { type: 'number' } } },
  port: { input: false, output: true, limits: { messages: calls, bytes: 131_072, pending: 1 } },
  step: async ({ state, results, calls: issued, memory }) => {
    if (state === null) return { state: 0, consume: [], calls: Array.from({ length: calls }, (_, index) => ({ target: 'work', args: index, output: true })) }
    const completed = Number(state) + results.length
    return { state: completed, consume: results.map(result => result.id), calls: [],
      ...(completed === calls ? { result: { status: 'completed' as const, content: await Promise.all(issued.map(async call => (await readOutcome(call.outcome!, ref => memory!.get(ref))).content)) } } : {}) }
  },
}, {
  id: 'work', version: '1',
  port: { input: false, output: true, limits: { messages: 1, bytes: 4096, pending: 1 } },
  tool: {
    definition: { name: 'work', description: 'Measured asynchronous work', input: { type: 'number' }, output: { type: 'number' } },
    async execute(args, call) {
      assert.equal(effects.has(call.id), false, 'An effect was repeated')
      effects.add(call.id)
      peak = Math.max(peak, ++active)
      try {
        await delay(2, undefined, { signal: call.signal })
        await call.port!.emit({ id: 'progress', kind: 'progress', content: { index: Number(args), payload: 'x'.repeat(512) } })
        return { isError: false, content: Number(args) }
      } finally { active-- }
    },
  },
}]

try {
  const inner = mainThread ? reference() : new FileStore(path)
  const store: Store = {
    get: locations => inner.get(locations),
    read: () => inner.read(), entries: (after, limit) => inner.entries(after, limit), initialize: records => inner.initialize(records),
    loadSnapshot: () => inner.loadSnapshot(), saveSnapshot: snapshot => inner.saveSnapshot(snapshot),
    reset: (sequence, record) => inner.reset(sequence, record), close: () => inner.close(),
    async append(sequence, record) {
      const started = performance.now()
      await inner.append(sequence, record)
      writes.push(performance.now() - started)
    },
  }
  history = await History.open(store, () => 'storage-stress')
  const clock = new SystemClock(), control = (await Control.open(history, new Bindings(bindings), clock, concurrency))
  const machine = new Machine(control)
  server = new Host(machine, { entry: { target: 'stress', permissions: ['work'] }, token,
    limits: { calls, steps: calls + 2, concurrency: 4, timeout } }, clock)
  const url = await server.listen()
  const request = async (resource: string, body?: object) => {
    const response = await fetch(url + resource, { method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(timeout),
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) })
    const result = await response.json() as { executionId?: string }
    assert.equal(response.ok, true, JSON.stringify(result))
    return result
  }
  writes.length = 0
  elapsed.enable()
  const started = performance.now()
  probe = (async () => {
    while (probing) {
      const before = performance.now()
      await request('/machine')
      http.push(performance.now() - before)
      queued = Math.max(queued, history!.pending)
      await delay(10)
    }
  })()
  void probe.catch(() => {})
  const receipts: { executionId?: string }[] = []
  let next = 0
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < sessions) {
      const index = next++
      receipts[index] = await request('/sessions', { requestId: `stress-${index}` })
    }
  }))
  const ids = receipts.map(receipt => receipt.executionId!)
  assert.equal(new Set(ids).size, sessions)
  while (ids.some(id => machine.inspect(id).outcome === null)) {
    assert.ok(performance.now() - started < timeout, 'Stress deadline exceeded')
    await delay(10)
  }
  const duration = performance.now() - started
  probing = false
  await probe
  elapsed.disable()
  const expected = Array.from({ length: calls }, (_, index) => index)
  for (const id of ids) {
    const execution = await machine.details(id)
    assert.deepEqual(execution.outcome, { status: 'completed', content: expected })
    assert.equal(execution.calls.length, calls)
    assert.equal(execution.inbox.length, 0)
    const records = (await machine.read(id, 0, 128)).records
    assert.equal(records.length, calls)
    assert.deepEqual(records.map(record => record.sequence), expected.map(index => index + 1))
  }
  assert.equal(effects.size, sessions * calls)
  assert.ok(peak > 1 && peak <= concurrency, 'Fan-out must run concurrently within the machine limit')
  assert.ok(queued <= 256)
  const revision = history.revision, hashes = (await machine.export())
  const memory = process.memoryUsage()
  await server.close()
  history = undefined
  const opening = performance.now()
  history = await History.open(new FileStore(path), () => 'must-not-change')
  const recovered = (await Control.open(history, new Bindings(bindings), clock, concurrency))
  const reopenMs = performance.now() - opening
  assert.equal(recovered.machineId, 'storage-stress')
  assert.equal(recovered.revision, revision)
  assert.deepEqual((await recovered.export()), hashes)
  for (const id of ids) assert.deepEqual((await recovered.details(id)).outcome, { status: 'completed', content: expected })
  await recovered.pump()
  assert.equal(effects.size, sessions * calls, 'Reopening must not repeat effects')
  await recovered.close()
  history = undefined
  console.log(JSON.stringify({ mode: mainThread ? 'main-thread-reference' : 'storage-worker',
    runtime: process.version, platform: `${process.platform} ${release()} ${arch()}`,
    sessions, callsPerSession: calls, effects: effects.size, concurrency, peakActive: peak, peakAdmission: queued,
    durationMs: Math.round(duration), commits: writes.length, commitsPerSecond: Math.round(writes.length * 1000 / duration),
    appendMs: distribution(writes), httpMs: distribution(http),
    eventLoopMs: { p95: Number((elapsed.percentile(95) / 1e6).toFixed(2)), p99: Number((elapsed.percentile(99) / 1e6).toFixed(2)), max: Number((elapsed.max / 1e6).toFixed(2)) },
    heapMiB: Math.round(memory.heapUsed / 1_048_576), rssMiB: Math.round(memory.rss / 1_048_576),
    databaseBytes: (await stat(path)).size, reopenMs: Math.round(reopenMs), recovery: 'identical bundle; no repeated effects' }, null, 2))
} finally {
  probing = false
  await probe?.catch(() => {})
  elapsed.disable()
  await server?.close()
  await history?.close()
  await rm(directory, { recursive: true, force: true })
}
