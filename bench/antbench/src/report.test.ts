import assert from 'node:assert/strict'
import test from 'node:test'
import {judge, markdown, type Evidence} from './report.ts'

const started = Date.parse('2026-01-01T00:00:00.000Z')
const result = {done: true, success: true, verified: true, ticks: 6000, run_id: 'run', n_ants: 2, clock_started_utc: '2026-01-01T00:00:00.000+00:00',
  deadline_readied_seats: [], commands_applied: [12, 7], last_command_tick: [5990, 5000]}
const seat = {exit: 0, outcome: 'completed', startedAt: started - 60_000, endedAt: started + 700_000, rounds: []}
const sound: Evidence = {result, replay: {verified: true, success: true, ticks: 6000, runId: 'run', expectedConfig: true},
  seats: [seat, seat], loopUntil: started + 6_300_000, minimumSimSpeed: 0.999, refusedRoutes: {}}

test('a score is reported as the harness\'s own only when the replay, the config and every seat support it', () => {
  assert.deepEqual([judge(sound).validity, judge(sound).success, judge(sound).gameSeconds], ['valid', true, 600])

  // A win the independent replay cannot reproduce is not a result.
  const unverified = judge({...sound, replay: {...sound.replay, ticks: 5999}})
  assert.deepEqual([unverified.validity, unverified.success], ['invalid', false])
  assert.equal(judge({...sound, replay: {...sound.replay, expectedConfig: false}}).validity, 'invalid')
  assert.equal(judge({...sound, result: null}).validity, 'invalid')

  // A seat that left before the game ended, never played or was readied by the world is named.
  const early = judge({...sound, seats: [seat, {...seat, endedAt: started + 100_000}]})
  assert.deepEqual([early.validity, early.success, early.seats[1]!.stoppedEarly], ['degraded', true, true])
  assert.match(early.degraded.join(' '), /Seat 1: its session ended 500 s before the game did/)
  const idle = judge({...sound, result: {...result, commands_applied: [12, 0], deadline_readied_seats: [1]}})
  assert.match(idle.degraded.join(' '), /Seat 1: the world readied it at the deadline\. Seat 1: it applied no command/)

  // After the loop window a session may end although the game goes on.
  assert.equal(judge({...sound, loopUntil: started + 50_000, seats: [seat, {...seat, endedAt: started + 100_000}]}).validity, 'valid')
  assert.equal(judge({...sound, minimumSimSpeed: 0.9}).validity, 'degraded')
  assert.match(judge({...sound, refusedRoutes: {'GET /v1/result': 3}}).notes[0]!, /GET \/v1\/result ×3/)
})

test('a report states how far the load came and that the game was capped', () => {
  const text = markdown({...judge(sound), progress: {wayToGoal: 0.5805, gates: 1, gatesTotal: 2}}, {task: 'gates', gameSeconds: 1800})
  assert.match(text, /covered 58\.1% of the way to its goal and cleared 1 of 2 gates/)
  assert.match(text, /game capped at 1800 s/)
  assert.doesNotMatch(markdown(judge(sound), {task: 'gates'}), /Progress|capped/)
})


test('a learning seat rewards taking hold of the load and moving it onto new ground', async () => {
  const {reward, situation} = await import('../agent/reflex.mjs')
  const held = {attached: true, speed: 0.2, time: 10, far: 2}
  assert.equal(reward(held, {...held, time: 11, far: 2.2}, 2), 2.02)
  assert.equal(reward(held, {...held, time: 11, far: 1.9}, 2), 0.02)
  assert.equal(reward({...held, attached: false}, {...held, time: 11, far: 3}, 2), 1)
  // Letting go and taking hold again at once earns nothing.
  assert.equal(reward({...held, attached: false}, {...held, time: 11}, 2, 5), 0)
  assert.equal(reward(held, {...held, attached: false, time: 11}, 2), 0)
  // A long pause between two readings is credited as three seconds at most.
  assert.equal(reward(held, {...held, time: 40}, 2), 0.06)
  const around = [['load', 0.2], null, null, null, null, null, ['wall', 0.5], null]
  assert.equal(situation({attached: false, lifting: 5, around}), 'load forward, four or more ants lifting nearby, wall right')
  assert.equal(situation({attached: true, lifting: 0, around: around.map(() => null)}), 'holding the load, no ant lifting nearby, no wall close')
})
