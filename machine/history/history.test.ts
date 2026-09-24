import { test } from 'node:test'
import assert from 'node:assert/strict'
import { History } from './history.ts'
import { address, encode } from './value.ts'
import { MemoryStore } from '../../adapters/stores/memory.ts'

test('canonical immutable values deduplicate without merging commits', () => {
  const store = new MemoryStore()
  const history = new History(store, () => 'history-test')
  const input = { b: [2, 3], a: 1 }
  assert.equal(address(input), address({ a: 1, b: [2, 3] }))
  const first = history.commit(1, [{ type: 'test', value: address(input) }], [input])
  input.b.push(4)
  assert.deepEqual(history.value(address({ a: 1, b: [2, 3] })), { a: 1, b: [2, 3] })
  assert.throws(() => { (history.value(address({ a: 1, b: [2, 3] })) as { a: number }).a = 9 }, TypeError)
  const second = history.commit(2, [{ type: 'test', value: address({ b: [2, 3], a: 1 }) }], [{ b: [2, 3], a: 1 }])
  assert.equal(Object.keys(first.values).length, 1)
  assert.equal(Object.keys(second.values).length, 0)
  assert.throws(() => history.commit(1, [{}]), /Stale/)
  const restored = new History(new MemoryStore([...store.read()]), () => { throw new Error('Must retain identity') })
  assert.deepEqual(restored.commits, history.commits)
  history.close()
  restored.close()
})

test('lossy values, accessors, sparse arrays, cycles and non-finite numbers are rejected', () => {
  const cycle: Record<string, unknown> = {}
  cycle['self'] = cycle
  const accessor = Object.defineProperty({}, 'value', { enumerable: true, get() { throw new Error('Getter must not run') } })
  const array = Object.defineProperty([0], '0', { get() { throw new Error('Getter must not run') } })
  for (const value of [undefined, NaN, Infinity, new Date(), { x: undefined }, [undefined], Array(1), cycle, accessor, array]) {
    assert.throws(() => encode(value))
  }
  assert.equal(encode(-0), '0')
  assert.notEqual(address(null), address(''))
})

test('corrupt committed data and missing records are rejected rather than discarded as a tail', () => {
  const store = new MemoryStore()
  const history = new History(store, () => 'integrity-test')
  history.commit(1, [{ value: 'original' }])
  history.commit(2, [{ value: 'next' }])
  const records = [...store.read()]
  assert.throws(() => new History(new MemoryStore([records[0]!, records[1]!.replace('original', 'modified'), records[2]!]), () => 'unused'), /Corrupt/)
  assert.throws(() => new History(new MemoryStore([records[0]!, records[2]!]), () => 'unused'), /Corrupt/)
  assert.throws(() => new History(new MemoryStore([...records, '{']), () => 'unused'))
  history.close()
})
