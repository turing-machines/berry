import { encode, type Json } from '../../machine/memory/value.ts'
import type { Clock } from '../../machine/control/clock.ts'
import type { Port } from '../../machine/ports/port.ts'
import type { TextDecoder } from '../../adapters/models/dialect.ts'
import { tokenUsage } from '../../machine/models/usage.ts'
import { transportError } from '../../adapters/models/transport.ts'
import { generationError } from './error.ts'
import type { APIError } from '../../machine/models/error.ts'
import type {StreamTimeout} from './timeout.ts'
import {streamMetadata} from './metadata.ts'

export class StreamError extends Error {
  readonly response: APIError | undefined
  readonly metadata: Record<string, Json>
  constructor(message: string, cause: Error, response?: APIError, metadata: Record<string, Json> = {}) {
    super(message + (Object.keys(metadata).length ? '; metadata=' + encode(metadata) : ''), { cause })
    this.name = 'StreamError'
    this.response = response
    this.metadata = metadata
  }
}

// The SDK owns HTTP, SSE and cancellation. Its high-level snapshot overwrites
// OpenRouter reasoning deltas and auto-parses unfinished structured output.
// Accumulate the gateway's fields here, then use the ordinary result validator.
// UTF-8 bytes of the model output carried by one chunk: text, reasoning in
// either representation, refusals and tool-call arguments.
export function payloadBytes(chunk: Record<string, Json>): number {
  const encoder = new TextEncoder()
  let total = 0
  for (const choice of Array.isArray(chunk.choices) ? chunk.choices : []) {
    const delta = (choice as Record<string, Json>)?.delta as Record<string, Json> | undefined
    if (!delta || typeof delta !== 'object') continue
    for (const field of ['content', 'reasoning', 'refusal']) if (typeof delta[field] === 'string') total += encoder.encode(delta[field] as string).length
    for (const item of Array.isArray(delta.reasoning_details) ? delta.reasoning_details : []) {
      const detail = item as Record<string, Json> | null
      if (detail && typeof detail === 'object') for (const field of ['text', 'summary', 'data', 'signature']) if (typeof detail[field] === 'string') total += encoder.encode(detail[field] as string).length
    }
    for (const item of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      const fn = ((item as Record<string, Json>)?.function ?? null) as Record<string, Json> | null
      if (fn && typeof fn.arguments === 'string') total += encoder.encode(fn.arguments).length
    }
  }
  return total
}

