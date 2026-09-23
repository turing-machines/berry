/** Sound for a voice profile, as the acoustic worker hears it: mono 16 kHz PCM16. What a microphone or a file
 * gives is brought to that shape here, once, before it leaves the client. */
export const SPEECH_RATE = 16_000

/** Mono samples at one rate become samples at another: a box average when going down (no aliasing of the
 * voice's band), linear interpolation when going up. Enough for speaker features, which the worker computes
 * from 16 kHz frames anyway. */
export function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return samples
  const length = Math.floor(samples.length * to / from)
  const out = new Float32Array(length)
  const step = from / to
  if (step > 1) {
    for (let i = 0; i < length; i++) {
      const begin = Math.floor(i * step), end = Math.min(samples.length, Math.max(begin + 1, Math.floor((i + 1) * step)))
      let sum = 0
      for (let at = begin; at < end; at++) sum += samples[at]!
      out[i] = sum / (end - begin)
    }
  } else {
    for (let i = 0; i < length; i++) {
      const at = i * step, k = Math.floor(at), t = at - k
      const a = samples[k] ?? 0, b = samples[k + 1] ?? a
      out[i] = a + (b - a) * t
    }
  }
  return out
}

export function pcm16FromFloat(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2)
  const view = new DataView(out.buffer)
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]!))
    view.setInt16(i * 2, Math.round(value < 0 ? value * 32768 : value * 32767), true)
  }
  return out
}

export function concatFloat(chunks: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  let at = 0
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length }
  return out
}

/** The root mean square of a frame: the level a meter shows. */
export const level = (samples: Float32Array): number => {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!
  return Math.sqrt(sum / samples.length)
}

/** Interleaved samples of any channel count as mono: the channels averaged. */
export function monoOf(samples: Float32Array, channels: number): Float32Array {
  if (channels <= 1) return samples
  const mono = new Float32Array(Math.floor(samples.length / channels))
  for (let frame = 0; frame < mono.length; frame++) {
    let sum = 0
    for (let channel = 0; channel < channels; channel++) sum += samples[frame * channels + channel]!
    mono[frame] = sum / channels
  }
  return mono
}

export function base64Of(bytes: Uint8Array): string {
  let binary = ""
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(at, at + 0x8000) as unknown as number[])
  return btoa(binary)
}
