import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Subscriptions} from './subscriptions.ts'

test('registrations of the same callback have independent release handles', () => {
  const owner = new Subscriptions()
  let calls = 0
  const notify = () => {calls++}
  const first = owner.watch('work', notify), second = owner.watch('work', notify)
  owner.notify('work')
  assert.equal(calls, 2)
  first(); first()
  owner.notify('work')
  assert.equal(calls, 3)
  second()
  owner.notify('work')
  assert.equal(calls, 3)
})

test('a stale release cannot remove a replacement topic membership', () => {
  const owner = new Subscriptions()
  const original = owner.watch('work', () => {})
  original()
  let calls = 0
  const replacement = owner.watch('work', () => {calls++})
  original()
  owner.notify('work')
  assert.equal(calls, 1)
  replacement()
})

test('a notification reaches only registrations present at its start and still held', () => {
  const owner = new Subscriptions(), calls: string[] = []
  let added = false
  let releaseSecond = () => {}
  owner.watch('work', () => {
    calls.push('first')
    releaseSecond()
    if (!added) {added = true; owner.watch('work', () => {calls.push('new')})}
  })
  releaseSecond = owner.watch('work', () => {calls.push('released')})
  owner.notify('work')
  assert.deepEqual(calls, ['first'])
  owner.notify('work')
  assert.deepEqual(calls, ['first', 'first', 'new'])
})

test('listener failure withdraws only that registration', () => {
  const owner = new Subscriptions()
  let good = 0, bad = 0
  const release = owner.watch('work', () => {bad++; throw new Error('listener failed')})
  owner.watch('work', () => {good++})
  owner.notify('work'); owner.notify('work'); release()
  assert.equal(good, 2)
  assert.equal(bad, 1)
})

test('close is terminal, idempotent and reentrant without normal wakeups afterward', () => {
  const owner = new Subscriptions(), calls: string[] = []
  const reason = new Error('owner stopped')
  owner.watch('work', error => {
    calls.push(error ? 'first closed' : 'first wake')
    if (!error) owner.close(reason)
    else owner.close(reason)
  })
  owner.watch('work', error => {calls.push(error ? 'second closed' : 'second wake')})
  owner.notify('work')
  owner.close(new Error('later close'))
  owner.notify('work')
  assert.deepEqual(calls, ['first wake', 'first closed', 'second closed'])
  assert.throws(() => owner.watch('new', () => {}), error => error === reason)
})

test('reentrant removal and failure cannot withdraw a new set for the same topic', () => {
  const owner = new Subscriptions()
  let calls = 0
  const release = owner.watch('work', () => {
    release()
    owner.watch('work', () => {calls++})
    throw new Error('original callback failed after replacement')
  })
  owner.notify('work')
  owner.notify('work')
  assert.equal(calls, 1)
})
