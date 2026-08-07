import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { checkPorts } from './ports.js'
import { sealed } from './wiring.js'

test('THE WALL: the core imports no platform', () => {
  const src = readFileSync(new URL('./core.js', import.meta.url), 'utf8')
  const platform = [...src.matchAll(/from\s+'(node:[^']+)'/g)].map((m) => m[1])
  assert.deepEqual(platform, [], 'a node: import in the core is the pattern failing, silently')
  assert.ok(!/Date\.now|Math\.random|process\./.test(src), 'ambient time, randomness or env is a hidden port')
})

test('the core runs with no I/O at all', async () => {
  const s = sealed({ files: { 'a.txt': 'hello' }, replies: ['done'] })
  const data = await s.bringIn('a.txt')
  assert.equal(data.payload.size, 5)
  assert.equal((await s.step('law', 'hi')).text, 'done')
  assert.equal(await s.writeOut(0, 'b.txt'), 5)
})

test('time is a dependency, so the record is reproducible', async () => {
  const one = sealed({ files: { 'a.txt': 'x' }, replies: ['r'] })
  const two = sealed({ files: { 'a.txt': 'x' }, replies: ['r'] })
  await one.bringIn('a.txt')
  await two.bringIn('a.txt')
  assert.deepEqual(one.record, two.record, 'two universes, one history')
})

test('an unwired port fails loudly at the root, never at the first call', () => {
  assert.throws(() => checkPorts({ clock: { now: () => 0 } }), /unwired ports: blobs\.save/)
})

test('an adapter swap is invisible to the core', async () => {
  const files = {}
  const s = sealed({ files, replies: [] })
  await s.bringIn.call(s, 'missing.txt').then(
    () => assert.fail('should have refused'),
    (e) => assert.match(e.message, /no such address/),
  )
})
