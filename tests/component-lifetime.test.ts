import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ComponentScope} from '../machine/component.ts'
import {TestComponent} from './fixtures/component.ts'

test('failed graph opening cannot return a released dependency or activate remaining roots', async () => {
  const events: string[] = []
  const owned = new TestComponent('owned', [], () => ({value: {}, close: async () => {events.push('closed')}}))
  const failed = new TestComponent('failed', [owned], () => {throw new Error('Opening failed')})
  const remaining = new TestComponent('remaining', [], () => {events.push('unexpected start'); return {value: null}})
  const scope = new ComponentScope([failed, remaining])
  await assert.rejects(scope.open(), /Opening failed/)
  assert.deepEqual(events, ['closed'])
  await assert.rejects(scope.activate(owned), /closing|abort/i)
  await assert.rejects(scope.activate(remaining), /closing|abort/i)
  assert.throws(() => scope.add([new TestComponent('new', [], () => ({value: null}))]), /closing|abort/i)
  await scope.close()
  assert.deepEqual(events, ['closed'])
})

test('failed graph opening joins an independently opening owner before releasing shared dependencies', async () => {
  const entered = Promise.withResolvers<void>(), returned = Promise.withResolvers<void>()
  const events: string[] = []
  const shared = new TestComponent('shared', [], () => ({value: {}, close: async () => {events.push('close shared')}}))
  const pending = new TestComponent('pending', [shared], async (_, signal) => {
    entered.resolve()
    await returned.promise
    assert.equal(signal.aborted, true)
    events.push('returned')
    return {value: {}, close: async () => {events.push('close pending')}}
  })
  const failed = new TestComponent('failed', [shared], async () => {await entered.promise; throw new Error('Opening failed')})
  const scope = new ComponentScope([failed, pending])
  const activation = scope.activate(pending)
  let finished = false
  const opening = assert.rejects(scope.open(), /Opening failed/).then(() => {finished = true})
  await entered.promise
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(finished, false, 'Failure cannot publish completion while another opening still owns work')
  assert.deepEqual(events, [], 'A still-opening consumer retains its dependency until cleanup')
  returned.resolve()
  await Promise.allSettled([activation, opening])
  await opening
  await scope.close()
  assert.deepEqual(events, ['returned', 'close pending', 'close shared'])
})
