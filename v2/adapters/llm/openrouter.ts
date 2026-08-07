import { canonicalJson, isRecord, json, parseJson, type JsonValue } from '../../core/codec.ts'
import { BerryError, invariant } from '../../core/fault.ts'
import type { LlmConfig } from '../../core/binding-view.ts'
import type { LlmContent, LlmMedia } from '../../aci/types.ts'
import type { Llm, LlmContext, LlmContextMessage, LlmEvent } from '../../ports/llm.ts'

export type OpenRouterOptions = Readonly<{
  apiKey: string
  endpoint?: string
  headers?: Readonly<Record<string, string>>
  timeoutMs?: number
}>

export class OpenRouter implements Llm {
  private readonly apiKey: string
  private readonly endpoint: string
  private readonly headers: Readonly<Record<string, string>>
  private readonly timeoutMs: number

  constructor(options: OpenRouterOptions) {
    this.apiKey = options.apiKey
    this.endpoint = options.endpoint ?? 'https://openrouter.ai/api/v1/chat/completions'
    this.headers = options.headers ?? {}
    this.timeoutMs = options.timeoutMs ?? 120_000
    invariant(Number.isSafeInteger(this.timeoutMs) && this.timeoutMs > 0, 'invalid_llm_timeout')
  }

  async *generate(config: LlmConfig, context: LlmContext, signal: AbortSignal): AsyncIterable<LlmEvent> {
    invariant(config.model.provider === 'openrouter', 'wrong_llm_provider')
    const minimax = config.model.model.toLowerCase().includes('minimax')
    const params = isRecord(config.params) ? config.params : {}
    const defaults = minimax
      ? { temperature: 0.3, max_tokens: 16_000, reasoning: { exclude: true } }
      : {}
    const deadline = AbortSignal.timeout(this.timeoutMs)
    const requestSignal = AbortSignal.any([signal, deadline])
    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        signal: requestSignal,
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          'content-type': 'application/json',
          ...this.headers,
        },
        body: JSON.stringify({
          model: config.model.model,
          messages: providerMessages(context.messages),
          tools: providerTools(context.tools),
          stream: true,
          ...defaults,
          ...params,
        }),
      })
      if (!response.ok) throw new BerryError('llm_http_fault', { status: response.status })
      invariant(response.body !== null, 'llm_missing_body')

      const decoder = new TextDecoder()
      let buffer = ''
      let openingText = ''
      let textStarted = false
      const calls = new Map<number, { id: string; name: string; input: string; started: boolean }>()
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true })
        let boundary
        while ((boundary = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, boundary).trim()
          buffer = buffer.slice(boundary + 1)
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '[DONE]') continue
          let packet: unknown
          try {
            packet = JSON.parse(data)
          } catch {
            throw new BerryError('invalid_llm_stream')
          }
          invariant(isRecord(packet) && Array.isArray(packet.choices), 'invalid_llm_stream')
          for (const choice of packet.choices) {
            if (!isRecord(choice) || !isRecord(choice.delta)) continue
            if (typeof choice.delta.content === 'string' && choice.delta.content.length > 0) {
              if (textStarted) {
                yield { kind: 'text', text: choice.delta.content }
              } else {
                openingText += choice.delta.content
                if (/\S/.test(openingText)) {
                  textStarted = true
                  const text = stripOpeningLines(openingText)
                  openingText = ''
                  if (text.length > 0) yield { kind: 'text', text }
                }
              }
            }
            if (!Array.isArray(choice.delta.tool_calls)) continue
            for (const fragment of choice.delta.tool_calls) {
              if (!isRecord(fragment) || typeof fragment.index !== 'number') continue
              const prior = calls.get(fragment.index) ?? { id: `call-${fragment.index}`, name: '', input: '', started: false }
              if (typeof fragment.id === 'string') prior.id = fragment.id
              if (isRecord(fragment.function) && typeof fragment.function.name === 'string') prior.name += fragment.function.name
              if (!prior.started && prior.name.length > 0) {
                prior.started = true
                yield { kind: 'tool_start', id: prior.id, name: prior.name }
              }
              if (isRecord(fragment.function) && typeof fragment.function.arguments === 'string' && fragment.function.arguments.length > 0) {
                invariant(prior.started, 'tool_input_before_name')
                if (minimax) prior.input += fragment.function.arguments
                else yield { kind: 'tool_input', id: prior.id, fragment: fragment.function.arguments }
              }
              calls.set(fragment.index, prior)
            }
          }
        }
      }
      for (const call of [...calls.entries()].sort(([left], [right]) => left - right).map(([, call]) => call)) {
        invariant(call.started, 'tool_without_name')
        if (minimax && call.input.length > 0) {
          yield { kind: 'tool_input', id: call.id, fragment: canonicalJson(normalizeMinimax(parseJson(call.input))) }
        }
        yield { kind: 'tool_end', id: call.id }
      }
    } catch (error) {
      if (deadline.aborted && !signal.aborted) throw new BerryError('llm_timeout', { timeoutMs: this.timeoutMs })
      throw error
    }
  }
}

function normalizeMinimax(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(normalizeMinimax)
  if (!isRecord(value)) return value
  const keys = Object.keys(value)
  if (keys.length === 1 && keys[0] === '$text' && typeof value.$text === 'string') {
    try {
      return normalizeMinimax(parseJson(value.$text))
    } catch {
      return value
    }
  }
  return json(Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, normalizeMinimax(nested)])))
}

