import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {HostComponents} from '../composition/components.ts'
import type {ComponentContribution} from '../components/contracts.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {TestComponent} from './fixtures/component.ts'

const turn = () => new Promise<void>(resolve => setImmediate(resolve))
async function fixture(t: TestContext, block: 'bind' | 'close' | 'none' = 'bind', failCleanup = false) {
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  const closing = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  const events: string[] = [], pending: Promise<unknown>[] = []
  let binds = 0
  const supplier = new TestComponent<ComponentContribution, []>('supplier', [], () => ({value: {
    bind: async () => {
      binds++; events.push('binding'); entered.resolve()
      if (block === 'bind') await resume.promise
      return {value: {bindings: [], channels: [{name: 'owned', read: async () => null,
        send: async () => null, subscribe: async function* () {yield null}}]}, close: async () => {
        events.push('close bound'); closing.resolve()
        if (block === 'close') await finish.promise
        if (failCleanup) throw new Error('Original cleanup is uncertain')
      }}
    },
  }, close: async () => {events.push('close supplier')}}))
  const machine = await compose(new MemoryStore(), [], 1)
  const host = await new HostComponents(undefined, undefined,
    {packages: [{package: 'supplier@1'}], capabilities: []}, [{component: supplier, targets: []}]).open()
  const bind = () => {
    const work = host.bind(machine, [], {version: 'controlled', entries: () => []})
    pending.push(work.catch(() => {})); return work
  }
  t.after(async () => {
    resume.resolve(); finish.resolve(); await Promise.allSettled(pending)
    await host.close().catch(() => {}); await machine.close()
  })
  return {host, machine, bind, entered, resume, closing, finish, events, binds: () => binds}
}

for (const boundary of ['release', 'close'] as const) test(`${boundary} joins initial machine binding before releasing its supplier`, async t => {
  const f = await fixture(t), binding = f.bind()
  await f.entered.promise
  let settled = false
  const closing = (boundary === 'close' ? f.host.close() : f.host.release(f.machine)).then(() => {settled = true})
  await turn()
  assert.equal(settled, false, 'The parent cannot forget an opening machine attachment')
  assert.deepEqual(f.events, ['binding'], 'Bound work retains its supplier until joined cleanup')
  f.resume.resolve()
  await assert.rejects(binding, /closing|closed|abort/i)
  await closing
  assert.throws(() => f.host.channels(f.machine), /unavailable/)
  if (boundary === 'release') assert.deepEqual(f.events, ['binding', 'close bound'])
  await f.host.close()
  assert.deepEqual(f.events, ['binding', 'close bound', 'close supplier'])
})

test('one machine cannot acquire a second component attachment while the first is binding', async t => {
  const f = await fixture(t), first = f.bind()
  await f.entered.promise
  const second = f.bind()
  await turn(); await turn()
  assert.equal(f.binds(), 1, 'Opening is already owned before a public contribution exists')
  await assert.rejects(second, /already|binding|bound/i)
  f.resume.resolve(); await first
  assert.equal(f.host.channels(f.machine).filter(channel => channel.name === 'owned').length, 1)
})

test('a closing attachment excludes replacement until its original cleanup settles', async t => {
  const f = await fixture(t, 'close')
  await f.bind()
  const release = f.host.release(f.machine)
  await f.closing.promise
  const replacement = f.bind()
  await turn(); await turn()
  assert.equal(f.binds(), 1, 'Withdrawal from discovery is not completed release')
  await assert.rejects(replacement, /already|closing|bound/i)
  f.finish.resolve(); await release
  await f.bind()
  assert.equal(f.binds(), 2, 'Explicit rebinding is permitted after confirmed cleanup')
})

test('concurrent release callers join the same cleanup instead of receiving early success', async t => {
  const f = await fixture(t, 'close')
  await f.bind()
  const first = f.host.release(f.machine)
  await f.closing.promise
  let settled = false
  const second = f.host.release(f.machine).then(() => {settled = true})
  await turn()
  assert.equal(settled, false)
  f.finish.resolve(); await Promise.all([first, second])
  assert.equal(f.events.filter(event => event === 'close bound').length, 1)
})

test('unconfirmed cleanup stays owned and cannot become success or a new binding on repetition', async t => {
  const f = await fixture(t, 'none', true)
  await f.bind()
  await assert.rejects(f.host.release(f.machine), /cleanup.*unconfirmed/i)
  await assert.rejects(f.host.release(f.machine), /cleanup.*unconfirmed/i)
  await assert.rejects(f.bind(), /already|closing|bound|unconfirmed/i)
  await assert.rejects(f.host.close(), /cleanup.*unconfirmed/i)
  assert.equal(f.binds(), 1)
  assert.equal(f.events.filter(event => event === 'close bound').length, 1, 'Unknown release is not automatically retried')
})
