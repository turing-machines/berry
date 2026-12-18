import {GenerationResponseError} from '../generation-response-error.ts'
import {outputLengthExceeded} from '../../../runtime/models/generation-result.ts'
import {capture, type Value} from '../../../runtime/memory/value.ts'
import {tokenUsage, type TokenUsage} from '../../../runtime/models/usage.ts'
import {hasKeys, isObject} from '../../../utils/object.ts'
import {readJsonText} from '../../../utils/json-text.ts'

// The SDK decodes SSE. This response owns ordered blocks and the terminal
// evidence; partial tool JSON must never authorize a call.
export class Completion {
  readonly #model: string
  readonly #bytes: number
  readonly #content: Value[] = []
  #phase: 'initial' | 'content' | 'terminal' | 'finished' = 'initial'
  #block: Record<string, Value> | undefined
  #arguments: string | undefined
  #invalidArguments = false
  #reason: string | undefined
  #counts: Record<string, number> = {}
  #terminalUsage: Value = null

  constructor(model: string, bytes: number) {
    this.#model = model
    this.#bytes = bytes
  }

  get finished(): boolean {return this.#phase === 'finished'}
  get terminalUsage(): Value {return this.finished ? this.#terminalUsage : null}
  get usage(): TokenUsage | null {return this.#readUsage(this.#counts)}

  append(value: unknown): string {
    const event = capture(value, this.#bytes)
    if (!isObject(event) || this.finished) throw new Error('Invalid generation frame')
    if (event.type === 'ping') return ''
    if (event.type === 'message_start') {
      const message = event.message
      if (this.#phase !== 'initial' || !isObject(message) || message.type !== 'message' || message.role !== 'assistant'
        || typeof message.id !== 'string' || !message.id || message.model !== this.#model || message.stop_reason !== null
        || !Array.isArray(message.content) || message.content.length) throw new Error('Invalid generation identity')
      this.#usage(message.usage)
      this.#phase = 'content'
      return ''
    }
    if (event.type === 'message_delta') {
      if (this.#phase !== 'content' || this.#block || !isObject(event.delta)
        || typeof event.delta.stop_reason !== 'string') throw new Error('Invalid generation termination')
      this.#reason = event.delta.stop_reason
      this.#usage(event.usage)
      if (isObject(event.usage) && typeof event.usage.output_tokens === 'number') this.#terminalUsage = this.#counts
      this.#phase = 'terminal'
      return ''
    }
    if (event.type === 'message_stop') {
      if (this.#phase !== 'terminal') throw new Error('Missing generation termination')
      this.#phase = 'finished'
      return ''
    }
    if (this.#phase !== 'content' || event.index !== this.#content.length) throw new Error('Invalid generation block order')
    if (event.type === 'content_block_start') {
      if (this.#block || !isObject(event.content_block)) throw new Error('Invalid generation block')
      const block = event.content_block
      if (!(block.type === 'text' && typeof block.text === 'string'
        || block.type === 'thinking' && typeof block.thinking === 'string' && typeof block.signature === 'string'
        || block.type === 'redacted_thinking' && typeof block.data === 'string'
        || block.type === 'tool_use' && typeof block.id === 'string' && block.id && typeof block.name === 'string' && Object.hasOwn(block, 'input')
        || block.type === 'server_tool_use' && typeof block.id === 'string' && block.id && block.name === 'tool_search_tool_bm25'
        || block.type === 'tool_search_tool_result' && typeof block.tool_use_id === 'string' && block.tool_use_id && isObject(block.content))) {
        throw new Error('Unsupported generation block')
      }
      this.#block = (block.type === 'server_tool_use' && !Object.hasOwn(block, 'input')
        ? {...block, input: {}} : {...block}) as Record<string, Value>
      this.#arguments = undefined
      return block.type === 'text' ? block.text as string : ''
    }
    const block = this.#block
    if (!block) throw new Error('Missing generation block')
    if (event.type === 'content_block_stop') {
      if (this.#arguments !== undefined) {
        try {block.input = readJsonText(this.#arguments)}
        catch {this.#invalidArguments = true} // Wait for stop_reason and final usage.
      }
      this.#content.push(capture(block, this.#bytes))
      this.#block = undefined
      return ''
    }
    if (event.type !== 'content_block_delta' || !isObject(event.delta)) throw new Error('Unsupported generation event')
    const delta = event.delta
    if (delta.type === 'input_json_delta') {
      if ((block.type !== 'tool_use' && block.type !== 'server_tool_use') || !isObject(block.input) || Object.keys(block.input).length
        || !hasKeys(delta, ['type', 'partial_json']) || typeof delta.partial_json !== 'string') throw new Error('Invalid function fragment')
      this.#arguments = (this.#arguments ?? '') + delta.partial_json
      return ''
    }
    const field = delta.type === 'text_delta' && block.type === 'text' ? 'text'
      : delta.type === 'thinking_delta' && block.type === 'thinking' ? 'thinking'
      : delta.type === 'signature_delta' && block.type === 'thinking' ? 'signature' : undefined
    if (!field || !hasKeys(delta, ['type', field]) || typeof delta[field] !== 'string') throw new Error('Invalid generation fragment')
    block[field] = String(block[field]) + delta[field]
    return field === 'text' ? delta[field] : ''
  }

  result(): Readonly<{content: Value; usage: TokenUsage | null}> {
    if (this.#reason === 'max_tokens') throw new GenerationResponseError(outputLengthExceeded)
    if (this.#reason === 'refusal') throw new GenerationResponseError('generation_refused')
    if (!this.finished || !['end_turn', 'tool_use'].includes(this.#reason ?? '')) throw new GenerationResponseError('invalid_finish_reason')
    if (this.#invalidArguments || this.#content.some(value => isObject(value) && value.type === 'tool_use') !== (this.#reason === 'tool_use')) {
      throw new GenerationResponseError('incomplete_tool_call')
    }
    return {content: capture(this.#content, this.#bytes), usage: this.usage}
  }

  #readUsage(counts: Record<string, number>): TokenUsage | null {
    if (counts.input_tokens === undefined || counts.output_tokens === undefined) return null
    const cachedTokens = counts.cache_read_input_tokens
    const cacheWriteTokens = counts.cache_creation_input_tokens
    const inputTokens = counts.input_tokens + (cachedTokens ?? 0) + (cacheWriteTokens ?? 0)
    return tokenUsage({
      inputTokens,
      totalTokens: inputTokens + counts.output_tokens,
      ...(cachedTokens !== undefined && {cachedTokens}),
      ...(cacheWriteTokens !== undefined && {cacheWriteTokens}),
    })
  }

  #usage(value: unknown): void {
    if (!isObject(value)) throw new Error('Invalid generation usage')
    const counts = {...this.#counts}
    for (const key of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']) {
      if (value[key] == null) continue
      if (!Number.isSafeInteger(value[key]) || Number(value[key]) < 0) throw new Error('Invalid token count')
      counts[key] = Number(value[key])
    }
    // Counts in message_delta are cumulative, not additional charges.
    this.#readUsage(counts)
    this.#counts = counts
  }
}
