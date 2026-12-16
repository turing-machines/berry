import {test} from 'node:test'
import assert from 'node:assert/strict'
import {getEventListeners} from 'node:events'
import {delay} from './delay.ts'

test('delays end on time or cancellation and release their listeners', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const stop = new AbortController(), reason = new Error('Caller stopped')
  let completed = false
  const waiting = delay(100, stop.signal).then(() => {completed = true})
  t.mock.timers.tick(99)
  await Promise.resolve()
  assert.equal(completed, false)
  t.mock.timers.tick(1)
  await waiting
  assert.equal(getEventListeners(stop.signal, 'abort').length, 0)
  const cancelled = assert.rejects(delay(100, stop.signal), error => error === reason)
  stop.abort(reason)
  await cancelled
  await assert.rejects(delay(100, stop.signal), error => error === reason)
  assert.equal(getEventListeners(stop.signal, 'abort').length, 0)
})
