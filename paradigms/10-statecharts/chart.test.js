import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Chart, LINE } from './chart.js'

const live = () => {
  const c = new Chart(LINE)
  c.send('spawn')
  c.state = 'waiting'
  return c
}

test('THE RULE: an undrawn event is a fault that names the lawful set', () => {
  const c = new Chart(LINE)
  assert.throws(() => c.send('mail'), /"mail" is not drawn in state "unborn" — lawful here: spawn/)
})

test('a transition drawn on the parent applies to every child — one arrow, not ten', () => {
  const c = live()
  c.send('mail')
  assert.equal(c.state, 'stepping')
  c.send('call')
  assert.equal(c.state, 'syncing')
  // `kill` is drawn once, on `live`, and reaches from any nested state.
  c.send('kill')
  assert.equal(c.state, 'closing')
})

test('closing is a REAL state with its own rule, not a flag on closed', () => {
  const c = live()
  c.send('kill')
  assert.throws(() => c.send('mail'), /not drawn in state "closing"/)
  c.send('mailboxDrained')
  assert.equal(c.state, 'closed')
})

test('orthogonal regions advance independently — no state multiplication', () => {
  const c = live()
  c.send('obligation.spawned')
  assert.deepEqual(c.snapshot(), { state: 'waiting', regions: { obligation: 'leashed' } })
  c.send('mail')
  assert.deepEqual(c.snapshot(), { state: 'stepping', regions: { obligation: 'leashed' } })
  c.send('obligation.exit')
  assert.equal(c.snapshot().regions.obligation, 'free', 'the work region never had to know')
})

test('a guard refuses a drawn transition without inventing a state', () => {
  const gated = {
    id: 'g',
    initial: 'idle',
    states: {
      idle: { id: 'idle', on: { go: { to: 'running', guard: (p) => p?.budget > 0 } } },
      running: { id: 'running' },
    },
  }
  const c = new Chart(gated)
  assert.throws(() => c.send('go', { budget: 0 }), /not drawn/)
  c.send('go', { budget: 5 })
  assert.equal(c.state, 'running')
})

test('the chart records its own history — a reviewable trace, for free', () => {
  const c = live()
  c.send('mail')
  c.send('call')
  c.send('returned')
  c.send('drained')
  assert.deepEqual(c.log.slice(1), [
    'waiting -mail-> stepping',
    'stepping -call-> syncing',
    'syncing -returned-> stepping',
    'stepping -drained-> waiting',
  ])
})

test('entry and exit actions fire along the whole path', () => {
  const seen = []
  const def = {
    id: 'r',
    initial: 'a',
    states: {
      a: { id: 'a', on: { go: 'b' }, exit: () => seen.push('exit a') },
      b: { id: 'b', entry: () => seen.push('enter b') },
    },
    entry: () => seen.push('enter root'),
  }
  const c = new Chart(def)
  c.send('go')
  assert.deepEqual(seen, ['exit a', 'enter root', 'enter b'])
})
