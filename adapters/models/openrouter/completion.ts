import {GenerationResponseError} from '../generation-response-error.ts'
import {outputLengthExceeded} from '../../../runtime/models/generation-result.ts'
import {capture, type Value} from '../../../runtime/memory/value.ts'
import {tokenUsage, type TokenUsage} from '../../../runtime/models/usage.ts'
import {isObject, sameValue} from '../../../utils/object.ts'
import {responseError} from './failure.ts'

// One provider response owns its fragments. The SDK decodes SSE; this object
// assembles OpenRouter's message, including opaque signed reasoning and calls.
export class Completion {
  readonly #bytes: number
  readonly #model: string
  // A role or reasoning fragment is not evidence of an assistant text part.
  readonly #message: Record<string, Value> = {role: 'assistant', content: null}
  readonly #calls = new Map<number, Record<string, Value>>()
  readonly #reasoning: Record<string, Value>[] = []
  #id: string | undefined
  #finish: string | undefined
  #usage: TokenUsage | null = null
  #terminalUsage: Value = null
  #phase: 'reasoning' | 'tool_args' | 'generating' | undefined
  #reasoningBytes = 0
  #toolArgBytes = 0
  #contentBytes = 0
  #activeTool: string | undefined

  constructor(model: string, bytes: number) {
    this.#model = model
    this.#bytes = bytes
  }

