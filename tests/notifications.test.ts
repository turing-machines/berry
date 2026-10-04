import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {Notifications} from '../composition/notifications.ts'
import {buildFile} from '../composition/build.ts'
import {compositionLoader} from '../composition/native.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {Schedules} from '../machine/schedules.ts'
import {TestClock} from './helpers.ts'

test('a scheduled literal notification survives reopening, makes one presentation claim and creates no inference', async () => {
  const clock = new TestClock(), code = new JavaScript(), store = new MemoryStore()
  let notices!: Notifications
  const open = (storage: MemoryStore) => compose(storage, machine => {
    notices = new Notifications(machine, clock)
    return [notices.binding]
  }, 1, {clock, load: compositionLoader(new ModelCatalog([]), ['notify'], code)})
  const machine = await open(store), schedules = new Schedules(machine, clock)
  try {
    const root = await machine.prepare(await buildFile('bundles/reminders/manifest.yaml', ['notify']), ['notify'])
    await schedules.create({name: 'Literal reminder', root, entry: 'reminders.publish', input: {title: 'Call Sam', text: 'The original text stays exact.'},
      start: 1000, interval: 10000, until: 11000, maxRuns: 1, missed: 'latest', limits: {calls: 1, steps: 8, concurrency: 1, timeout: 5000}}, 'reminder', {kind: 'host', permissions: ['notify']})
    clock.time = 2000
    await schedules.tick()
    assert.equal(machine.executions.length, 1)
    assert.equal((await machine.run(machine.executions[0]!.id)).status, 'completed')
    await schedules.tick()
    assert.equal(machine.executions.length, 1)
    const signal = new AbortController().signal
    const before = await notices.resource.read(signal) as any
    assert.equal(before.items.length, 1)
    assert.equal(before.items[0].text, 'The original text stays exact.')
    const id = before.items[0].id
    const attempts = await Promise.all([notices.resource.send({id, action: 'claim'}, signal), notices.resource.send({id, action: 'claim'}, signal)])
    assert.equal(attempts.filter((item: any) => item.claimed).length, 1)
    const records = await Array.fromAsync(store.read())
    await schedules.close(); await machine.close()
    const restored = await open(new MemoryStore(records))
    try {
      const after = await notices.resource.read(signal) as any
      assert.deepEqual(after.items[0], {...before.items[0], presentation: 'claimed'})
      assert.deepEqual(await notices.resource.send({id, action: 'claim'}, signal), {claimed: false})
      await notices.resource.send({id, action: 'dismiss'}, signal)
      assert.equal((await notices.resource.read(signal) as any).items[0].dismissed, true)
      assert.equal(restored.executions.length, 1, 'Observing, claiming and dismissing admit no execution')
    } finally {await restored.close()}
  } finally {await schedules.close(); await machine.close(); await code.close()}
})
