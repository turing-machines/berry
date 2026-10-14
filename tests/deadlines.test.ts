import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Deadlines} from '../utils/deadlines.ts'

test('rescheduling and cancellation retain only one current deadline per identity', () => {
  const queue = new Deadlines<object>(), first = {}, second = {}, third = {}
  queue.set(first, 10); queue.set(second, 20); queue.set(third, 30)
  queue.set(first, 40); queue.set(third, 5)
  assert.equal(queue.size, 3)
  assert.equal(queue.take(4), undefined)
  assert.equal(queue.take(5), third)
  queue.delete(second)
  assert.equal(queue.next, 40)
  assert.equal(queue.take(39), undefined)
  assert.equal(queue.take(40), first)
  assert.equal(queue.next, Infinity)
  assert.equal(queue.take(Infinity), undefined)
  assert.equal(queue.size, 0)
  queue.delete(first)
})

test('deadline updates and removal agree with a reference scheduler through changing priorities', () => {
  const queue = new Deadlines<number>(), expected = new Map<number, number>()
  let random = 29
  const next = () => (random = (Math.imul(random, 1664525) + 1013904223) >>> 0)
  for (let i = 0; i < 10000; i++) {
    const value = next() % 200, at = next() % 500
    if (next() % 4 === 0) {queue.delete(value); expected.delete(value)}
    else {queue.set(value, at); expected.set(value, at)}
    assert.equal(queue.size, expected.size)
    assert.equal(queue.next, Math.min(...expected.values()))
    if (i % 7 === 0) {
      const earliest = queue.next, found = queue.take(earliest)
      if (found !== undefined) {assert.equal(expected.get(found), earliest); expected.delete(found)}
    }
  }
  while (expected.size) {
    const earliest = Math.min(...expected.values()), found = queue.take(Infinity)!
    assert.equal(expected.get(found), earliest); expected.delete(found)
  }
  assert.equal(queue.size, 0)
})

test('large idle inventories can be rescheduled and released without stale tickets', () => {
  const queue = new Deadlines<number>()
  for (let i = 0; i < 100000; i++) queue.set(i, 200000 - i)
  for (let i = 0; i < 100000; i++) {
    if (i % 2) queue.delete(i)
    else queue.set(i, i)
  }
  assert.equal(queue.size, 50000)
  for (let i = 0; i < 100000; i += 2) assert.equal(queue.take(i), i)
  assert.equal(queue.next, Infinity)
  queue.set(1, -5); queue.clear()
  assert.equal(queue.size, 0); assert.equal(queue.take(Infinity), undefined)
  for (const at of [NaN, Infinity, -Infinity]) assert.throws(() => queue.set(1, at), /finite/)
})
