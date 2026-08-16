import { test } from "node:test"
import assert from "node:assert/strict"
import { Pacer } from "../../server/display/pace.ts"

/**
 * The pacer kernel's laws (server/display/pace.ts — each one a
 * repaired live failure of the prior renderings), proven on a fake
 * clock: the continuous timeline, the bounded catch-up jump, the
 * learned reserve, and the honest per-item watermark `cut` answers.
 */

const RATE = 48000
const FRAME_MS = 20
const FRAME_BYTES = Math.round((RATE * FRAME_MS) / 1000) * 2

test("A STANDING LINE IS A CONTINUOUS STREAM: silence is data — the timestamp advances one frame per frame and the marker rides only the first", () => {
  const pacer = new Pacer({ rate: RATE, frameMs: FRAME_MS })
  const first = pacer.frames(0)
  assert.equal(first.length, 1)
  assert.equal(first[0]!.item, null, "an empty queue still puts a packet on the wire")
  assert.equal(first[0]!.marker, true, "the line's one marker")
  const second = pacer.frames(FRAME_MS)
  assert.equal(second[0]!.marker, false)
  assert.equal((second[0]!.ts - first[0]!.ts + 2 ** 32) % 2 ** 32, RATE / (1000 / FRAME_MS), "one frame of samples per frame of wall time")
})

test("DUE FRAMES CATCH UP, BOUNDED — and a longer stall is a hole in TIME: the timestamp jumps over it so speech never arrives stamped into the past", () => {
  const pacer = new Pacer({ rate: RATE, frameMs: FRAME_MS, catchup: 3 })
  pacer.frames(0)
  const burst = pacer.frames(2 * FRAME_MS)
  assert.equal(burst.length, 2, "a late ask answers what is due, bounded")
  const beforeJump = pacer.frames(3 * FRAME_MS)[0]!.ts
  const afterStall = pacer.frames(1000)[0]!.ts
  assert.ok(((afterStall - beforeJump + 2 ** 32) % 2 ** 32) > (3 * RATE * FRAME_MS) / 1000, "the stall's span was skipped, not replayed")
})

test("THE WATERMARK STAYS HONEST: delivered ms accrue per item as frames leave; cut drops the queued tail and answers what was paced", () => {
  const pacer = new Pacer({ rate: RATE, frameMs: FRAME_MS, prebufferFrames: 1 })
  pacer.push("t1", new Uint8Array(FRAME_BYTES * 4), 0)
  pacer.frames(0) // one frame paced
  pacer.frames(FRAME_MS) // two
  const delivered = pacer.cut("t1")
  assert.equal(delivered, 2 * FRAME_MS, "the answer is what actually left the wire")
  assert.equal(pacer.held, 0, "the unplayed tail died at the cut")
  const next = pacer.frames(2 * FRAME_MS)
  assert.equal(next[0]!.item, null, "after the cut the line carries silence, not the corpse")
})

test("THE RESERVE IS LEARNED: an underrun teaches the cushion one frame, bounded — a jittery line buys its own latency, a clean one never pays", () => {
  const pacer = new Pacer({ rate: RATE, frameMs: FRAME_MS, prebufferFrames: 1, reserveCeiling: 3 })
  assert.equal(pacer.reserve, 1)
  pacer.push("t1", new Uint8Array(FRAME_BYTES), 0)
  pacer.frames(0) // drains the single frame — the utterance is flowing
  pacer.frames(FRAME_MS) // dry mid-utterance: the underrun proper
  assert.equal(pacer.reserve, 2, "the line taught itself one more frame of cushion")
})
