import type {Json} from '../../machine/memory/value.ts'

export type Samples = {sampleRate: number; values: number[]}

// Inspect original Content segments independently of the live owner's counters.
export function retainedAudioInput(values: readonly Json[], read: (ref: string) => Json) {
  const refs = new Set<string>()
  for (const value of values as any[]) if (value?.events?.$ref && Object.hasOwn(value, 'audio')) {
    if (value.input?.$ref) refs.add(value.input.$ref)
    for (const segment of value.input_segments ?? []) refs.add(segment.$ref)
  }
  let frames = 0, samples = 0, omitted = 0, valid = true, first = Infinity, last = -1
  const sequences = new Set<number>()
  for (const ref of refs) for (const frame of JSON.parse(read(ref) as string)) {
    frames++; samples += frame.samples; sequences.add(frame.sequence)
    first = Math.min(first, frame.sequence); last = Math.max(last, frame.sequence)
    if (frame.submission === 'omitted-during-continuation') omitted++
    valid &&= Number.isSafeInteger(frame.sequence) && frame.sequence >= 0 && frame.track === 'audio'
      && frame.samples === 480 && frame.format?.encoding === 'pcm_s16le' && frame.format.sampleRate === 48000 && frame.format.channels === 1
      && typeof frame.data === 'string' && frame.data.length === 1280 && Buffer.from(frame.data, 'base64').length === 960
  }
  return {frames, samples, omitted, valid, contiguous: frames > 0 && sequences.size === frames && last - first + 1 === frames}
}
// Independent grading of retained decoded waveforms, not the subject's counters.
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

// A connection at startup alone does not establish a sustained external path.
export function sustainedRelay(network: {external: boolean; expectedAddress: string | null; protocol: string | null;
  errors: string[]; samples: {at: number; terminal: boolean; state: string; sent: number; received: number;
    candidate: {selected: boolean; local: string; remote: string; localAddress: string; remoteAddress: string; protocol: string} | null}[]}, milliseconds: number): boolean {
  if (!network.external) return true
  const samples = network.samples.filter(sample => !sample.terminal), first = samples[0], last = samples.at(-1)
  return !!first && !!last && network.errors.length === 0 && samples.length >= Math.max(1, Math.floor(milliseconds / 30000))
    && last.at - first.at >= milliseconds - 31000
    && samples.every((sample, index) => sample.state === 'connected' && sample.candidate?.selected === true && sample.candidate.local === 'relay'
      && sample.candidate.remote === 'relay' && sample.candidate.localAddress === network.expectedAddress
      && sample.candidate.remoteAddress === network.expectedAddress && sample.candidate.protocol === network.protocol
      && sample.sent > 0 && sample.received > 0 && (!index || sample.at - samples[index - 1]!.at <= 45000
        && sample.at > samples[index - 1]!.at && sample.sent > samples[index - 1]!.sent && sample.received > samples[index - 1]!.received))
}
