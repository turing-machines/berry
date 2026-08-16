/**
 * Linear PCM16 resampling — the one DSP leaf of the paced-media edge
 * (harvested from the proven prior rendering). WebRTC audio is 48 kHz;
 * a streaming model's planes run at their own rates — the bridge is
 * linear interpolation over PCM16-LE bytes, alignment-safe (bytes read
 * by hand, so an odd-offset frame never throws). A polyphase filter is
 * a later refinement on evidence.
 */
export const resamplePcm16 = (input: Uint8Array, fromRate: number, toRate: number): Uint8Array => {
  if (fromRate === toRate || input.length < 2) return input
  const n = input.length >> 1 // PCM16 sample count
  const sample = (k: number): number => {
    const v = (input[2 * k] as number) | ((input[2 * k + 1] as number) << 8)
    return v >= 0x8000 ? v - 0x10000 : v // sign-extend LE int16
  }
  const ratio = toRate / fromRate
  const outLen = Math.max(0, Math.floor(n * ratio))
  const out = new Uint8Array(outLen * 2)
  for (let i = 0; i < outLen; i++) {
    const srcPos = i / ratio
    const j = Math.floor(srcPos)
    const frac = srcPos - j
    const a = sample(j)
    const b = j + 1 < n ? sample(j + 1) : a
    let v = Math.round(a + (b - a) * frac)
    v = v > 32767 ? 32767 : v < -32768 ? -32768 : v
    const u = v < 0 ? v + 0x10000 : v
    out[2 * i] = u & 0xff
    out[2 * i + 1] = (u >> 8) & 0xff
  }
  return out
}
