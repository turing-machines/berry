export type Samples = {sampleRate: number; values: number[]}

export function frequency(sample: Samples) {
  const values = sample.values, mean = values.reduce((a, b) => a + b, 0) / values.length
  let energy = 0, crossings = 0
  for (let i = 1; i < values.length; i++) {
    energy += (values[i]! - mean) ** 2
    if (values[i - 1]! < mean && values[i]! >= mean) crossings++
  }
  // Codec transients and playout adjustments add zero crossings. Find the
  // strongest tone over the entire speech-band test range, not just near the
  // expected frequency, and require a substantial coherent energy fraction.
  const windowed = values.map((value, index) => (value - mean) * (0.5 - 0.5 * Math.cos(2 * Math.PI * index / (values.length - 1))))
  let peak = 0, hz = 0
  for (let candidate = 80; candidate <= 2000; candidate += 5) {
    const coefficient = 2 * Math.cos(2 * Math.PI * candidate / sample.sampleRate)
    let previous = 0, before = 0
    for (const value of windowed) {const next = value + coefficient * previous - before; before = previous; previous = next}
    const power = previous * previous + before * before - coefficient * previous * before
    if (power > peak) {peak = power; hz = candidate}
  }
  const rms = Math.sqrt(energy / values.length), amplitude = 4 * Math.sqrt(peak) / (values.length - 1)
  return {hz, rms, coherentEnergy: rms ? amplitude ** 2 / (2 * rms ** 2) : 0, zeroCrossingHz: crossings * sample.sampleRate / values.length}
}
