import assert from 'node:assert/strict'
import { test } from 'node:test'

import { address, Log } from './log.js'
import { image, rebuild, unseen } from './projections.js'

test('the record is append-only to every holder', () => {
  const log = new Log()
  log.append('user', 'hello', 'user')
  // The getter hands back the array; the entries themselves are frozen, and
  // in a typed core the collection is `readonly` — the wall is the type.
  assert.throws(() => {
    log.entries[0].payload = 'tampered'
  }, TypeError)
})

test('the address is a function of content — equal content, equal name', () => {
  const a = address({ type: 'user', payload: 'hi', by: 'u', parents: [], seq: 0 })
  const b = address({ payload: 'hi', seq: 0, by: 'u', type: 'user', parents: [] })
  assert.equal(a, b, 'key order must not change the address')
})

test('a rebuilt projection equals the incremental one', () => {
  const log = new Log()
  let tip
  const on = (type, payload) => (tip = log.append(type, payload, 'berry', tip ? [tip.hash] : []))
  on('set', { key: 'system/a', value: 'one' })
  on('set', { key: 'tools/x', value: { v: 1 } })
  on('set', { key: 'system/a', value: 'two' })
  on('set', { key: 'tools/x', value: null })

  const folded = image(log.trajectory(tip.hash))
  const rebuilt = rebuild(log, tip.hash)
  assert.deepEqual([...folded.system], [...rebuilt.system])
  assert.deepEqual(Object.keys(folded.tools), [], 'a said absence clears the cell')
  assert.equal(folded.system.get('system/a'), 'two', 'later shadows earlier')
})

test('a correction extends history — it never erases it', () => {
  const log = new Log()
  let tip
  const on = (type, payload) => (tip = log.append(type, payload, 'berry', tip ? [tip.hash] : []))
  on('set', { key: 'system/a', value: 'wrong' })
  on('set', { key: 'system/a', value: 'right' })
  const versions = log.entries.filter((e) => e.payload.key === 'system/a')
  assert.equal(versions.length, 2, 'both facts stand on the record')
})

test('the unseen walk stops at the marker', () => {
  const log = new Log()
  let tip
  const on = (type, payload) => (tip = log.append(type, payload, 'berry', tip ? [tip.hash] : []))
  on('assistant', 'said')
  const marker = tip.hash
  on('user', 'first')
  on('user', 'second')
  assert.deepEqual(
    unseen(log, tip.hash, marker).map((e) => e.payload),
    ['second', 'first'],
    'newest first, exclusive of the marker',
  )
})

test('a merged parent contributes content but not path', () => {
  const log = new Log()
  const a = log.append('assistant', 'main', 'berry')
  const side = log.append('assistant', 'side', 'other')
  const merged = log.append('result', 'merged', 'berry', [a.hash, side.hash])
  const path = [...log.trajectory(merged.hash)].map((e) => e.payload)
  assert.deepEqual(path, ['merged', 'main'], 'the second parent is reachable, but off the trajectory')
  assert.ok(log.get(side.hash), 'and still on the record by address')
})
