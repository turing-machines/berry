import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compose } from '../composition/compose.ts'
import { Schedules, type ScheduleConfiguration } from '../machine/schedules.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'
import { buildComposition } from '../native/build.ts'
import { compositionLoader } from '../composition/native.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { FaultStore, TestClock, flush } from './helpers.ts'
import { address } from '../machine/memory/value.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import {Memory} from '../machine/memory/memory.ts'
import type {Binding} from '../machine/control/step.ts'
import type {TestContext} from 'node:test'

test('schedules skip overlap, bound catch-up, pause independently and recover accepted occurrences exactly once', async t => {
  const clock = new TestClock(), code = new JavaScript(), store = new MemoryStore()
  const options = {clock, load: compositionLoader(new ModelCatalog([]), [], code)}
  const machine = await compose(store, [], 2, options)
  const root = await machine.prepare(buildComposition([{path: 'main.md', content: `---
name: monitor
description: Deterministic monitor
language: javascript
---
export default function(input) { return 'READY' }
`}], 'monitor'), [])
  const schedules = new Schedules(machine, clock)
  t.after(async () => {await schedules.close(); await machine.close(); await code.close()})
  const config: ScheduleConfiguration = {name: 'Monitor', root, entry: 'monitor', start: 1000, interval: 1000, until: 100000, maxRuns: 3, missed: 'latest',
    limits: {calls: 0, steps: 2, concurrency: 1, timeout: 10000}}
  const first = await schedules.create(config, 'one', {kind: 'host', permissions: []}) as any
  const declaration = await machine.state!.get('machine.schedules', 'entries')
  assert.ok(importBundle(await machine.export(address(declaration.value))).memory.has(root))
  await schedules.tick()
  assert.equal(machine.executions.length, 1)
  clock.time = 2000; await schedules.tick()
  assert.equal(machine.executions.length, 1, 'An unfinished occurrence prevents overlap')
  await machine.run(machine.executions[0]!.id)
  clock.time = 25000; await schedules.tick()
  assert.equal(machine.executions.length, 2, 'Catch-up admits only the most recent occurrence')
  assert.equal((await schedules.read() as any).items[0].skipped, 23)
  await machine.run(machine.executions[1]!.id)
  clock.time = 26000; await schedules.tick()
  await schedules.pause(first.id)
  assert.equal(machine.executions[2]!.outcome, null, 'Pausing does not cancel accepted work')
  clock.time = 27000; await schedules.tick(); assert.equal(machine.executions.length, 3)
  const again = await schedules.create(config, 'one', {kind: 'host', permissions: []}) as any
  assert.equal(again.id, first.id)
  // Roll only the schedule projection back to the pending claim. The Control
  // receipt is retained, modelling failure between start and schedule settle.
  const saved = await machine.state!.get('machine.schedules', 'entries'), item = (saved.value as any[])[0]
  await machine.state!.set('machine.schedules', 'entries', saved.version, [{...item, status: 'active', runs: 2, pending: 26000}])
  const records = await Array.fromAsync(store.read())
  await schedules.close(); await machine.close()
  const restored = await compose(new MemoryStore(records), [], 2, options), recovered = new Schedules(restored, clock)
  try {
    await recovered.tick()
    assert.equal(restored.executions.length, 3)
    assert.equal((await recovered.read() as any).items[0].runs, 3)
    await recovered.tick()
    assert.equal((await recovered.read() as any).items[0].status, 'completed')
  } finally {await recovered.close(); await restored.close()}
})

test('skip missed intervals and expiry admit no work, including pending claims without a receipt', async t => {
  const clock = new TestClock(), code = new JavaScript(), machine = await compose(new MemoryStore(), [], 1,
    {clock, load: compositionLoader(new ModelCatalog([]), [], code)})
  const root = await machine.prepare(buildComposition([{path: 'main.md', content: '---\nname: main\ndescription: Monitor\nlanguage: javascript\n---\nexport default function(input) { return "READY" }'}], 'main'), [])
  const schedules = new Schedules(machine, clock)
  t.after(async () => {await schedules.close(); await machine.close(); await code.close()})
  await schedules.create({name: 'Monitor', root, entry: 'main', start: 1000, interval: 1000, until: 10000, maxRuns: 2, missed: 'skip',
    limits: {calls: 0, steps: 2, concurrency: 1, timeout: 1000}}, 'one', {kind: 'host', permissions: []})
  clock.time = 5000; await schedules.tick(); assert.equal(machine.executions.length, 0)
  clock.time = 10000; await schedules.tick()
  assert.equal((await schedules.read() as any).items[0].status, 'completed')
  assert.equal(machine.executions.length, 0)
})

