import { test } from 'node:test'
import assert from 'node:assert/strict'
import { presentationFixture } from './fixtures/presentation.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { Surfaces, UIRefusal } from '../machine/ui/surfaces.ts'
import { readPresentation } from '../machine/ui/content.ts'
import { address } from '../machine/memory/value.ts'
import { importBundle } from '../machine/memory/bundle.ts'
import { FaultStore } from './helpers.ts'
import { Presentation } from '../composition/presentation.ts'
import type { Clock } from '../machine/control/clock.ts'

test('identical forms have separate identities, pinned grants and isolated mounts without inference', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const {sources} = await f.publish(2), [a, b] = sources
  assert.ok(a && b); assert.notEqual(a.surface, b.surface)
  const urls = await Promise.all([f.ui.mount(a, 'chat'), f.ui.mount(a, 'page'), f.ui.mount(b, 'other')])
  assert.equal(new Set(urls.map(url => new URL(url).origin)).size, 3)
  assert.equal((await fetch(urls[0]!)).status, 200)
  assert.equal(f.machine.executions.length, 1, 'Publication and rendering do not create handler executions')
  const publication = await f.ui.surfaces.resolve(a)
  const ledger = await f.machine.state!.get('machine.ui', 'entries')
  const closure = importBundle(await f.machine.export(address(ledger.value)))
  assert.ok(closure.memory.has(f.root), 'Presentation retains the prepared root and asset closure')
  assert.equal(publication.actions[0]!.root.$ref, f.root)
  await assert.rejects(f.ui.surfaces.accept(a, 'save', 7, 'invalid'), /schema|input|Expected|type/i)
  await assert.rejects(f.ui.surfaces.accept(a, 'set_state', {}, 'escape'), /not granted/)
  await f.ui.unmount(a, 'chat')
  await assert.rejects(fetch(urls[0]!))
  assert.equal((await fetch(urls[1]!)).status, 200)
})

test('a publisher cannot delegate prepared resource grants it does not hold', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const {sources} = await f.publish(1, ['publish_ui'])
  assert.match(JSON.stringify(sources), /exceeds publisher grants/)
  assert.deepEqual(await f.ui.surfaces.list(), [])
})

test('abandoned mounts expire, renewal keeps only a live listener, and expiry never cancels accepted work', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const source = (await f.publish()).sources[0]!
  let now = Date.now()
  const waits = new Set<{until: number; finish(): void}>()
  const clock: Clock = {now: () => now, wait: (ms, signal) => new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const abort = () => {waits.delete(item); reject(signal?.reason)}
    const item = {until: now + ms, finish: () => {waits.delete(item); signal?.removeEventListener('abort', abort); resolve()}}
    waits.add(item); signal?.addEventListener('abort', abort, {once: true})
  })}
  const ui = new Presentation(f.machine, clock); t.after(() => ui.close())
  const advance = async (ms: number) => {now += ms; for (const item of [...waits]) if (item.until <= now) item.finish(); await new Promise(resolve => setImmediate(resolve))}
  const lost = await ui.mount(source, 'lost-ack'), live = await ui.mount(source, 'live')
  const action = await ui.surfaces.accept(source, 'save', 'survives view expiry', 'save')
  await advance(60000)
  ui.renew(source, 'live')
  await advance(30001)
  await assert.rejects(fetch(lost))
  assert.equal((await fetch(live)).status, 200)
  assert.throws(() => ui.renew(source, 'lost-ack'), /expired/)
  assert.equal(f.machine.inspect(action.executionId!).outcome, null)
  await f.machine.run(action.executionId!)
  assert.deepEqual((await f.machine.state!.get('user', 'ui-notes')).value, ['survives view expiry'])
  await advance(60000)
  await assert.rejects(fetch(live))
  assert.equal(waits.size, 0)
  const reopened = await ui.mount(source, 'explicit-open')
  assert.equal((await fetch(reopened)).status, 200)
  await ui.close()
  assert.equal(waits.size, 0)
})

