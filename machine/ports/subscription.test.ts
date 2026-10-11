import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Subscription} from './subscription.ts'

for (const ending of ['notification', 'cancellation'] as const) test(`subscription releases an observation that ends during ${ending} registration`, async () => {
  const lifetime = new AbortController(), registrations = new Set<() => void>()
  let deadlines = 0
  const subscription = new Subscription(async () => ({records: [], cursor: 0, more: false, outcome: null}), notify => {
    const member = () => notify()
    registrations.add(member)
    if (ending === 'notification') notify(new Error('Source closed during registration'))
    else lifetime.abort()
    return () => {registrations.delete(member)}
  }, async () => {deadlines++}, lifetime.signal, 0)
  await assert.rejects(subscription.stream.getReader().read(), ending === 'notification' ? /Source closed/ : /aborted/)
  assert.equal(registrations.size, 0, 'Closed stream must no longer retain the source registration')
  assert.equal(deadlines, 0, 'A closed stream must not open another waiting lifetime')
})