test('lost acknowledgements on occurrence start or settlement recover one receipt without extending its deadline', async () => {
  const code = new JavaScript()
  try {
    for (const boundary of [1, 2]) for (const after of [false, true]) {
      const clock = new TestClock(), store = new FaultStore()
      const options = {clock, load: compositionLoader(new ModelCatalog([]), [], code)}
      const machine = await compose(store, [], 1, options)
      const root = await machine.prepare(buildComposition([{path: 'main.md', content: '---\nname: main\ndescription: Monitor\nlanguage: javascript\n---\nexport default function(input) { return "READY" }'}], 'main'), [])
      const schedules = new Schedules(machine, clock)
      await schedules.create({name: 'Monitor', root, entry: 'main', start: 1000, interval: 10000, until: 100000, maxRuns: 1, missed: 'latest',
        limits: {calls: 0, steps: 2, concurrency: 1, timeout: 5000}}, 'one', {kind: 'host', permissions: []})
      store.failAt = machine.revision + boundary; store.after = after
      await assert.rejects(schedules.tick(), /Injected|unavailable/)
      const records = await Array.fromAsync(store.read())
      await schedules.close(); await machine.close()
      clock.time = 2000
      const restored = await compose(new MemoryStore(records), [], 1, options), recovered = new Schedules(restored, clock)
      try {
        await recovered.tick()
        assert.equal(restored.executions.length, 1)
        assert.equal(restored.executions[0]!.limits.deadline, 6000)
        assert.equal((await recovered.read() as any).items[0].runs, 1)
        await recovered.tick(); assert.equal(restored.executions.length, 1)
      } finally {await recovered.close(); await restored.close()}
    }
  } finally {await code.close()}
})

test('pause after a crash settles an accepted occurrence but never starts a pending claim', async t => {
  const code = new JavaScript()
  t.after(() => code.close())
  for (const accepted of [false, true]) await t.test(accepted ? 'accepted start' : 'unstarted claim', async () => {
    const clock = new TestClock(), store = new FaultStore()
    const options = {clock, load: compositionLoader(new ModelCatalog([]), [], code)}
    const machine = await compose(store, [], 1, options)
    const root = await machine.prepare(buildComposition([{path: 'main.md', content: '---\nname: main\ndescription: Monitor\nlanguage: javascript\n---\nexport default function(input) { return "READY" }'}], 'main'), [])
    const schedules = new Schedules(machine, clock)
    const created = await schedules.create({name: 'Monitor', root, entry: 'main', start: 1000, interval: 1000, until: 100000, maxRuns: 10, missed: 'latest',
      limits: {calls: 0, steps: 2, concurrency: 1, timeout: 5000}}, 'pause-crash', {kind: 'host', permissions: []}) as any
    // The claim reaches State. Fail the next commit before/after Control accepts
    // the invocation, leaving the same pending claim in both recovered stores.
    store.failAt = machine.revision + 1
    store.after = accepted
    await assert.rejects(schedules.tick(), /Injected|unavailable/)
    const records = await Array.fromAsync(store.read())
    await schedules.close()
    await machine.close()
    const restored = await compose(new MemoryStore(records), [], 1, options), recovered = new Schedules(restored, clock)
    try {
      assert.equal(restored.executions.length, accepted ? 1 : 0)
      assert.equal((await recovered.read() as any).items[0].pending, 1000)
      const paused = await recovered.pause(created.id) as any
      assert.equal(restored.executions.length, accepted ? 1 : 0, 'Pause cannot admit new work')
      assert.equal(paused.status, 'paused')
      assert.equal(paused.pending, undefined)
      assert.equal(paused.runs, accepted ? 1 : 0)
      assert.equal(paused.skipped, accepted ? 0 : 1)
      if (accepted) {
        assert.equal(paused.executionId, restored.executions[0]!.id)
        assert.equal(restored.executions[0]!.limits.deadline, 6000)
        assert.equal(restored.executions[0]!.outcome, null, 'Pause preserves accepted work')
      }
      const revision = restored.revision
      await recovered.pause(created.id)
      assert.equal(restored.revision, revision, 'Repeating Pause is inert')
      clock.time = 2000
      await recovered.tick()
      assert.equal(restored.executions.length, accepted ? 1 : 0)
    } finally {await recovered.close(); await restored.close()}
  })
})