  get finishReason(): string | undefined {return this.#finish}
  get text(): string {return typeof this.#message.content === 'string' ? this.#message.content : ''}
  get usage(): TokenUsage | null {return this.#usage}
  get terminalUsage(): Value {return this.#terminalUsage}
  get progress(): Readonly<{phase: 'reasoning' | 'tool_args' | 'generating'; bytes: number; detail?: string}> | undefined {
    if (!this.#phase) return undefined
    const bytes = this.#phase === 'reasoning' ? this.#reasoningBytes : this.#phase === 'tool_args' ? this.#toolArgBytes : this.#contentBytes
    return {phase: this.#phase, bytes, ...(this.#phase === 'tool_args' && this.#activeTool ? {detail: this.#activeTool.slice(0, 128)} : {})}
  }

  // Undefined means no provider progress. An empty string can carry private
  // reasoning, function arguments, usage or a terminal marker.
  append(value: unknown): string | undefined {
    const chunk = capture(value, this.#bytes)
    if (!isObject(chunk) || chunk.error != null || chunk.model !== this.#model
      || typeof chunk.id !== 'string' || !chunk.id || this.#id !== undefined && chunk.id !== this.#id
      || !Array.isArray(chunk.choices) || chunk.choices.length > 1) throw new Error('Invalid generation frame')
    this.#id = chunk.id
    let progress = false
    if (chunk.usage != null) {
      if (!isObject(chunk.usage)) throw new Error('Invalid generation usage')
      const details = isObject(chunk.usage.prompt_tokens_details) ? chunk.usage.prompt_tokens_details : undefined
      const rawCached = details?.cached_tokens
      const cached = typeof rawCached === 'number' && Number.isSafeInteger(rawCached) && rawCached >= 0
        && typeof chunk.usage.prompt_tokens === 'number' && rawCached <= chunk.usage.prompt_tokens ? rawCached : undefined
      const usage = tokenUsage(capture({inputTokens: chunk.usage.prompt_tokens, totalTokens: chunk.usage.total_tokens,
        ...(cached !== undefined && {cachedTokens: cached})}, 1024))
      progress = !sameValue(this.#usage, usage)
      this.#usage = usage
    }
    const choice = chunk.choices[0]
    // Only usage at or after a finish marker can settle this inference. Earlier
    // frames still inform context accounting when a stream is interrupted.
    if (isObject(chunk.usage) && (this.#finish !== undefined || isObject(choice) && typeof choice.finish_reason === 'string')) {
      const {prompt_tokens, completion_tokens, total_tokens} = chunk.usage
      this.#terminalUsage = typeof prompt_tokens === 'number' && typeof completion_tokens === 'number'
        && prompt_tokens + completion_tokens === total_tokens ? chunk.usage : null
    }
    if (!choice) {
      if (chunk.usage == null) throw new Error('Empty generation frame')
      return progress ? '' : undefined
    }
    const error = responseError(chunk)
    if (error) throw error
    if (!isObject(choice) || choice.index !== 0 || !isObject(choice.delta)
      || choice.finish_reason != null && typeof choice.finish_reason !== 'string') throw new Error('Invalid generation choice')
    const delta = choice.delta
    if (delta.role != null && delta.role !== 'assistant') throw new Error('Invalid response role')
    if (this.#finish !== undefined) {
      // Some providers repeat the terminal marker with usage. It cannot carry
      // another answer, even when the repeated finish reason is unchanged.
      if (choice.finish_reason !== this.#finish || chunk.usage == null
        || Object.entries(delta).some(([key, value]) => key !== 'role' && value != null && value !== '')) {
        throw new Error('Content after generation completion')
      }
      return progress ? '' : undefined
    }
    if (Object.entries(delta).some(([key, value]) => value != null
      && !['role', 'content', 'refusal', 'reasoning', 'reasoning_details', 'tool_calls'].includes(key))) {
      throw new Error('Unsupported generation content')
    }
    for (const key of ['content', 'refusal', 'reasoning']) if (delta[key] != null) {
      if (typeof delta[key] !== 'string') throw new Error('Invalid text fragment')
      progress ||= delta[key].length > 0
      if (delta[key].length > 0) {
        if (key === 'reasoning') {this.#phase = 'reasoning'; this.#reasoningBytes += Buffer.byteLength(delta[key])}
        else if (key === 'content') {this.#phase = 'generating'; this.#contentBytes += Buffer.byteLength(delta[key])}
      }
      this.#message[key] = String(this.#message[key] ?? '') + delta[key]
    }
    if (delta.reasoning_details != null) {
      if (!Array.isArray(delta.reasoning_details)) throw new Error('Invalid reasoning fragments')
      for (const fragment of delta.reasoning_details) {
        if (!isObject(fragment) || fragment.index != null
          && (!Number.isSafeInteger(fragment.index) || Number(fragment.index) < 0)) throw new Error('Invalid reasoning index')
        // One index can carry both a reasoning text block and its opaque signature.
        // Join a partial delta only when it identifies one retained block.
        let detail: Record<string, Value> | undefined
        if (fragment.index != null) for (const block of this.#reasoning) {
          if (block.index !== fragment.index || fragment.type != null && block.type != null && fragment.type !== block.type) continue
          if (fragment.type == null && fragment.id != null && block.id != null && fragment.id !== block.id) continue
          if (detail) throw new Error('Ambiguous reasoning fragment')
          detail = block
        }
        if (!detail) {
          detail = {}
          this.#reasoning.push(detail)
        }
        for (const [key, value] of Object.entries(fragment)) {
          if (value === null && detail[key] != null) continue
          if (['text', 'summary', 'data', 'signature'].includes(key) && typeof value === 'string') {
            if (detail[key] != null && typeof detail[key] !== 'string') throw new Error('Conflicting reasoning content')
            progress ||= value.length > 0
            if (value.length > 0) {this.#phase = 'reasoning'; this.#reasoningBytes += Buffer.byteLength(value)}
            detail[key] = String(detail[key] ?? '') + value
          } else {
            if (detail[key] != null && !sameValue(detail[key], value)) throw new Error('Conflicting reasoning identity')
            progress ||= detail[key] == null && value != null
            detail[key] = value as Value
          }
        }
      }
    }
    if (delta.tool_calls != null) {
      if (!Array.isArray(delta.tool_calls)) throw new Error('Invalid function fragments')
      for (const part of delta.tool_calls) {
        if (!isObject(part) || !Number.isSafeInteger(part.index) || Number(part.index) < 0 || Number(part.index) >= 128
          || Object.keys(part).some(key => !['index', 'id', 'type', 'function'].includes(key))) throw new Error('Invalid function index')
        const index = Number(part.index)
        const call: Record<string, Value> = this.#calls.get(index) ?? {function: {name: '', arguments: ''}}
        this.#calls.set(index, call)
        for (const key of ['id', 'type']) if (part[key] != null) {
          if (typeof part[key] !== 'string' || call[key] !== undefined && call[key] !== part[key]) throw new Error('Conflicting function identity')
          progress ||= call[key] === undefined && part[key].length > 0
          call[key] = part[key]
        }
        if (part.function != null) {
          if (!isObject(part.function) || Object.keys(part.function).some(key => !['name', 'arguments'].includes(key))) throw new Error('Invalid function fragment')
          const fn = call.function as Record<string, Value>
          for (const key of ['name', 'arguments']) if (part.function[key] != null) {
            if (typeof part.function[key] !== 'string') throw new Error('Invalid function text')
            progress ||= part.function[key].length > 0
            fn[key] = String(fn[key] ?? '') + part.function[key]
            if (part.function[key].length > 0) {
              this.#phase = 'tool_args'
              this.#toolArgBytes += Buffer.byteLength(part.function[key])
              if (typeof fn.name === 'string' && fn.name) this.#activeTool = fn.name
            }
          }
        }
      }
    }
    if (choice.finish_reason != null) this.#finish = String(choice.finish_reason)
    if (!progress && this.#finish === undefined) return undefined
    return typeof delta.content === 'string' ? delta.content : ''
  }

  result(): Readonly<{message: Value; usage: TokenUsage | null}> {
    if (this.#finish === 'length') throw new GenerationResponseError(outputLengthExceeded)
    if (this.#message.refusal || this.#finish === 'content_filter') throw new GenerationResponseError('generation_refused')
    if (!['stop', 'tool_calls'].includes(this.#finish ?? '')) throw new GenerationResponseError('invalid_finish_reason')
    if ((this.#calls.size > 0) !== (this.#finish === 'tool_calls')) throw new GenerationResponseError('incomplete_tool_call')
    const tool_calls = [...this.#calls].sort(([a], [b]) => a - b).map(([index, call], position) => {
      if (index !== position) throw new GenerationResponseError('incomplete_tool_call')
      return call
    })
    return {message: capture({...this.#message, ...(tool_calls.length ? {tool_calls} : {}),
      ...(this.#reasoning.length ? {reasoning_details: this.#reasoning} : {})}, this.#bytes), usage: this.#usage}
  }
}
