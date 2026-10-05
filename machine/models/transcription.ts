import type {Tool} from '../control/tool.ts'
import type {Json} from '../memory/value.ts'

// This finite operation accepts a retained segment, not a chat context or a
// capture session. Input format and capacity come from the selected operation.
export type TranscriptionInput = Readonly<{pcm16: string}>
export type Transcript = Readonly<{model: string; revision: string; samples: number; text: string; usage: Json}>
export interface Transcription extends Tool {
  readonly admission?: Json | undefined
  prepare(input: TranscriptionInput, settings: Readonly<Record<string, Json>>): Json
}
