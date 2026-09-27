import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compose } from '../composition/compose.ts'
import { Schedules, type ScheduleConfiguration } from '../machine/schedules.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'
import { buildComposition } from '../routines/build.ts'
import { compositionLoader } from '../routines/load.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { FaultStore, TestClock } from './helpers.ts'
import { address } from '../machine/memory/value.ts'
import { importBundle } from '../machine/memory/bundle.ts'

test('schedules skip overlap, bound catch-up, pause independently and recover accepted occurrences exactly once', async t => {
  const clock = new TestClock(), code = new JavaScript(), store = new MemoryStore()
  const options = {clock, load: compositionLoader(new ModelCatalog([]), [], code)}
  const machine = await compose(store, [], 2, options)
  const root = await machine.install(buildComposition([{path: 'main.md', content: `---
name: monitor
description: Deterministic monitor
language: javascript
---
export function step() { return {state: null, consume: [], calls: [], result: {status:'completed', content:'READY'}} }
`}], 'monitor'), [])
  const schedules = new Schedules(machine, clock)
  t.after(async () => {await schedules.close(); await machine.close(); await code.close()})
  const config: ScheduleConfiguration = {name: 'Monitor', root, entry: 'monitor', start: 1000, interval: 1000, until: 100000, maxRuns: 3, missed: 'latest',
    limits: {calls: 0, steps: 2, concurrency: 1, timeout: 10000}}
  const first = await schedules.create(config, 'one') as any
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
  const again = await schedules.create(config, 'one') as any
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
  const root = await machine.install(buildComposition([{path: 'main.md', content: '---\nname: main\ndescription: Monitor\nlanguage: javascript\n---\nexport function step() {return {state:null,calls:[],consume:[],result:{status:"completed",content:"READY"}}}'}], 'main'), [])
  const schedules = new Schedules(machine, clock)
  t.after(async () => {await schedules.close(); await machine.close(); await code.close()})
  await schedules.create({name: 'Monitor', root, entry: 'main', start: 1000, interval: 1000, until: 10000, maxRuns: 2, missed: 'skip',
    limits: {calls: 0, steps: 2, concurrency: 1, timeout: 1000}}, 'one')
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
      const root = await machine.install(buildComposition([{path: 'main.md', content: '---\nname: main\ndescription: Monitor\nlanguage: javascript\n---\nexport function step() {return {state:null,calls:[],consume:[],result:{status:"completed",content:"READY"}}}'}], 'main'), [])
      const schedules = new Schedules(machine, clock)
      await schedules.create({name: 'Monitor', root, entry: 'main', start: 1000, interval: 10000, until: 100000, maxRuns: 1, missed: 'latest',
        limits: {calls: 0, steps: 2, concurrency: 1, timeout: 5000}}, 'one')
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
