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
import {address} from '../machine/memory/value.ts'
import {isObject} from '../utils/object.ts'

test('queued notification presentation keeps the original notice and action', async t => {
  const clock = new TestClock(), machine = await compose(new MemoryStore(), () => [], 1, {clock})
  t.after(() => machine.close())
  const notices = new Notifications(machine, clock), signal = new AbortController().signal
  const original = address('original notice'), replacement = address('replacement notice')
  for (const id of [original, replacement]) await machine.state!.set('notifications', id, 0,
    {id, title: id, text: 'Retained notice', createdAt: 0, execution: 'execution', call: id,
      dismissed: false, presentation: 'pending'})
  const untouched = await machine.state!.get('notifications', replacement)
  const command = {id: original, action: 'claim'}
  const submitted = notices.resource.send(command, signal)
  command.id = replacement; command.action = 'dismiss'
  assert.deepEqual(await submitted, {claimed: true, title: original, text: 'Retained notice'})
  const held = (await machine.state!.get('notifications', original)).value
  assert.ok(isObject(held))
  assert.equal(held.presentation, 'claimed')
  assert.deepEqual(await machine.state!.get('notifications', replacement), untouched)
})

test('a scheduled literal notification survives reopening, makes one presentation claim and creates no inference', async () => {
  const clock = new TestClock(), code = new JavaScript(), store = new MemoryStore()
  let notices!: Notifications
  const open = (storage: MemoryStore) => compose(storage, machine => {
    notices = new Notifications(machine, clock)
    return [notices.binding]
  }, 1, {clock, load: compositionLoader(new ModelCatalog([]), ["machine.notification.publish"], code)})
  const machine = await open(store), schedules = new Schedules(machine, clock)
  try {
    const root = await machine.prepare(await buildFile('bundles/reminders/package.yaml', ["machine.notification.publish"]), ["machine.notification.publish"])
    await schedules.create({name: 'Literal reminder', root, entry: 'reminders.publish', input: {title: 'Call Sam', text: 'The original text stays exact.'},
      start: 1000, interval: 10000, until: 11000, maxRuns: 1, missed: 'latest', limits: {calls: 1, steps: 8, concurrency: 1, timeout: 5000}}, 'reminder', {kind: 'host', permissions: ["machine.notification.publish"]})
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