function stripOpeningLines(text: string): string {
  return text.replace(/^(?:[\t ]*(?:\r\n|\r|\n))+/, '')
}

function providerMessages(messages: readonly LlmContextMessage[]): JsonValue[] {
  const results = new Map<string, Array<Readonly<{ [key: string]: LlmContent }>>>()
  for (const message of messages) {
    if (message.role !== 'tool_result') continue
    const content = structured(message.content, 'invalid_tool_result_content')
    const call = String(content.call)
    const queue = results.get(call) ?? []
    queue.push(content)
    results.set(call, queue)
  }

  const output: JsonValue[] = []
  let calls: Array<Readonly<{ call: string; tool: string; input: LlmContent }>> = []
  const flush = (): void => {
    if (calls.length === 0) return
    const batch = calls
    calls = []
    const answered = batch.map((call) => {
      const queue = results.get(call.call)
      invariant(queue !== undefined && queue.length > 0, 'unanswered_provider_call', { call: call.call })
      return Object.freeze({ call, result: queue.shift()! })
    })
    output.push({
      role: 'assistant',
      content: null,
      tool_calls: answered.map(({ call }) => ({
        id: call.call,
        type: 'function',
        function: { name: call.tool, arguments: canonicalJson(toJson(call.input)) },
      })),
    })
    for (const { call, result } of answered) {
      output.push({ role: 'tool', tool_call_id: call.call, content: providerContent(withoutCall(result)) })
    }
  }

  for (const message of messages) {
    if (message.role === 'tool_call') {
      const content = structured(message.content, 'invalid_tool_call_content')
      calls.push(Object.freeze({
        call: String(content.call),
        tool: String(content.tool),
        input: content.input ?? {},
      }))
      continue
    }
    flush()
    if (message.role === 'tool_result') continue
    output.push({ role: message.role, content: providerContent(message.content) })
  }
  flush()
  return output
}

function structured(content: LlmContent, code: string): Readonly<{ [key: string]: LlmContent }> {
  invariant(isRecord(content) && !isMedia(content), code)
  return content as Readonly<{ [key: string]: LlmContent }>
}

function withoutCall(content: Readonly<{ [key: string]: LlmContent }>): LlmContent {
  const { call: _call, ...visible } = content
  return visible
}

function providerContent(content: LlmContent): JsonValue {
  const parts = providerParts(content)
  if (parts.length === 1 && isRecord(parts[0]) && parts[0].type === 'text' && typeof parts[0].text === 'string') {
    return parts[0].text
  }
  return parts
}

function providerParts(content: LlmContent): JsonValue[] {
  if (Array.isArray(content)) return content.flatMap(providerParts)
  if (isMedia(content)) return [providerMedia(content)]
  if (isRecord(content)) {
    if (content.kind === 'text' && typeof content.text === 'string') return [{ type: 'text', text: content.text }]
    if (content.kind === 'json' && Object.hasOwn(content, 'value')) return [{ type: 'text', text: canonicalJson(toJson(content.value as LlmContent)) }]
    if (Array.isArray(content.parts)) return content.parts.flatMap((part) => providerParts(part as LlmContent))
  }
  return [{ type: 'text', text: canonicalJson(toJson(content)) }]
}

function providerMedia(media: LlmMedia): JsonValue {
  const data = Buffer.from(media.bytes).toString('base64')
  if (media.mediaType.startsWith('image/')) {
    return { type: 'image_url', image_url: { url: `data:${media.mediaType};base64,${data}` } }
  }
  if (media.mediaType === 'audio/wav' || media.mediaType === 'audio/mpeg') {
    return {
      type: 'input_audio',
      input_audio: { data, format: media.mediaType === 'audio/wav' ? 'wav' : 'mp3' },
    }
  }
  if (media.mediaType === 'application/pdf') {
    return {
      type: 'file',
      file: { filename: `${media.block}.pdf`, file_data: `data:${media.mediaType};base64,${data}` },
    }
  }
  throw new BerryError('unsupported_media_type', { mediaType: media.mediaType })
}

function isMedia(content: LlmContent): content is LlmMedia {
  return isRecord(content) && content.kind === 'media' && content.bytes instanceof Uint8Array
}

function toJson(content: LlmContent): JsonValue {
  invariant(!isMedia(content), 'media_requires_provider_projection')
  if (content === null || typeof content === 'string' || typeof content === 'boolean' || typeof content === 'number') return content
  if (Array.isArray(content)) return content.map(toJson)
  invariant(isRecord(content), 'invalid_llm_content')
  return Object.fromEntries(Object.entries(content).map(([key, value]) => [key, toJson(value as LlmContent)]))
}

function providerTools(tools: readonly JsonValue[]): JsonValue[] {
  return tools.map((value) => {
    invariant(isRecord(value) && typeof value.name === 'string', 'invalid_tool_descriptor')
    const parameters = isRecord(value.input) ? value.input : isRecord(value.parameters) ? value.parameters : { type: 'object' }
    return {
      type: 'function',
      function: {
        name: value.name,
        description: typeof value.description === 'string' ? value.description : '',
        parameters,
      },
    }
  })
}
