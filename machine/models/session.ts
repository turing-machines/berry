import {utf8Length} from '../../utils/utf8.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {encode, immutable, type Json} from '../memory/value.ts'
import type {ToolResult} from '../control/tool.ts'
import type {ToolDefinition} from '../control/tool-definition.ts'
import type {MessageSource} from '../ports/port.ts'
import type {AudioFrame, CapturedAudio} from '../audio-attachment.ts'

export type ModelSessionInput = Readonly<{instructions: string; tools: readonly ToolDefinition[]}>
export type ModelSessionCommand = Readonly<{type: 'respond'; input: string}>
  | Readonly<{type: 'respond'; audio: Readonly<{call: string; milliseconds: number}>}>
  | Readonly<{type: 'respond'; results: readonly Readonly<{id: string; output: Json}>[]}>
export type ListenCommand = Readonly<{type: 'listen'; audio: Readonly<{call: string; milliseconds: number}>}>
export type ModelSessionEvent = Readonly<{type: 'response'; turn: number; complete: boolean; result: ToolResult}>
  | Readonly<{type: 'interrupted'; turn: number; observation: Json}>
  | Readonly<{type: 'tool_call_cancelled'; ids: readonly string[]; observation: Json}>
  | Readonly<{type: 'tool_results'; accepted: readonly string[]; cancelled: readonly string[]}>
  | Readonly<{type: 'connection'; phase: 'continuing' | 'continued'; continuation: number; observation: Json}>
export type ModelSessionExchange = Readonly<{
  authorize(): Promise<void>
  receive(signal: AbortSignal): Promise<ModelSessionCommand | ListenCommand | Readonly<{type: 'close'}>>
  emit(event: ModelSessionEvent): Promise<boolean>
}>
export type ResponseScope = Readonly<{session: string; message: string; source: Extract<MessageSource, {call: string}>}>
// The provider receives only the admitted media operations, never transport
// lookup, signaling or permission to open another source.
export type ModelSessionAudio = Readonly<{
  capture(consume: (frame: AudioFrame) => Promise<void>, signal: AbortSignal, retainFrames?: boolean): Promise<CapturedAudio>
  write(samples: Int16Array): void
  flush(): void
  // Join already queued local output after provider termination. This neither
  // admits new inference nor establishes that the remote participant heard it.
  finish?(signal: AbortSignal): Promise<Json>
  interrupt(): Promise<Json>
  failed: Promise<void>
}>

// Bounded semantic responses and interruption observations cross the Port.
// A provider owns context and protocol state, and never executes local tools.
export interface ModelSession {
  readonly ready: Json
  readonly closed: Promise<void>
  respond(command: ModelSessionCommand, signal: AbortSignal, audio?: CapturedAudio, stream?: ModelSessionAudio): Promise<ToolResult>
  listen?(signal: AbortSignal, audio: ModelSessionAudio, exchange: ModelSessionExchange): Promise<ToolResult>
  // Original retained 24 kHz mono PCM for the most recently completed batch.
  // Taking it consumes the transient delivery buffer, not its Content artifact.
  takeAudio?(): Int16Array | undefined
  close(): Promise<Json>
}

export function readModelSessionCommand(value: unknown): ModelSessionCommand | ListenCommand | Readonly<{type: 'close'}> {
  if (utf8Length(encode(value)) > 65536) throw new Error('Session command exceeds 65536 bytes')
  if (isObject(value) && hasKeys(value, ['type']) && value.type === 'close') return {type: 'close'}
  if (isObject(value) && value.type === 'listen' && hasKeys(value, ['type', 'audio']) && isObject(value.audio)
    && hasKeys(value.audio, ['call', 'milliseconds']) && typeof value.audio.call === 'string' && value.audio.call.length > 0 && value.audio.call.length <= 256
    && Number.isSafeInteger(value.audio.milliseconds) && Number(value.audio.milliseconds) >= 10 && Number(value.audio.milliseconds) <= 1800000
    && Number(value.audio.milliseconds) % 10 === 0) return immutable(value) as ListenCommand
  if (!isObject(value) || value.type !== 'respond') throw new Error('Session command requires respond, bounded listen or close')
  if (hasKeys(value, ['type', 'input']) && typeof value.input === 'string' && value.input.length > 0) return immutable(value) as ModelSessionCommand
  if (hasKeys(value, ['type', 'audio']) && isObject(value.audio) && hasKeys(value.audio, ['call', 'milliseconds'])
    && typeof value.audio.call === 'string' && value.audio.call.length > 0 && value.audio.call.length <= 256
    && Number.isSafeInteger(value.audio.milliseconds) && Number(value.audio.milliseconds) >= 10 && Number(value.audio.milliseconds) <= 5000
    && Number(value.audio.milliseconds) % 10 === 0) return immutable(value) as ModelSessionCommand
  if (hasKeys(value, ['type', 'results']) && Array.isArray(value.results) && value.results.length > 0 && value.results.length <= 16
    && value.results.every(result => isObject(result) && hasKeys(result, ['id', 'output']) && typeof result.id === 'string' && result.id.length > 0 && result.id.length <= 256)
    && new Set(value.results.map(result => result.id)).size === value.results.length) return immutable(value) as ModelSessionCommand
  throw new Error('Respond requires text, a bounded owned audio call, or distinct complete tool results; choose exactly one')
}
