import assert from 'node:assert/strict'
import {getEventListeners} from 'node:events'
import {test} from 'node:test'
import {Semaphore} from './semaphore.ts'

test('queued work shares its lifetime, cancels independently and transfers permits in arrival order', async () => {
  const slots = new Semaphore(1), held = slots.tryAcquire()!
  const shared = new AbortController(), cancelled = new AbortController()
  const order: number[] = []
  const first = slots.acquire(shared.signal).then(release => {order.push(1); release()})
  const removed = assert.rejects(slots.acquire(cancelled.signal), /withdrawn/)
  const second = slots.acquire(shared.signal).then(release => {order.push(2); release()})
  const ready = slots.ready(shared.signal)
  assert.equal(getEventListeners(shared.signal, 'abort').length, 1)
  cancelled.abort(new Error('withdrawn'))
  held()
  await Promise.all([first, second, ready, removed])
  assert.deepEqual(order, [1, 2])
  assert.equal(slots.used, 0)
  assert.equal(getEventListeners(shared.signal, 'abort').length, 0)
})
