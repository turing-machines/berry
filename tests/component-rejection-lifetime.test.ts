import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ComponentScope} from '../machine/component.ts'
import {TestComponent} from './fixtures/component.ts'

const turn = () => new Promise<void>(resolve => setImmediate(resolve))

test('a failed optional activation retains its original refusal for later admission without restarting', async t => {
  const reason = new Error('Sign in before activating the account resource')
  let starts = 0
  const failed = new TestComponent('account-resource', [], () => {starts++; throw reason})
  const peer = new TestComponent('peer', [], () => ({value: 7}))
  const scope = new ComponentScope([failed, peer])
  t.after(() => scope.close())
  await assert.rejects(scope.activate(failed), error => error === reason)
  assert.equal(scope.inspect().find(item => item.id === failed.id)!.status, 'failed')
  await assert.rejects(scope.activate(failed), error => error === reason)
  assert.equal(starts, 1)
  assert.equal(await scope.activate(peer), 7)
  await scope.reject(peer)
  await assert.rejects(scope.activate(peer), /unavailable/)
})

test('rejecting a dependency cannot release a resource still borrowed by an admitted consumer', async t => {
  let closed = false
  const dependency = new TestComponent('dependency', [], () => ({value: 1, close: async () => {closed = true}}))
  const consumer = new TestComponent('consumer', [dependency], () => ({value: () => {assert.equal(closed, false)}}))
  const scope = new ComponentScope([consumer])
  t.after(() => scope.close())
  await scope.open()
  await assert.rejects(scope.reject(dependency), /dependent|used|borrow/i)
  scope.get(consumer)()
  await scope.reject(consumer)
  await scope.reject(dependency)
  assert.equal(closed, true)
})

test('scope shutdown joins rejected consumer cleanup before releasing its dependency', async t => {
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>(), events: string[] = []
  const dependency = new TestComponent('dependency', [], () => ({value: 1, close: async () => {events.push('dependency')}}))
  const consumer = new TestComponent('consumer', [dependency], () => ({value: 2, close: async () => {
    events.push('consumer closing'); entered.resolve(); await finish.promise; events.push('consumer closed')
  }}))
  const scope = new ComponentScope([consumer])
  t.after(async () => {finish.resolve(); await scope.close()})
  await scope.open()
  const rejected = scope.reject(consumer)
  await entered.promise
  let settled = false
  const closed = scope.close().then(() => {settled = true})
  await turn()
  assert.equal(settled, false)
  assert.deepEqual(events, ['consumer closing'], 'The rejected consumer still borrows its dependency while closing')
  finish.resolve(); await Promise.all([rejected, closed])
  assert.deepEqual(events, ['consumer closing', 'consumer closed', 'dependency'])
})

test('all rejection callers join the original cleanup and retain an uncertain result', async t => {
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  let closes = 0
  const component = new TestComponent('owned', [], () => ({value: 1, close: async () => {
    closes++; entered.resolve(); await finish.promise; throw new Error('Cleanup acknowledgement lost')
  }}))
  const scope = new ComponentScope([component])
  t.after(async () => {finish.resolve(); await scope.close().catch(() => {})})
  await scope.open()
  const first = assert.rejects(scope.reject(component), /acknowledgement/)
  await entered.promise
  let settled = false
  const second = scope.reject(component); second.catch(() => {})
  void second.then(() => {settled = true}, () => {settled = true})
  await turn()
  assert.equal(settled, false, 'A second caller cannot receive success while the same owner is closing')
  finish.resolve(); await first
  await assert.rejects(second, /acknowledgement/)
  await assert.rejects(scope.reject(component), /acknowledgement/)
  await assert.rejects(scope.close(), /unconfirmed/)
  assert.equal(closes, 1)
})

test('adding an already captured object cannot revise its identity or activation', async () => {
  let starts = 0
  const recipe = {id: 'original', dependencies: [], start: () => {starts++; return 7}, close: async () => {}}
  const scope = new ComponentScope([recipe])
  await scope.open()
  recipe.id = 'mutated'; recipe.start = () => {throw new Error('Replacement factory')}
  scope.add([recipe])
  assert.deepEqual(scope.inspect(), [{id: 'original', dependencies: [], status: 'ready'}])
  assert.equal(scope.get(recipe), 7)
  assert.equal(await scope.activate(recipe), 7)
  await scope.close()
  assert.equal(starts, 1)
})

test('rejection withdraws a pending component before its late factory value can be published', async t => {
  const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
  let closes = 0
  const component = new TestComponent('pending', [], async () => {
    entered.resolve(); await finish.promise; return {value: 7, close: async () => {closes++}}
  })
  const scope = new ComponentScope([component])
  t.after(async () => {finish.resolve(); await scope.close()})
  const opening = scope.activate(component); opening.catch(() => {})
  await entered.promise
  const rejecting = scope.reject(component)
  let refused = false
  const later = scope.activate(component).catch(error => {refused = true; throw error}); later.catch(() => {})
  await turn()
  assert.equal(refused, true, 'Rejection immediately excludes new access while original construction settles')
  await assert.rejects(later, /unavailable|closing|reject|abort/i)
  finish.resolve()
  await assert.rejects(opening, /unavailable|closing|reject|abort/i)
  await rejecting
  assert.throws(() => scope.get(component), /unavailable/)
  assert.equal(closes, 1)
})