test('durable interaction identity distinguishes retries from equal intentional inputs across restart and revisions', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const {sources} = await f.publish(2), [a, b] = sources
  assert.ok(a && b)
  const [first, duplicate] = await Promise.all([f.ui.surfaces.accept(a, 'save', 'same', 'one'), f.ui.surfaces.accept(a, 'save', 'same', 'one')])
  assert.equal(first.executionId, duplicate.executionId)
  assert.equal((await f.machine.run(first.executionId!)).status, 'completed')
  await assert.rejects(f.ui.surfaces.accept(a, 'save', 'different', 'one'), /reused/)
  await assert.rejects(f.ui.surfaces.interaction(b, first.id), /outside/)
  const next = await f.ui.surfaces.accept(a, 'save', 'same', 'two')
  await f.machine.run(next.executionId!)
  assert.deepEqual((await f.machine.state!.get('user', 'ui-notes')).value, ['same', 'same'])
  const publication = await f.ui.surfaces.resolve(a)
  await f.ui.surfaces.publish(publication.owner, 'retired', {...publication, active: false}, a)
  await assert.rejects(f.ui.surfaces.accept(a, 'save', 'new', 'three'), /retired|changed/)
  assert.equal((await f.ui.surfaces.accept(a, 'save', 'same', 'one')).executionId, first.executionId)
  await assert.rejects(f.ui.mount(a, 'historical'), /Historical/)
  await f.close()
  const reopened = await presentationFixture(new MemoryStore(await Array.fromAsync(f.store.read()))); t.after(reopened.close)
  assert.equal((await reopened.ui.surfaces.accept(a, 'save', 'same', 'one')).executionId, first.executionId)
  assert.deepEqual((await reopened.machine.state!.get('user', 'ui-notes')).value, ['same', 'same'])
  assert.equal(reopened.machine.executions.length, 3)
})

test('lost start acknowledgement reconciles one execution and does not block other receipts', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const {sources} = await f.publish(), source = sources[0]!
  let lost = true
  const interrupted = new Surfaces(f.machine.state!, f.clock, async item => {
    const id = await f.machine.start(item.target, item.input, item.permissions, item.limits, item.id)
    if (lost) {lost = false; throw new Error('Lost acknowledgement')}
    return id
  })
  await assert.rejects(interrupted.accept(source, 'save', 'one effect', 'lost'), /Lost acknowledgement/)
  assert.equal(f.machine.executions.length, 2)
  assert.deepEqual(await interrupted.recover(), [])
  const retry = await interrupted.accept(source, 'save', 'one effect', 'lost')
  await f.machine.run(retry.executionId!)
  assert.equal(f.machine.executions.length, 2)
  assert.deepEqual((await f.machine.state!.get('user', 'ui-notes')).value, ['one effect'])
})

test('a saturated retry queue cannot report a definitive refusal of concurrently admitted work', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const source = (await f.publish()).sources[0]!
  const requests = Array.from({length: 32}, () => f.ui.surfaces.accept(source, 'save', 'once', 'concurrent'))
  await assert.rejects(f.ui.surfaces.accept(source, 'save', 'once', 'concurrent'), error => error instanceof Error && !(error instanceof UIRefusal) && /unconfirmed/.test(error.message))
  const receipts = await Promise.all(requests)
  assert.equal(new Set(receipts.map(item => item.executionId)).size, 1)
  assert.equal(f.machine.executions.length, 2)
})

test('HTTP view actions cannot reach undeclared exports or another revision results', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const {sources} = await f.publish(2), a = sources[0]!, b = sources[1]!
  const url = await f.ui.mount(a, 'page'), other = await f.ui.mount(b, 'page')
  const post = (name: string, input: unknown, id: string) => fetch(url + 'api/calls/' + name, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({requestId: id, input})})
  const receipt = await (await post('save', 'from HTML', 'save')).json() as {interactionId: string; executionId: string}
  assert.ok(receipt.executionId)
  await f.machine.run(receipt.executionId)
  assert.deepEqual(await (await post('save', 'from HTML', 'save')).json(), receipt)
  assert.match(JSON.stringify(await (await post('undeclared', {}, 'bad')).json()), /not granted/)
  const result = await (await fetch(url + 'api/executions/' + encodeURIComponent(receipt.interactionId))).json() as any
  assert.equal(result.outcome.status, 'completed')
  assert.equal((await fetch(other + 'api/executions/' + encodeURIComponent(receipt.interactionId))).status, 409)
  assert.equal((await fetch(url, {headers: {Origin: new URL(other).origin}})).status, 403)
  assert.deepEqual((await f.machine.state!.get('user', 'ui-notes')).value, ['from HTML'])
})

