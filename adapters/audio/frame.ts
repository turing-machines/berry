// Sequence and position identify samples within a single negotiated format epoch.
export type AudioFrame = Readonly<{
  track: 'audio'
  sequence: number
  epoch: number
  position: number
  receivedAt: number
  format: Readonly<{encoding: 'pcm_s16le'; sampleRate: number; channels: number}>
  samples: Int16Array
}>

export type CapturedAudio = Readonly<{frames: readonly AudioFrame[]; complete: boolean; reason: string | null}>
