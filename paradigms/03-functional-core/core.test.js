import assert from 'node:assert/strict'
import { test } from 'node:test'

import { decide, initial, replay } from './core.js'
import { Shell } from './shell.js'

// A decision table. No mocks, no fakes, no async — this is the payoff.
const TABLE = [
  {
    name: 'an ask describes a model step, it does not take one',
    state: initial,
    event: { kind: 'ask', words: 'hello' },
    phase: 'waiting',
    effects: [{ kind: 'model.step', words: 'hello', tools: [] }],
  },
  {
    name: 'a second ask while one is in flight is refused, with no effect',
    state: { ...initial, phase: 'waiting' },
    event: { kind: 'ask', words: 'again' },
    phase: 'waiting',
    effects: [],
  },
  {
    name: 'a call on a tool nobody holds becomes a fault EFFECT, never a throw',
    state: { ...initial, phase: 'waiting' },
    event: { kind: 'model.replied', text: 'ok', calls: [{ id: 'c1', tool: 'ghost', args: {} }] },
    phase: 'done',
    effects: [{ kind: 'fault', id: 'c1', text: 'no tool named "ghost" — held: (none)' }],
  },
  {
    name: 'a stale reply lands nothing',
    state: { ...initial, phase: 'idle' },
    event: { kind: 'model.replied', text: 'late', calls: [] },
    phase: 'idle',
    effects: [],
  },
  {
    name: 'an unknown event is total — recorded, never fatal',
    state: initial,
    event: { kind: 'meteor' },
    phase: 'idle',
    effects: [],
  },
]

for (const row of TABLE)
  test(row.name, () => {
    const { state, effects } = decide(row.state, row.event)
    assert.equal(state.phase, row.phase)
    assert.deepEqual(effects, row.effects)
  })

test('the core never mutates the state it was given', () => {
  const before = JSON.stringify(initial)
  decide(initial, { kind: 'ask', words: 'x' })
  assert.equal(JSON.stringify(initial), before)
})

test('replay of the same events yields the same state — the definition of pure', () => {
  const events = [
    { kind: 'equip', name: 'echo', value: { v: 1 } },
    { kind: 'ask', words: 'hi' },
    { kind: 'model.replied', text: 'ok', calls: [] },
  ]
  assert.deepEqual(replay(events), replay(events))
  assert.equal(replay(events).phase, 'done')
})

test('the shell performs, and folds the outcome back as an event', async () => {
  const shell = new Shell({
    model: { step: async (words) => ({ text: `heard: ${words}`, calls: [{ id: 'c1', tool: 'echo', args: { v: 1 } }] }) },
    run: async (tool, args) => `${tool}:${args.v}`,
  })
  await shell.send({ kind: 'equip', name: 'echo', value: {} })
  await shell.send({ kind: 'ask', words: 'go' })
  assert.equal(shell.state.phase, 'done')
  assert.ok(shell.state.log.includes('c1 → echo:1'))
  // And the whole run replays through the pure core alone.
  assert.deepEqual(replay(shell.events).log, shell.state.log)
})
