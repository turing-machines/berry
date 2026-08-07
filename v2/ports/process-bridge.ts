import type { Bytes, JsonValue } from '../core/codec.ts'
import type { ProcessEvent } from './computer.ts'

export type ByteEvent = Extract<ProcessEvent, Readonly<{ kind: 'stdout' | 'stderr' }>>

export type ProcessFrame = Readonly<{
  stream: 'stdout' | 'stderr'
  part:
    | Readonly<{ kind: 'text'; text: string }>
    | Readonly<{ kind: 'json'; value: JsonValue }>
    | Readonly<{ kind: 'bytes'; bytes: Bytes }>
}>

export interface ProcessBridge {
  accept(event: ByteEvent): readonly ProcessFrame[]
  finish(): readonly ProcessFrame[]
}