test('a lost Pause acknowledgement preserves its intent and occurrence accounting on reopen', async t => {
  const code = new JavaScript()
  t.after(() => code.close())
  for (const accepted of [false, true]) for (const committed of [false, true]) await t.test(`accepted=${accepted}, pause committed=${committed}`, async () => {
    const clock = new TestClock(), store = new FaultStore()
    const options = {clock, load: compositionLoader(new ModelCatalog([]), [], code)}
    const machine = await compose(store, [], 1, options)
    const root = await machine.prepare(buildComposition([{path: 'main.md', content: '---\nname: main\ndescription: Monitor\nlanguage: javascript\n---\nexport default function(input) { return "READY" }'}], 'main'), [])
    const schedules = new Schedules(machine, clock)
    const created = await schedules.create({name: 'Monitor', root, entry: 'main', start: 1000, interval: 1000, until: 100000, maxRuns: 10, missed: 'latest',
      limits: {calls: 0, steps: 2, concurrency: 1, timeout: 5000}}, 'pause-lost', {kind: 'host', permissions: []}) as any
    store.failAt = machine.revision + 1
    store.after = accepted
    await assert.rejects(schedules.tick(), /Injected|unavailable/)
    const records = await Array.fromAsync(store.read())
    await schedules.close()
    await machine.close()
    const pauseStore = new FaultStore()
    await pauseStore.initialize(records.map(record => ({record, sequence: JSON.parse(record).commit.sequence})))
    const recoveredMachine = await compose(pauseStore, [], 1, options), recovered = new Schedules(recoveredMachine, clock)
    pauseStore.failAt = recoveredMachine.revision
    pauseStore.after = committed
    await assert.rejects(recovered.pause(created.id), /Injected|unavailable/)
    const pausedRecords = await Array.fromAsync(pauseStore.read())
    await recovered.close()
    await recoveredMachine.close()
    const finalMachine = await compose(new MemoryStore(pausedRecords), [], 1, options), final = new Schedules(finalMachine, clock)
    try {
      const before = (await final.read() as any).items[0]
      assert.equal(before.status, committed ? 'paused' : 'active')
      assert.equal(before.pending, committed ? undefined : 1000)
      const paused = await final.pause(created.id) as any
      assert.equal(paused.runs, accepted ? 1 : 0)
      assert.equal(paused.skipped, accepted ? 0 : 1)
      assert.equal(finalMachine.executions.length, accepted ? 1 : 0)
      clock.time = 2000
      await final.tick()
      assert.equal(finalMachine.executions.length, accepted ? 1 : 0)
    } finally {await final.close(); await finalMachine.close()}
  })
})

async function deterministicSchedule(t: TestContext, clock = new TestClock(), store: MemoryStore | FaultStore = new MemoryStore()) {
  const work: Binding = {id: 'work', version: '1', definition: {name: 'work', description: 'Observe a background occurrence', input: {type: 'integer', minimum: 0}},
    step: ({input}) => ({state: null, consume: [], calls: [], result: {status: 'completed', content: input ?? null}})}
  const options = {clock, load: () => ({bindings: [work], exports: [{name: 'work', target: 'work', permissions: []}]})}
  let machine = await compose(store, [], 1, options)
  const memory = new Memory(), root = await machine.prepare(exportBundle(memory, memory.put({fixture: 'scheduled-work'})), [])
  let schedules = new Schedules(machine, clock)
  t.after(async () => {await schedules.close(); await machine.close()})
  const configuration: ScheduleConfiguration = {name: 'Monitor', root, entry: 'work', input: 1, start: 1000, interval: 1000, until: 10000, maxRuns: 2, missed: 'latest',
    limits: {calls: 0, steps: 2, concurrency: 1, timeout: 1000}}
  return {get machine() {return machine}, get schedules() {return schedules}, configuration, clock,
    reopen: async () => {
      await schedules.close(); await machine.close()
      store = new MemoryStore(await Array.fromAsync(store.read()))
      machine = await compose(store, [], 1, options); schedules = new Schedules(machine, clock)
    }}
}

