import { test } from "node:test"
import assert from "node:assert/strict"
import { activityLabel, pulseOf } from "../../clients/glass/src/pulse.ts"
import type { Activity } from "../../server/wire.ts"

/** §10.7 on the glass: the sign of life is ONE derivation from the
 * machine's own registers — pure, witnessed without a browser. */

const idle: Activity = { busy: false, phase: "idle", text: "", reasoningTokens: 0, callTokens: 0, usage: null, fault: null, retryDelayMs: null }
const stalledFault = { code: "model_stalled", detail: null }

test("§10.7 the pill states the machine's actual state — a stall speaks even over a queued count, and nothing spins on a dead head", () => {
  // a pill once read `working` from a bare queue count and buried the
  // stall the register was stating — the user watched a spinner forever
  assert.deepEqual(pulseOf({ online: true, closed: false, activity: { ...idle, fault: stalledFault }, queued: 1 }), { pill: "stalled", spins: false })
  assert.deepEqual(pulseOf({ online: true, closed: false, activity: idle, queued: 0 }), { pill: "resting", spins: false })
  // a served queue on a live head IS work coming — it spins
  assert.deepEqual(pulseOf({ online: true, closed: false, activity: idle, queued: 2 }), { pill: "working", spins: true })
  // a busy register works, whatever else stands
  assert.deepEqual(pulseOf({ online: true, closed: false, activity: { ...idle, busy: true, phase: "generating" }, queued: 0 }), { pill: "working", spins: true })
  assert.deepEqual(pulseOf({ online: false, closed: false, activity: idle, queued: 3 }), { pill: "offline", spins: false })
  assert.deepEqual(pulseOf({ online: true, closed: true, activity: idle, queued: 1 }), { pill: "resting", spins: false })
})

test("§10.7 the label mirrors the register's phase; a not-yet-busy head states the served debt, never an invented 'sending'", () => {
  assert.equal(activityLabel({ ...idle, busy: true, phase: "reasoning", reasoningTokens: 1500 }), "reasoning · ~1.5k tok")
  assert.equal(activityLabel({ ...idle, busy: true, phase: "generating" }), "generating")
  assert.equal(activityLabel({ ...idle, busy: true, phase: "generating", callTokens: 42 }), "writing a call · ~42 tok")
  assert.equal(
    activityLabel({ ...idle, busy: true, phase: "retrying", fault: { code: "model_timeout", detail: null }, retryDelayMs: 4000 }),
    "retrying · model_timeout · next try in 4s",
  )
  assert.equal(activityLabel({ ...idle, fault: stalledFault }, 1), "stalled · model_stalled · queued 1")
  // the queue is the machine's word — the label names it as such
  assert.equal(activityLabel(idle, 2), "queued · 2")
})
