import {test} from 'node:test'
import assert from 'node:assert/strict'
import {getEventListeners} from 'node:events'
import {interrupted} from './promise.ts'

test('cancelling a wait preserves shared work, handles late rejection and releases listeners', async () => {
  const stop = new AbortController(), reason = new Error('Caller stopped')
  const work = Promise.withResolvers<number>()
  const cancelled = assert.rejects(interrupted(work.promise, stop.signal), error => error === reason)
  const other = interrupted(work.promise)
  stop.abort(reason)
  await cancelled
  assert.equal(getEventListeners(stop.signal, 'abort').length, 0)
  work.resolve(7)
  assert.equal(await other, 7)

  const pending = Promise.withResolvers<never>()
  await assert.rejects(interrupted(pending.promise, stop.signal), error => error === reason)
  pending.reject(new Error('Independent operation failed later'))
  await assert.rejects(interrupted(Promise.resolve(1), stop.signal), error => error === reason)
  const active = new AbortController()
  assert.equal(await interrupted(Promise.resolve(2), active.signal), 2)
  await assert.rejects(interrupted(Promise.reject(new Error('Operation failed')), active.signal), /Operation failed/)
  assert.equal(getEventListeners(active.signal, 'abort').length, 0)
})
