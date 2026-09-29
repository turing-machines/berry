import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Views} from '../clients/app/src/views.ts'

test('view preferences serialize closes/reopens and survive reload independently of machine work', async () => {
  const saved = new Map<string, string>(), pending = Promise.withResolvers<void>()
  let writes = 0
  const storage = {read: async (key: string) => saved.get(key) ?? null, write: async (key: string, value: string) => {
    if (++writes === 1) await pending.promise
    saved.set(key, value)
  }}
  const views = new Views(storage, 'machine/generation/views')
  await views.load()
  const close = views.close('instance'), reopen = views.open('instance'), second = views.close('service')
  pending.resolve()
  await Promise.all([close, reopen, second])
  assert.deepEqual(views.snapshot().closed, ['service'])
  const restored = new Views(storage, 'machine/generation/views')
  await restored.load()
  assert.deepEqual(restored.snapshot().closed, ['service'])
  const other = new Views(storage, 'other-machine/generation/views')
  await other.load()
  assert.deepEqual(other.snapshot().closed, [])
  assert.equal(writes, 3, 'loading view preferences writes no machine or client state')
})

test('a failed view write retains the acknowledged preference and reports failure', async () => {
  let fails = true
  const views = new Views({read: async () => '["service"]', write: async () => {
    if (fails) throw new Error('Storage unavailable')
  }}, 'views')
  await views.load()
  await views.open('service')
  assert.deepEqual(views.snapshot().closed, ['service'])
  assert.equal(views.snapshot().error, 'Storage unavailable')
  fails = false
  await views.open('service')
  assert.deepEqual(views.snapshot().closed, [])
  assert.equal(views.snapshot().error, undefined)
})
