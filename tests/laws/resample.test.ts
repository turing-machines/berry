import { test } from "node:test"
import assert from "node:assert/strict"
import { resamplePcm16 } from "../../server/display/resample.ts"

/**
 * The one DSP leaf of the paced-media edge (server/display/resample.ts):
 * linear interpolation over PCM16-LE bytes. Unwitnessed, its
 * sign-extension and clamping arithmetic could rot silently under any
 * refactor — every other display seam carries a witness; this one now
 * does too.
 */

const pcm = (...samples: readonly number[]): Uint8Array => {
  const out = new Uint8Array(samples.length * 2)
  for (const [i, v] of samples.entries()) {
    const u = v < 0 ? v + 0x10000 : v
    out[2 * i] = u & 0xff
    out[2 * i + 1] = (u >> 8) & 0xff
  }
  return out
}

const samples = (bytes: Uint8Array): number[] => {
  const out: number[] = []
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const v = (bytes[i] as number) | ((bytes[i + 1] as number) << 8)
    out.push(v >= 0x8000 ? v - 0x10000 : v)
  }
  return out
}

test("equal rates and sub-sample inputs pass through untouched — the identity is free", () => {
  const input = pcm(1, -1, 32767, -32768)
  assert.equal(resamplePcm16(input, 48000, 48000), input)
  const tiny = new Uint8Array([7])
  assert.equal(resamplePcm16(tiny, 8000, 48000), tiny, "less than one sample cannot resample — passed through, never a throw")
})

test("upsampling interpolates linearly and the last sample extends — no read past the buffer", () => {
  assert.deepEqual(samples(resamplePcm16(pcm(0, 1000), 8000, 16000)), [0, 500, 1000, 1000])
})

test("downsampling keeps the timeline: every second sample at half rate", () => {
  assert.deepEqual(samples(resamplePcm16(pcm(0, 100, 200, 300), 16000, 8000)), [0, 200])
})

test("negative samples SIGN-EXTEND through the byte reads — an unsigned read once made silence into a click storm", () => {
  assert.deepEqual(samples(resamplePcm16(pcm(-1000, -2000), 8000, 16000)), [-1000, -1500, -2000, -2000])
  assert.deepEqual(samples(resamplePcm16(pcm(-32768, 32767), 8000, 16000)), [-32768, 0, 32767, 32767], "the extremes survive the round trip clamped, never wrapped")
})
