import { copyBytes, isJson, json, parseJson, type Bytes, type JsonValue } from '../core/codec.ts'
import { invariant } from '../core/fault.ts'
import type { MessagePart } from '../core/message.ts'
import type { LlmEvent } from './types.ts'

export type DecodedCall = Readonly<{
  name: string
  input: JsonValue
}>

export type LlmOutput = Readonly<{
  parts: readonly OutputPart[]
  calls: readonly DecodedCall[]
}>

export type GeneratedMedia = Readonly<{
  kind: 'media'
  mediaType: string
  bytes: Bytes
}>

export type OutputPart = MessagePart | GeneratedMedia

type PendingCall = {
  name: string
  input: string
  ended: boolean
}

export async function decode(events: AsyncIterable<LlmEvent>): Promise<LlmOutput> {
  const parts: OutputPart[] = []
  const calls: DecodedCall[] = []
  const pending = new Map<string, PendingCall>()
  const order: string[] = []
  let text = ''

  const flushText = (): void => {
    if (text.length === 0) return
    parts.push(Object.freeze({ kind: 'text', text }))
    text = ''
  }

  for await (const event of events) {
    if (event.kind === 'text') {
      text += event.text
      continue
    }
    flushText()
    if (event.kind === 'part') {
      parts.push(event.part)
      continue
    }
    if (event.kind === 'media') {
      invariant(event.mediaType.length > 0 && event.bytes.byteLength > 0, 'invalid_generated_media')
      parts.push(Object.freeze({ kind: 'media', mediaType: event.mediaType, bytes: copyBytes(event.bytes) }))
      continue
    }
    if (event.kind === 'tool_start') {
      invariant(!pending.has(event.id), 'duplicate_provider_call_id')
      pending.set(event.id, { name: event.name, input: '', ended: false })
      order.push(event.id)
      continue
    }
    const call = pending.get(event.id)
    invariant(call !== undefined, 'unknown_provider_call_id')
    if (event.kind === 'tool_input') {
      invariant(!call.ended, 'tool_input_after_end')
      call.input += event.fragment
    } else {
      invariant(!call.ended, 'duplicate_tool_end')
      call.ended = true
    }
  }
  flushText()

  for (const id of order) {
    const call = pending.get(id)!
    invariant(call.ended, 'unterminated_tool_call')
    const input = call.input.length === 0 ? {} : parseJson(call.input)
    invariant(isJson(input), 'invalid_tool_input')
    calls.push(Object.freeze({ name: call.name, input: json(input) }))
  }
  return Object.freeze({ parts: Object.freeze(parts), calls: Object.freeze(calls) })
}
