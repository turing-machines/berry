/** Acoustic evidence, never account identity or permission to act. Offsets are
 * half-open sample ranges in the supplied mono 16 kHz PCM, including silence. */
export type AcousticObservation = Readonly<{
  model: string
  samples: number
  speech: readonly Readonly<{ start: number; end: number }>[]
  speakers: readonly Readonly<{ start: number; end: number; vector: readonly number[] }>[]
}>

export interface AcousticFeatures {
  extract(pcm16: Uint8Array, signal?: AbortSignal): Promise<AcousticObservation>
}