test('presentation profile preserves item order and rejects ambiguous references', () => {
  const source = {surface: `surface:${'a'.repeat(64)}`, revision: 1}
  const value = {presentation: [{text: 'before'}, source, {text: 'after'}]}
  assert.deepEqual(readPresentation(value), value)
  assert.equal(readPresentation(JSON.stringify(value)), undefined)
  assert.throws(() => readPresentation({presentation: [{...source, target: 'ambient-chat'}]}), /Invalid surface/)
})

test('every persistence gap reconciles the original action without duplicating its effect', async t => {
  for (const offset of [0, 1, 2]) for (const after of [false, true]) {
    const store = new FaultStore(), f = await presentationFixture(store); t.after(f.close)
    const {sources} = await f.publish(), source = sources[0]!
    store.failAt = f.machine.revision + offset; store.after = after
    await assert.rejects(f.ui.surfaces.accept(source, 'save', 'retained once', 'crash'), /failure|acknowledgement/)
    await f.close()
    const reopened = await presentationFixture(new MemoryStore(await Array.fromAsync(store.read()))); t.after(reopened.close)
    await reopened.ui.resource.open!()
    const recovered = await reopened.ui.surfaces.accept(source, 'save', 'retained once', 'crash')
    await reopened.machine.run(recovered.executionId!)
    assert.equal(reopened.machine.executions.length, 2, `gap ${offset}, persisted ${after}`)
    assert.deepEqual((await reopened.machine.state!.get('user', 'ui-notes')).value, ['retained once'])
    assert.deepEqual(await reopened.ui.surfaces.pending(), [])
  }
})

test('ownership, revision conflicts and retire/action ordering are enforced at admission', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const {sources} = await f.publish(2)
  for (const [index, source] of sources.entries()) {
    const original = await f.ui.surfaces.resolve(source)
    await assert.rejects(f.ui.surfaces.publish('another-instance', 'forged', original, source), /owner|conflict/)
    const retired = () => f.ui.surfaces.publish(original.owner, `retire-${index}`, {...original, active: false}, source)
    const action = () => f.ui.surfaces.accept(source, 'save', 'racing', 'race')
    const outcomes = await Promise.allSettled(index === 0 ? [action(), retired()] : [retired(), action()])
    assert.equal(outcomes[0]!.status, 'fulfilled')
    assert.equal(outcomes[1]!.status, index === 0 ? 'fulfilled' : 'rejected')
    await assert.rejects(f.ui.surfaces.publish(original.owner, `stale-${index}`, original, source), /conflict/)
    assert.deepEqual(await f.ui.surfaces.resolve(source), original, 'Historical publication stays exact')
  }
})

test('expired undelivered actions stay explicit and do not prevent healthy recovery', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const {sources} = await f.publish(), source = sources[0]!
  let now = f.clock.now()
  const admissionClock = {now: () => now, wait: f.clock.wait.bind(f.clock)}
  const stopped = new Surfaces(f.machine.state!, admissionClock, async () => {throw new Error('Host ended before dispatch')})
  now -= 60000
  await assert.rejects(stopped.accept(source, 'save', 'expired', 'expired'), /Host ended/)
  now += 60000
  await assert.rejects(stopped.accept(source, 'save', 'healthy', 'healthy'), /Host ended/)
  const unresolved = await f.ui.surfaces.recover()
  assert.equal(unresolved.length, 1); assert.match(unresolved[0]!.error, /Deadline/)
  const healthy = await f.ui.surfaces.accept(source, 'save', 'healthy', 'healthy')
  await f.machine.run(healthy.executionId!)
  assert.deepEqual((await f.machine.state!.get('user', 'ui-notes')).value, ['healthy'])
  assert.equal((await f.ui.surfaces.pending()).length, 1, 'Expired admission is neither renewed nor reported as success')
})