test('one-shot intent is consumed once, survives restart and never reopens through pause', async t => {
  const f = await deterministicSchedule(t)
  const {interval: _, until: __, maxRuns: ___, ...configuration} = f.configuration
  const created = await f.schedules.create(configuration, 'once', {kind: 'host', permissions: []}) as any
  await f.schedules.tick()
  const accepted = f.machine.executions[0]!
  assert.equal(accepted.limits.deadline, 2000)
  assert.equal((await f.schedules.read() as any).items[0].status, 'completed')
  await f.schedules.pause(created.id)
  assert.equal((await f.schedules.resume(created.id, {kind: 'host', permissions: []}) as any).status, 'completed')
  await f.reopen()
  f.clock.time = 20000
  await f.schedules.tick()
  assert.equal(f.machine.executions.length, 1)
  assert.equal(f.machine.inspect(accepted.id).outcome, null, 'Completed admission does not cancel its accepted work')
  const expired = await f.schedules.create({...configuration, start: 10000}, 'expired-once', {kind: 'host', permissions: []}) as any
  await f.schedules.tick()
  const record = (await f.schedules.read() as any).items.find((item: any) => item.id === expired.id)
  assert.equal(record.status, 'completed')
  assert.equal(record.skipped, 1)
  assert.equal(record.runs, 0)
  assert.equal(f.machine.executions.length, 1, 'Late wake does not extend the original one-shot deadline')
})

test('maintained recurrence survives reopen; resume discards elapsed slots and preserves accepted work', async t => {
  const f = await deterministicSchedule(t)
  const {until: _, maxRuns: __, ...configuration} = f.configuration
  const created = await f.schedules.create(configuration, 'maintained', {kind: 'host', permissions: []}) as any
  await f.schedules.tick()
  await f.schedules.pause(created.id)
  await f.reopen()
  f.clock.time = 4500
  const resumed = await f.schedules.resume(created.id, {kind: 'host', permissions: []}) as any
  assert.equal(resumed.next, 5000)
  assert.equal(resumed.skipped, 3)
  assert.equal(resumed.runs, 1)
  await f.schedules.tick()
  f.clock.time = 5000
  await f.schedules.tick()
  assert.equal(f.machine.executions.length, 1, 'The pre-pause execution still excludes overlap')
  await f.machine.run(f.machine.executions[0]!.id)
  f.clock.time = 6000
  await f.schedules.tick()
  assert.equal(f.machine.executions.length, 2)
  const view = (await f.schedules.read() as any).items[0]
  assert.equal(view.status, 'active')
  assert.equal(view.skipped, 4)
  assert.equal(view.runs, 2)
  const revision = f.machine.revision
  await f.schedules.resume(created.id, {kind: 'host', permissions: []})
  assert.equal(f.machine.revision, revision, 'A lost resume acknowledgement does not mutate active intent')
})

test('configuration changes preserve paused intent, counts and accepted input while stale updates cannot overwrite them', async t => {
  const f = await deterministicSchedule(t)
  const created = await f.schedules.create(f.configuration, 'editable', {kind: 'host', permissions: []}) as any
  const before = (await f.schedules.read() as any).items[0]
  await f.schedules.tick()
  const original = f.machine.executions[0]!
  await assert.rejects(f.schedules.update(created.id, before.version, {...f.configuration, start: 2000}, 'stale', {kind: 'host', permissions: []}), /Schedule changed/)
  await f.schedules.pause(created.id)
  const paused = (await f.schedules.read() as any).items[0]
  await assert.rejects(f.schedules.update(created.id, paused.version, {...f.configuration, start: 2000, maxRuns: 1}, 'exhausted', {kind: 'host', permissions: []}), /already accepted/)
  const configuration = {...f.configuration, input: 7, start: 2000, maxRuns: 3}
  const updated = await f.schedules.update(created.id, paused.version, configuration, 'updated', {kind: 'host', permissions: []}) as any
  assert.equal(updated.status, 'paused')
  assert.equal(updated.runs, 1)
  assert.equal(updated.executionId, original.id)
  assert.equal(f.machine.inspect(original.id).limits.deadline, 2000)
  assert.deepEqual(await f.machine.run(original.id), {status: 'completed', content: 1})
  await f.reopen()
  const revision = f.machine.revision
  await f.schedules.update(created.id, paused.version, configuration, 'updated', {kind: 'host', permissions: []})
  assert.equal(f.machine.revision, revision, 'Retry after reopening observes the original change receipt')
  await assert.rejects(f.schedules.update(created.id, paused.version, {...configuration, input: 8}, 'updated', {kind: 'host', permissions: []}), /Conflicting/)
  f.clock.time = 2000
  await f.schedules.tick()
  assert.equal(f.machine.executions.length, 1)
  await f.schedules.resume(created.id, {kind: 'host', permissions: []})
  await f.schedules.tick()
  assert.deepEqual(await f.machine.run(f.machine.executions[1]!.id), {status: 'completed', content: 7})
  assert.equal((await f.schedules.read() as any).items[0].runs, 2)
})

