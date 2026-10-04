// Transcription is an audio operation. It does not require a chat context,
// token vocabulary, model-directed Tool loop or classification output grammar.
export type Transcript = Readonly<{model: string; revision: string; samples: number; text: string}>
export interface Transcription {
  readonly version: string
  transcribe(pcm16: string, signal: AbortSignal): Promise<Transcript>
}
