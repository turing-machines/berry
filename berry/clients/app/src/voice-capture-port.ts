export type VoiceCaptureOptions = Readonly<{
  /** At most this long; the signal ends the capture early with what was heard, the person's own stop. */
  seconds: number
  signal: AbortSignal
  onLevel?(level: number, elapsedMs: number): void
}>

/** The microphone for a voice profile: mono 16 kHz PCM16 of what the person said, up to the bound. */
export type VoiceCapture = (options: VoiceCaptureOptions) => Promise<Uint8Array>
