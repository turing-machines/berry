import assert from 'node:assert/strict'
import { test } from 'node:test'

import { System } from './actor.js'
import { Supervisor } from './supervisor.js'

const counter = async (state, msg) => {
  if (msg === 'boom') throw new Error('handler exploded')
  return { ...state, n: state.n + 1, last: msg }
}

test('state is private; contact is only by message', async () => {
  const sys = new System()
  sys.spawn('a', counter, { n: 0 })
  sys.send('a', 'one')
  sys.send('a', 'two')
  await sys.settled()
  assert.equal(sys.actors.get('a').state.n, 2)
  assert.equal(sys.actors.get('a').state.last, 'two', 'a mailbox preserves order per sender')
})

test('the handler is never re-entered — no locks needed', async () => {
  const sys = new System()
  let inside = 0
  let overlapped = false
  sys.spawn('slow', async (s) => {
    inside++
    if (inside > 1) overlapped = true
    await new Promise((r) => setImmediate(r))
    inside--
    return s
  }, {})
  sys.send('slow', 1)
  sys.send('slow', 2)
  sys.send('slow', 3)
  await sys.settled()
  assert.equal(overlapped, false)
})

test('LET IT CRASH: a death is recorded, not swallowed', async () => {
  const sys = new System()
  sys.spawn('a', counter, { n: 0 })
  sys.send('a', 'boom')
  await sys.settled()
  assert.equal(sys.actors.get('a').alive, false)
  assert.deepEqual(sys.exits, [{ kind: 'exit', name: 'a', reason: 'handler exploded' }])
})

test('a send to the dead is undeliverable — and SAID so', async () => {
  const sys = new System()
  sys.spawn('a', counter, { n: 0 })
  sys.send('a', 'boom')
  await sys.settled()
  assert.equal(sys.send('a', 'hello', 'b'), false)
  assert.deepEqual(sys.exits.at(-1), { kind: 'undeliverable', to: 'a', from: 'b' })
})

test('one-for-one restarts only the dead child, from its BIRTH state', async () => {
  const sys = new System()
  const sup = new Supervisor(sys, { strategy: 'one-for-one' })
  sup.child('a', counter, { n: 0 })
  sup.child('b', counter, { n: 0 })
  sys.send('b', 'tick')
  await sys.settled()
  sys.send('a', 'boom')
  await sys.settled()
  assert.equal(sys.actors.get('a').alive, true, 'a was reborn')
  assert.equal(sys.actors.get('a').state.n, 0, 'a rebirth is not a resume of the corpse')
  assert.equal(sys.actors.get('b').state.n, 1, 'the sibling was untouched')
})

test('one-for-all restarts the siblings that share the invariant', async () => {
  const sys = new System()
  const sup = new Supervisor(sys, { strategy: 'one-for-all' })
  sup.child('a', counter, { n: 0 })
  sup.child('b', counter, { n: 0 })
  sys.send('b', 'tick')
  await sys.settled()
  sys.send('a', 'boom')
  await sys.settled()
  assert.equal(sys.actors.get('b').state.n, 0, 'the sibling was reborn too')
})

test('rest-for-one restarts the dead child and everyone started after it', async () => {
  const sys = new System()
  const sup = new Supervisor(sys, { strategy: 'rest-for-one' })
  sup.child('a', counter, { n: 0 })
  sup.child('b', counter, { n: 0 })
  sup.child('c', counter, { n: 0 })
  sys.send('a', 'tick')
  sys.send('c', 'tick')
  await sys.settled()
  sys.send('b', 'boom')
  await sys.settled()
  assert.equal(sys.actors.get('a').state.n, 1, 'started BEFORE the dead one — untouched')
  assert.equal(sys.actors.get('c').state.n, 0, 'started after — reborn')
})

test('RESTART INTENSITY: a permanent fault escalates instead of spinning', async () => {
  const sys = new System()
  const sup = new Supervisor(sys, { strategy: 'one-for-one', maxRestarts: 2, window: 100 })
  sup.child('a', counter, { n: 0 })
  for (let i = 0; i < 4; i++) {
    sys.send('a', 'boom')
    await sys.settled()
  }
  assert.ok(sup.escalated, 'the supervisor gave up instead of restarting forever')
  assert.equal(sup.escalated.name, 'a')
  assert.equal(sys.actors.get('a').alive, false, 'and the corpse stays a corpse — visibly')
})

test('an unknown strategy is refused at construction, naming the lawful set', () => {
  assert.throws(() => new Supervisor(new System(), { strategy: 'hope' }), /one of: one-for-one, one-for-all, rest-for-one/)
})
