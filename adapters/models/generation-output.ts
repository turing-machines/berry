import type {Contract, Schema} from '../../runtime/linking/contract.ts'
import {invalidOutputSchema} from '../../runtime/models/generation-result.ts'
import {capture, type Value} from '../../runtime/memory/value.ts'
import {hasKeys} from '../../utils/object.ts'
import {GenerationResponseError} from './generation-response-error.ts'
import {readJsonText, readObjectEnvelope} from '../../utils/json-text.ts'

// Publish completed streamed text once to the durable output port. Splits only
// if the JSON-encoded reply exceeds the single-message value bound.
export async function publishStreamText(write: (value: Value) => Promise<void>, valueBytes: number, text: string): Promise<void> {
  if (!text) return
  const limit = Math.max(64, valueBytes - 64)
  if (Buffer.byteLength(JSON.stringify(text)) <= limit) {
    await write(text)
    return
  }
  const step = Math.max(16, Math.floor(limit / 6))
  for (let offset = 0; offset < text.length;) {
    let end = Math.min(text.length, offset + step)
    if (end < text.length) {
      const code = text.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) end--
    }
    if (end <= offset) end = Math.min(text.length, offset + 2)
    await write(text.slice(offset, end))
    offset = end
  }
}

// Ordinary prose can require a nonempty answer while still using native tool
// proposals. More specific constraints must reach the provider in its schema.
export function structuredOutput(schema: Schema): boolean {
  const keys = Object.keys(schema)
  return keys.length > 0 && !(schema.type === 'string'
    && keys.every(key => ['type', 'title', 'description', '$schema'].includes(key)
      || key === 'minLength' && (schema.minLength === 0 || schema.minLength === 1)))
}

// Validate the final answer only. Text accompanying tool proposals is not a
// final value and the provider's original message remains intact for replay.
export function generationOutput(text: string, format: 'text' | 'json' | 'envelope', contract: Contract, bytes: number): Value {
  let value: Value = text
  if (format !== 'text') {
    let decoded: unknown
    try {decoded = readJsonText(text)} catch {throw new GenerationResponseError('invalid_output_json')}
    if (format === 'envelope') {
      const envelope = readObjectEnvelope(decoded)
      if (!envelope || !hasKeys(envelope, ['result'])) throw new GenerationResponseError('invalid_output_envelope')
      decoded = envelope.result
    }
    value = capture(decoded, bytes)
  }
  const result = contract.readOutput(value)
  if (result.error) throw new GenerationResponseError(invalidOutputSchema, result.error)
  return result.value === value ? value : capture(result.value, bytes)
}