export async function streamCompletion(stream: AsyncIterable<unknown> & Readonly<{ controller: AbortController }>,
  call: Readonly<{ id: string; signal: AbortSignal; port: Port }>, clock: Clock, byteLimit: number, decoder: TextDecoder, timeout: StreamTimeout): Promise<Record<string, Json>> {
  let failure: unknown
  let bytes = 0, sequence = 0
  let finish: string | null = null
  let buffer = ''
  const result: Record<string, Json> = {}
  const message: Record<string, Json> = { content: '' }
  const details: Record<string, Json>[] = []
  const calls = new Map<number, Record<string, Json>>()
  let timer: AbortController | undefined
  let publication = Promise.resolve()
  let received = 0, reported = clock.now(), progress = 0
  let phase = 'content'
  const started = clock.now()
  let lastChunk = started, published = 0
  let stage: 'receive' | 'decode' | 'publish' = 'receive'
  const iterator = stream[Symbol.asyncIterator]()
  const flush = async () => {
    timer?.abort()
    timer = undefined
    if (!buffer) return publication
    const content = buffer, id = call.id + '/text/' + sequence++
    buffer = ''
    publication = publication.then(async () => {
      call.signal.throwIfAborted()
      await call.port.emit({ id, kind: 'message', content })
      published += content.length
    })
    return publication
  }
  try {
    while (true) {
      const next = await timeout.wait(() => iterator.next())
      if (next.done) break
      const value = next.value
      stage = 'decode'
      lastChunk = clock.now()
      call.signal.throwIfAborted()
      const chunk = value as unknown as Record<string, Json>
      // The allowance bounds what the stream accumulates: the model's output.
      // Transport framing is discarded with each chunk; counting it refused a
      // 21,000-token response at one token per frame, long before its text
      // approached the limit.
      bytes += payloadBytes(chunk)
      if (bytes > byteLimit) throw new Error('Model stream exceeds its declared byte allowance')
      for (const field of ['id', 'model', 'provider', 'usage', 'openrouter_metadata']) if (chunk[field] != null) {
        if (field === 'id' && result.id !== undefined && result.id !== chunk.id) throw new Error('Generation identity changed during stream')
        result[field] = chunk[field]!
      }
      if (!Array.isArray(chunk.choices) || chunk.choices.length > 1) throw new Error('Expected one generation choice')
      const choice = chunk.choices[0] as Record<string, Json> | undefined
      if (!choice) {
        if (!chunk.usage && !chunk.openrouter_metadata) throw new Error('Empty model stream frame')
        stage = 'receive'
        continue
      }
      const delta = choice.delta as Record<string, Json>
      if (choice.index !== 0 || !delta || typeof delta !== 'object' || Array.isArray(delta)
        || delta.role != null && delta.role !== 'assistant'
        || choice.finish_reason !== null && typeof choice.finish_reason !== 'string') throw new Error('Invalid model stream choice')
      if (finish !== null) {
        // OpenRouter repeats finish_reason in its content-free usage frame.
        if (!chunk.usage || choice.finish_reason !== finish
          || Object.entries(delta).some(([key, value]) => !['role', 'content'].includes(key) || key === 'content' && value !== '' && value !== null)) {
          throw new Error('Model emitted content after completion')
        }
        stage = 'receive'
        continue
      }
      if (delta.role) message.role = delta.role
      for (const field of ['content', 'reasoning', 'refusal']) if (delta[field] != null) {
        if (typeof delta[field] !== 'string') throw new Error('Unsupported streamed content')
        message[field] = String(message[field] ?? '') + delta[field]
      }
      if (delta.reasoning_details != null) {
        if (!Array.isArray(delta.reasoning_details)) throw new Error('Invalid reasoning details')
        for (const item of delta.reasoning_details) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid reasoning detail')
          const index = item.index
          if (index !== undefined && (!Number.isSafeInteger(index) || typeof index !== 'number' || index < 0)) throw new Error('Invalid reasoning index')
          let previous = index === undefined ? undefined : details.find(detail => detail.index === index)
          if (!previous) { previous = {}; details.push(previous) }
          for (const [key, value] of Object.entries(item as Record<string, Json>)) {
            if (value === null && previous[key] != null) continue
            if (['text', 'summary', 'data', 'signature'].includes(key) && typeof value === 'string') {
              if (previous[key] != null && typeof previous[key] !== 'string') throw new Error('Conflicting reasoning fragment')
              previous[key] = String(previous[key] ?? '') + value
            } else {
              if (previous[key] != null && encode(previous[key]) !== encode(value)) throw new Error('Conflicting reasoning identity')
              previous[key] = value
            }
          }
        }
      }
      if (delta.tool_calls != null) {
        if (!Array.isArray(delta.tool_calls)) throw new Error('Invalid tool call fragments')
        for (const item of delta.tool_calls) {
          const part = item as Record<string, Json>, index = part?.index
          if (!part || !Number.isSafeInteger(index) || typeof index !== 'number' || index < 0 || index >= 128) throw new Error('Invalid tool call index')
          const previous: Record<string, Json> = calls.get(index) ?? { function: { arguments: '' } }
          calls.set(index, previous)
          for (const key of ['id', 'type']) if (part[key] != null) {
            if (typeof part[key] !== 'string' || previous[key] !== undefined && previous[key] !== part[key]) throw new Error('Conflicting tool call identity')
            previous[key] = part[key]!
          }
          if (part.function != null) {
            if (typeof part.function !== 'object' || Array.isArray(part.function)) throw new Error('Invalid tool call function')
            const fragment = part.function as Record<string, Json>
            const fn = previous.function as Record<string, Json>
            for (const key of ['name', 'arguments']) if (fragment[key] != null) {
              if (typeof fragment[key] !== 'string') throw new Error('Invalid tool call fragment')
              fn[key] = String(fn[key] ?? '') + fragment[key]
            }
          }
        }
      }
      // Reject unimplemented content-bearing extensions rather than losing replay data.
      if (Object.keys(delta).some(key => !['role', 'content', 'reasoning', 'reasoning_details', 'refusal', 'tool_calls'].includes(key) && delta[key] != null)) {
        throw new Error('Unsupported model stream extension')
      }
      // Identity/role-only frames and usage heartbeats cannot mask a stalled
      // inference. Opaque reasoning and partial tools still count as real work.
      if (Object.entries(delta).some(([key, value]) => key !== 'role' && value != null
        && value !== '' && (!Array.isArray(value) || value.length > 0)) || choice.finish_reason !== null) timeout.progress()
      if (typeof delta.content === 'string' && delta.content) {
        buffer += decoder.write(delta.content)
        if (sequence === 0 || buffer.length >= 256) {
          stage = 'publish'
          await flush()
          stage = 'decode'
        }
        else if (!timer) {
          timer = new AbortController()
          const timeout = AbortSignal.any([timer.signal, call.signal])
          void clock.wait(50, timeout).then(async () => {
            if (!timeout.aborted) { try { await flush() } catch (error) { failure = error; stream.controller.abort() } }
          }).catch(error => {
            if (!timeout.aborted) { failure = error; stream.controller.abort() }
          })
        }
      }
      // Count payload text, never SSE packets as tokens. Reasoning may be
      // mirrored in reasoning_details; count one representation only.
      const reasoning = typeof delta.reasoning === 'string' ? delta.reasoning.length
        : Array.isArray(delta.reasoning_details) ? delta.reasoning_details.reduce((n, item) => {
          const detail = item as Record<string, Json>
          return n + (typeof detail.text === 'string' ? detail.text.length : typeof detail.summary === 'string' ? detail.summary.length : 0)
        }, 0) : 0
      const argumentsLength = Array.isArray(delta.tool_calls) ? delta.tool_calls.reduce((n, item) => {
        const fn = (item as Record<string, Json>).function as Record<string, Json> | undefined
        return n + (typeof fn?.arguments === 'string' ? fn.arguments.length : 0)
      }, 0) : 0
      received += reasoning + argumentsLength + (typeof delta.content === 'string' ? delta.content.length : 0)
      if (reasoning) phase = 'reasoning'
      if (argumentsLength) phase = 'tool_calls'
      if (delta.content) phase = 'content'
      const now = clock.now()
      if (received && now - reported >= 1000) {
        reported = now
        const usage = tokenUsage(chunk.usage)
        stage = 'publish'
        await call.port.emit({id: call.id + '/usage/' + progress++, kind: 'progress', content: {
          type: 'usage', at: now, phase, received_chars: received,
          input_tokens: usage?.input_tokens ?? null,
          output_tokens: usage?.output_tokens ?? Math.ceil(received / 4),
          estimated: usage?.output_tokens == null,
        }})
      }
      if (choice.finish_reason !== null) finish = choice.finish_reason as string
      stage = 'receive'
    }
    stage = 'decode'
    call.signal.throwIfAborted()
    if (failure) throw failure
    stream.controller.signal.throwIfAborted()
    if (finish === null || message.role !== 'assistant') throw new Error('Model stream ended without a complete response')
    buffer += decoder.finish()
    stage = 'publish'
    await flush()
    stage = 'decode'
    if (details.length) message.reasoning_details = details
    if (calls.size) message.tool_calls = [...calls].sort(([a], [b]) => a - b).map(([index, value], position) => {
      if (index !== position) throw new Error('Missing tool call index')
      return value
    })
    return { ...result, choices: [{ finish_reason: finish, message }] }
  } catch (error) {
    timer?.abort()
    stream.controller.abort()
    await publication.catch(() => {})
    if (call.signal.aborted) throw new Error('Model stream cancelled')
    const response = stage === 'receive' && !failure ? generationError(error, clock.now()) : undefined
    const sanitized = stage === 'receive' && !failure ? transportError(error)
      : (failure ?? error) instanceof Error ? (failure ?? error) as Error : new Error('Stream processing failed')
    const cause = response ? Object.assign(new Error(response.error.message, {cause: sanitized}),
      {name: 'APIError', ...(response.error.status === null ? {} : {code: response.error.status})}) : sanitized
    // A refusal or terminal marker is the model's answer and stands. Text already
    // shown is not: like an interrupted inference, it stays in the transcript
    // and a fresh attempt of the same call answers in full.
    const answered = finish !== null || !!message.refusal
    throw new StreamError(`Model stream failed during ${failure ? 'publish' : stage}; elapsed_ms=${Math.max(0, clock.now() - started)}, idle_ms=${Math.max(0, clock.now() - lastChunk)}, received_chars=${received}, published_chars=${published}, pending_tool_calls=${calls.size}, finish_reason=${finish ?? 'none'}`,
      cause, answered ? undefined : response, streamMetadata(result))
  } finally { timer?.abort(); stream.controller.abort(); await iterator.return?.(); await publication.catch(() => {}) }
}