test('updated future times retain a distinct receipt even when the wall clock moves backwards', async t => {
  const f = await deterministicSchedule(t)
  const {interval: _, ...configuration} = f.configuration
  const created = await f.schedules.create(configuration, 'clock-change', {kind: 'host', permissions: []}) as any
  await f.schedules.tick()
  await f.machine.run(f.machine.executions[0]!.id)
  f.clock.time = 500
  const completed = (await f.schedules.read() as any).items[0]
  await f.schedules.update(created.id, completed.version, {...configuration, input: 2}, 'new-future', {kind: 'host', permissions: []})
  f.clock.time = 1000
  await f.schedules.tick()
  assert.equal(f.machine.executions.length, 2)
  assert.notEqual(f.machine.executions[0]!.requestId, f.machine.executions[1]!.requestId)
  assert.deepEqual(await f.machine.run(f.machine.executions[1]!.id), {status: 'completed', content: 2})
})

test('lost configuration commit acknowledgement is recovered without replaying an occurrence or resetting counts', async t => {
  for (const committed of [false, true]) await t.test(`committed=${committed}`, async t => {
    const store = new FaultStore(), f = await deterministicSchedule(t, new TestClock(), store)
    await f.schedules.create(f.configuration, 'lost-update', {kind: 'host', permissions: []})
    await f.schedules.tick()
    await f.machine.run(f.machine.executions[0]!.id)
    const original = (await f.schedules.read() as any).items[0]
    const configuration = {...f.configuration, start: 2000, input: 9}
    store.failAt = f.machine.revision
    store.after = committed
    await assert.rejects(f.schedules.update(original.id, original.version, configuration, 'change', {kind: 'host', permissions: []}), /Injected|unavailable/)
    await f.reopen()
    const observed = (await f.schedules.read() as any).items[0]
    assert.equal(observed.configuration.input, committed ? 9 : 1)
    assert.equal((await f.schedules.receipt('change')) !== undefined, committed, 'Command receipt and configuration share one commit')
    await f.schedules.update(original.id, original.version, configuration, 'change', {kind: 'host', permissions: []})
    f.clock.time = 2000
    await f.schedules.tick()
    assert.equal(f.machine.executions.length, 2)
    assert.equal((await f.schedules.read() as any).items[0].runs, 2)
    assert.deepEqual(await f.machine.run(f.machine.executions[1]!.id), {status: 'completed', content: 9})
  })
})

test('command receipts survive later commands and restart without undoing a user pause', async t => {
  const f = await deterministicSchedule(t), source = {kind: 'host' as const, permissions: []}
  const created = await f.schedules.create(f.configuration, 'create-receipt', source) as any
  await f.schedules.pause(created.id, undefined, 'first-pause')
  const resumed = await f.schedules.resume(created.id, source, undefined, 'old-resume')
  const before = (await f.schedules.read() as any).items[0]
  const config = {...f.configuration, start: 2000, input: 2}
  const updated = await f.schedules.update(created.id, before.version, config, 'old-update', source)
  await f.schedules.pause(created.id, undefined, 'user-pause')
  await f.reopen()
  const revision = f.machine.revision
  assert.deepEqual(await f.schedules.resume(created.id, source, undefined, 'old-resume'), resumed)
  assert.deepEqual(await f.schedules.update(created.id, before.version, config, 'old-update', source), updated)
  assert.deepEqual(await f.schedules.create(f.configuration, 'create-receipt', source), created)
  assert.equal((await f.schedules.read() as any).items[0].status, 'paused')
  assert.equal(f.machine.revision, revision)
  assert.equal(await f.schedules.receipt('never-dispatched'), undefined)
  await assert.rejects(f.schedules.pause(created.id, undefined, 'old-resume'), /Conflicting schedule command/)
  f.clock.time = 2000
  await f.schedules.tick()
  assert.equal(f.machine.executions.length, 0)
})

