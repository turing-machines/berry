import type { ProcessId } from '../core/block.ts'
import type { Bytes } from '../core/codec.ts'

export type ProcessEvent =
  | Readonly<{ kind: 'stdout'; bytes: Bytes }>
  | Readonly<{ kind: 'stderr'; bytes: Bytes }>
  | Readonly<{ kind: 'exit'; code: number | null; signal: string | null }>

export interface Computer {
  exec(
    id: ProcessId,
    program: Bytes,
    args: readonly string[],
    signal: AbortSignal,
  ): Promise<Process>
}

export interface Process {
  writeStdin(bytes: Bytes, signal: AbortSignal): Promise<number>
  closeStdin(): Promise<void>
  events(signal: AbortSignal): AsyncIterable<ProcessEvent>
  stop(): Promise<void>
}
