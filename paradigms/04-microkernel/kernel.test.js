import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SYSCALLS, WAIST } from './syscalls.js'
import { boot } from './userland.js'

test('THE TRIPWIRE: the waist is counted, and every primitive states its admission', () => {
  assert.equal(WAIST.length, 5, 'a sixth primitive needs an admission answer written beside it')
  for (const [name, op] of Object.entries(SYSCALLS))
    assert.ok(op.why?.length > 20, `${name} must say what would be impossible above the waist without it`)
})

test('userland builds a tool from the waist alone — creation is installation', () => {
  const m = boot()
  m.call('lay', { key: 'tools/greet', value: 'hi ${who}' })
  assert.equal(m.call('run', { at: 'tools/greet', args: { who: 'you' } }), 'hi you')
  // Nothing was imported, nothing deployed, and the kernel never learned
  // what a "greeting" is.
  assert.equal(WAIST.length, 5)
})

test('a composite tool is written in terms of the waist itself', () => {
  const m = boot()
  m.call('lay', { key: 'tools/greet', value: 'hi ${who}' })
  m.call('lay', {
    key: 'tools/announce',
    value: { steps: [{ op: 'run', args: { at: 'tools/greet', args: { who: '${who}' } } }, { op: 'say', args: { words: '${_}' } }] },
  })
  const seq = m.call('run', { at: 'tools/announce', args: { who: 'berry' } })
  assert.equal(m.call('read', { at: seq }), 'hi berry')
})

test('the kernel state is readonly to every holder', () => {
  const m = boot()
  m.call('say', { words: 'one' })
  assert.throws(() => {
    m.kernel.record[0].payload = 'tampered'
  }, TypeError)
  m.kernel.names.set('ghost', 0) // a copy — the kernel's own map is untouched
  assert.equal(m.kernel.names.has('ghost'), false)
})

test('the namespaces refuse to shadow each other, at the act', () => {
  const m = boot()
  m.call('lay', { key: 'thing', value: 'a cell' })
  assert.throws(() => m.call('name', { name: 'thing', at: 0 }), /live cell key/)
  m.call('say', { words: 'words' })
  m.call('name', { name: 'other', at: 0 })
  assert.throws(() => m.call('lay', { key: 'other', value: 'x' }), /durable name/)
})

test('an unknown syscall names the whole waist — the fault teaches the surface', () => {
  const m = boot()
  assert.throws(() => m.call('search', { q: 'x' }), /unknown syscall "search" — the waist is: say, name, lay, read, run/)
})

test('a read of nothing names what IS known — never a bare miss', () => {
  const m = boot()
  m.call('lay', { key: 'tools/a', value: 'x' })
  assert.throws(() => m.call('read', { at: 'ghost' }), /known: tools\/a/)
})
