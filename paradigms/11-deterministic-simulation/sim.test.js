import assert from 'node:assert/strict'
import { test } from 'node:test'

import { flakyPeripheral, rng, Sim } from './sim.js'

/**
 * A toy line manager with a deliberate bug: when a spawn's exit is
 * DELAYED past a kill, the leash is dropped twice and the register goes
 * negative. No scripted test finds it, because a scripted test picks the
 * ordering the author had in mind.
 */
const machine = (sim) => {
  const state = { leashes: 0, lines: new Map(), delivered: [] }
  return {
    state,
    spawn(name, exitAfter) {
      state.leashes++
      state.lines.set(name, 'live')
      sim.at(exitAfter, () => {
        // THE BUG: the exit does not check whether the line is still live.
        state.leashes--
        state.delivered.push(name)
        state.lines.delete(name)
      }, `exit ${name}`)
    },
    kill(name) {
      if (state.lines.get(name) !== 'live') return
      state.leashes--
      state.lines.set(name, 'closed')
    },
  }
}

test('SAME SEED, SAME HISTORY — the contract the whole technique rests on', () => {
  const build = (seed) => {
    const sim = new Sim(seed)
    const m = machine(sim)
    for (let i = 0; i < 5; i++) m.spawn(`line${i}`, Math.floor(sim.random() * 10))
    sim.run()
    return sim.history
  }
  assert.deepEqual(build(42), build(42))
  assert.notDeepEqual(build(42), build(43), 'and a different seed explores a different world')
})

test('the PRNG is a pure function of its seed', () => {
  const a = rng(7)
  const b = rng(7)
  assert.deepEqual([a(), a(), a()], [b(), b(), b()])
})

test('an invariant finds the bug no scripted test would reach', () => {
  // Search the seed space. Each run is a different interleaving; the
  // invariant is the same one sentence.
  let found = null
  for (let seed = 1; seed <= 200 && !found; seed++) {
    const sim = new Sim(seed)
    const m = machine(sim)
    sim.invariant('the leash count is never negative', (s) => m.state.leashes >= 0)
    m.spawn('a', 5)
    sim.at(1, () => m.kill('a'), 'kill a')
    try {
      sim.run()
    } catch (e) {
      found = { seed, message: e.message }
    }
  }
  assert.ok(found, 'the search must find the double-drop')
  assert.match(found.message, /INVARIANT BROKEN/)
  assert.match(found.message, /history:/, 'a failure carries the seed AND the history that produced it')
})

test('the failure REPLAYS exactly from its seed', () => {
  const replay = (seed) => {
    const sim = new Sim(seed)
    const m = machine(sim)
    sim.invariant('leashes >= 0', () => m.state.leashes >= 0)
    m.spawn('a', 5)
    sim.at(1, () => m.kill('a'), 'kill a')
    try {
      sim.run()
      return null
    } catch (e) {
      return e.message
    }
  }
  assert.equal(replay(1), replay(1), 'identical failure, identical text — a debugger can be attached')
})

test('time is virtual: a ten-hour scenario runs in microseconds', () => {
  const sim = new Sim(1)
  const HOUR = 3600_000
  let ticks = 0
  for (let i = 1; i <= 10; i++) sim.at(i * HOUR, () => ticks++, `hour ${i}`)
  sim.run()
  assert.equal(ticks, 10)
  assert.equal(sim.now, 10 * HOUR, 'ten simulated hours, and nothing ever slept')
})

test('fault injection: partial writes are a first-class scenario', async () => {
  const sim = new Sim(3)
  const p = flakyPeripheral(sim, { maxDelay: 3, files: {} })
  const write = p.store('out.txt', 'a'.repeat(100))
  sim.run()
  const n = await write
  assert.ok(n === 100 || n === 50, 'a write either lands whole or lands short — and the test SEES the short one')
})

test('a failing peripheral is an ordinary outcome, not an exception to the harness', async () => {
  const sim = new Sim(9)
  const p = flakyPeripheral(sim, { failRate: 1 })
  const load = p.load('a.txt').then(
    () => 'resolved',
    (e) => e.message,
  )
  sim.run()
  assert.match(await load, /peripheral failed reading a\.txt/)
})
