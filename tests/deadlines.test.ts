import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Deadlines} from '../utils/deadlines.ts'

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