test('schedule input and clock arithmetic are validated before durable intent is accepted', async t => {
  const f = await deterministicSchedule(t)
  const revision = f.machine.revision
  for (const patch of [{input: 'wrong schema'}, {start: Number.MAX_SAFE_INTEGER + 1}, {interval: Number.MAX_SAFE_INTEGER + 1},
    {until: Number.MAX_SAFE_INTEGER}, {until: 1000}, {name: ' '}]) {
    await assert.rejects(f.schedules.create({...f.configuration, ...patch}, 'invalid', {kind: 'host', permissions: []}))
    assert.equal(f.machine.revision, revision)
    assert.equal(f.machine.executions.length, 0)
  }
  await f.schedules.create({...f.configuration, interval: Number.MAX_SAFE_INTEGER}, 'long-interval', {kind: 'host', permissions: []})
  await f.schedules.tick()
  const item = (await f.schedules.read() as any).items[0]
  assert.equal(item.next, f.configuration.until, 'A next time beyond expiry uses the exact finite bound')
  assert.equal(f.machine.executions.length, 1)
})

test('retained schedule validation refuses malformed fields without admitting work', async t => {
  const f = await deterministicSchedule(t)
  const original = await f.schedules.create(f.configuration, 'valid', {kind: 'host', permissions: []}) as any
  for (const patch of [{unexpected: true}, {configuration: null}, {id: ''}, {next: -1}, {runs: -1}, {skipped: 0.5},
    {pending: -1}, {pending: f.configuration.until}, {executionId: false}, {reason: 42}]) {
    const state = await f.machine.state!.get('machine.schedules', 'entries')
    await f.machine.state!.set('machine.schedules', 'entries', state.version, [{...original, ...patch}])
    const recovered = new Schedules(f.machine, f.clock)
    try {await assert.rejects(recovered.open(), /Invalid retained schedule/)}
    finally {await recovered.close()}
    assert.equal(f.machine.executions.length, 0)
  }
})

test('cancellation during a schedule mutation prevents its State commit', async t => {
  const f = await deterministicSchedule(t), cancel = new AbortController()
  const set = f.machine.state!.setBatch.bind(f.machine.state!)
  f.machine.state!.setBatch = (...args) => {cancel.abort(new Error('Caller cancelled')); return set(...args)}
  const revision = f.machine.revision
  await assert.rejects(f.schedules.create(f.configuration, 'cancelled', {kind: 'host', permissions: []}, cancel.signal), /Caller cancelled/)
  assert.equal(f.machine.revision, revision)
  assert.deepEqual((await f.schedules.read() as any).items, [])
})

test('the scheduler sleeps until due work or a management change and closes without admitting queued work', async t => {
  class Clock extends TestClock {
    waits: number[] = []
    elapse: (() => void) | undefined
    override wait(milliseconds: number, signal?: AbortSignal): Promise<void> {
      signal?.throwIfAborted()
      this.waits.push(milliseconds)
      if (milliseconds === 0) return Promise.resolve()
      return new Promise((resolve, reject) => {
        const abort = () => {this.elapse = undefined; reject(signal!.reason)}
        signal?.addEventListener('abort', abort, {once: true})
        this.elapse = () => {this.elapse = undefined; signal?.removeEventListener('abort', abort); resolve()}
      })
    }
  }
  const clock = new Clock(), f = await deterministicSchedule(t, clock)
  const observed = async (predicate: () => boolean) => {
    for (let turn = 0; turn < 50 && !predicate(); turn++) await flush()
    assert.ok(predicate(), 'The scheduler observed the change without waiting for another timer')
  }
  await f.schedules.run()
  await observed(() => clock.waits.at(-1) === 2147483647)
  assert.equal(clock.waits.length, 1, 'An empty scheduler does not poll')
  await f.schedules.create({...f.configuration, start: 100000, until: 200000}, 'later', {kind: 'host', permissions: []})
  await observed(() => clock.waits.at(-1) === 60000)
  await f.schedules.create({...f.configuration, start: 2000, maxRuns: 1}, 'earlier', {kind: 'host', permissions: []})
  await observed(() => clock.waits.at(-1) === 1000)
  clock.time = 2000
  clock.elapse!()
  await observed(() => f.machine.executions.length === 1 && clock.waits.at(-1) === 60000)
  assert.equal((await f.schedules.read() as any).items.find((item: any) => item.configuration.start === 2000).status, 'completed')
  await f.schedules.close()
  assert.equal(clock.elapse, undefined)
  const revision = f.machine.revision
  await assert.rejects(f.schedules.tick(), /unavailable/)
  assert.equal(f.machine.revision, revision)

  const queued = new Schedules(f.machine, clock)
  await queued.open()
  clock.time = 100000
  const ticks = [queued.tick(), queued.tick()]
  const results = Promise.allSettled(ticks)
  await queued.close()
  assert.ok((await results).every(result => result.status === 'rejected'))
  assert.equal(f.machine.executions.length, 1, 'Close revokes queued admission')
})
