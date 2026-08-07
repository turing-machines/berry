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
      ? { temperature: 0.3, max_tokens: 16_000, reasoning: { exclude: true }, parallel_tool_calls: false }
      : {}
    const deadline = AbortSignal.timeout(this.timeoutMs)
    const requestSignal = AbortSignal.any([signal, deadline])
    const schemas = toolSchemas(context.tools)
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
          tools: providerTools(context.tools, minimax),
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
          yield {
            kind: 'tool_input',
            id: call.id,
            fragment: canonicalJson(normalizeMinimax(parseJson(call.input), schemas.get(call.name))),
          }
        }
        yield { kind: 'tool_end', id: call.id }
      }
    } catch (error) {
      if (deadline.aborted && !signal.aborted) throw new BerryError('llm_timeout', { timeoutMs: this.timeoutMs })
      throw error
    }
  }
}

function normalizeMinimax(value: JsonValue, schema?: JsonValue): JsonValue {
  const address = addressSchema(schema)
  if (address !== undefined && isRecord(value) && typeof value.kind === 'string') {
    if (value.kind === 'null' && address.nullable) return null
    if ((value.kind === 'block' || value.kind === 'ref') && typeof value.value === 'string') {
      return { [value.kind]: value.value }
    }
  }
  const scalar = normalizeScalar(value, schema)
  if (scalar !== value) return scalar
  if (itemEnvelope(value) && arraySchema(schema) !== undefined) {
    const selected = arraySchema(schema)!
    return itemValues(value).map((item) => normalizeMinimax(item, selected.items))
  }
  if (Array.isArray(value)) {
    const selected = arraySchema(schema)
    return value.map((item) => normalizeMinimax(item, selected?.items))
  }
  if (!isRecord(value)) return value
  const keys = Object.keys(value)
  if (keys.length === 1 && keys[0] === '$text' && typeof value.$text === 'string') {
    try {
      return normalizeMinimax(parseJson(value.$text), schema)
    } catch {
      return value
    }
  }
  if (looksLikeSchema(value)) return normalizeSchema(value)
  return json(Object.fromEntries(Object.entries(value).map(([key, nested]) => [
    key,
    normalizeMinimax(nested, propertySchema(schema, key)),
  ])))
}

const SCHEMA_ARRAYS = new Set(['allOf', 'anyOf', 'enum', 'examples', 'oneOf', 'prefixItems', 'required'])
const SCHEMA_MAPS = new Set(['$defs', 'definitions', 'dependentSchemas', 'patternProperties', 'properties'])
const SCHEMA_VALUES = new Set([
  'additionalProperties', 'contains', 'else', 'if', 'items', 'not', 'propertyNames', 'then', 'unevaluatedItems',
  'unevaluatedProperties',
])
const SCHEMA_BOOLEANS = new Set(['deprecated', 'readOnly', 'uniqueItems', 'writeOnly'])
const SCHEMA_NUMBERS = new Set([
  'exclusiveMaximum', 'exclusiveMinimum', 'maximum', 'maxContains', 'maxItems', 'maxLength', 'maxProperties',
  'minimum', 'minContains', 'minItems', 'minLength', 'minProperties', 'multipleOf',
])

function normalizeSchema(value: Readonly<Record<string, JsonValue>>): JsonValue {
  const output: Record<string, JsonValue> = {}
  for (const [key, nested] of Object.entries(value)) {
    if (SCHEMA_ARRAYS.has(key)) {
      const items = itemEnvelope(nested) ? itemValues(nested) : Array.isArray(nested) ? nested : undefined
      if (items !== undefined) {
        output[key] = items.map((item) => key === 'enum' || key === 'examples'
          ? normalizeMinimax(item, value)
          : normalizeMinimax(item))
        continue
      }
    }
    if (key === 'type' && itemEnvelope(nested)) {
      output[key] = itemValues(nested).map((item) => normalizeMinimax(item))
      continue
    }
    if (key === 'dependentRequired' && isRecord(nested)) {
      output[key] = json(Object.fromEntries(Object.entries(nested).map(([name, required]) => [
        name,
        itemEnvelope(required)
          ? itemValues(required).map((item) => normalizeMinimax(item))
          : normalizeMinimax(required),
      ])))
      continue
    }
    if ((key === 'additionalProperties' || key === 'unevaluatedItems' || key === 'unevaluatedProperties')
      && (nested === 'true' || nested === 'false')) {
      output[key] = nested === 'true'
      continue
    }
    if (SCHEMA_BOOLEANS.has(key) && (nested === 'true' || nested === 'false')) {
      output[key] = nested === 'true'
      continue
    }
    if (SCHEMA_NUMBERS.has(key) && typeof nested === 'string') {
      const parsed = Number(nested)
      output[key] = nested.trim().length > 0 && Number.isFinite(parsed) ? parsed : nested
      continue
    }
    if (SCHEMA_MAPS.has(key) && isRecord(nested)) {
      const normalized = normalizeMinimax(nested)
      output[key] = isRecord(normalized)
        ? json(Object.fromEntries(Object.entries(normalized).map(([name, child]) => [name, normalizeMinimax(child)])))
        : normalized
      continue
    }
    output[key] = key === 'const' || key === 'default'
      ? normalizeMinimax(nested, value)
      : normalizeMinimax(nested)
  }
  return json(output)
}

function itemEnvelope(value: JsonValue): value is Readonly<{ item: JsonValue }> {
  return isRecord(value) && Object.keys(value).length === 1 && Object.hasOwn(value, 'item')
}

function itemValues(value: Readonly<{ item: JsonValue }>): readonly JsonValue[] {
  let nested = value.item
  while (itemEnvelope(nested)) nested = nested.item
  return Array.isArray(nested) ? nested : [nested]
}

function looksLikeSchema(value: Readonly<Record<string, JsonValue>>): boolean {
  if (typeof value.$ref === 'string' || typeof value.$schema === 'string') return true
  if (typeof value.type === 'string' && ['array', 'boolean', 'integer', 'null', 'number', 'object', 'string'].includes(value.type)) return true
  return [...SCHEMA_ARRAYS, ...SCHEMA_MAPS, ...SCHEMA_VALUES, ...SCHEMA_BOOLEANS, ...SCHEMA_NUMBERS]
    .some((key) => Object.hasOwn(value, key))
}

function arraySchema(value: JsonValue | undefined): Readonly<Record<string, JsonValue>> | undefined {
  if (!isRecord(value)) return undefined
  if (value.type === 'array') return value
  for (const keyword of ['allOf', 'anyOf', 'oneOf'] as const) {
    if (!Array.isArray(value[keyword])) continue
    const selected = value[keyword].find((candidate) => isRecord(candidate) && candidate.type === 'array')
    if (isRecord(selected)) return selected as Readonly<Record<string, JsonValue>>
  }
  return undefined
}

function normalizeScalar(value: JsonValue, schema: JsonValue | undefined): JsonValue {
  if (typeof value !== 'string' || !isRecord(schema)) return value
  const types = schemaTypes(schema)
  if (types.has('boolean') && (value === 'true' || value === 'false')) return value === 'true'
  if (types.has('null') && value === 'null') return null
  if (types.has('integer') && /^-?(?:0|[1-9]\d*)$/.test(value)) {
    const parsed = Number(value)
    if (Number.isSafeInteger(parsed)) return parsed
  }
  if (types.has('number') && value.trim().length > 0) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return value
}

function schemaTypes(schema: Readonly<Record<string, JsonValue>>): ReadonlySet<string> {
  const types = new Set<string>()
  if (typeof schema.type === 'string') types.add(schema.type)
  if (Array.isArray(schema.type)) for (const type of schema.type) if (typeof type === 'string') types.add(type)
  for (const keyword of ['allOf', 'anyOf', 'oneOf'] as const) {
    if (!Array.isArray(schema[keyword])) continue
    for (const candidate of schema[keyword]) {
      if (!isRecord(candidate)) continue
      for (const type of schemaTypes(candidate as Readonly<Record<string, JsonValue>>)) types.add(type)
    }
  }
  return types
}

function propertySchema(schema: JsonValue | undefined, key: string): JsonValue | undefined {
  if (!isRecord(schema)) return undefined
  if (isRecord(schema.properties) && Object.hasOwn(schema.properties, key)) return schema.properties[key]
  for (const keyword of ['allOf', 'anyOf', 'oneOf'] as const) {
    if (!Array.isArray(schema[keyword])) continue
    for (const candidate of schema[keyword]) {
      const nested = propertySchema(candidate, key)
      if (nested !== undefined) return nested
    }
  }
  return undefined
}

function toolSchemas(tools: readonly JsonValue[]): ReadonlyMap<string, JsonValue> {
  const schemas = new Map<string, JsonValue>()
  for (const tool of tools) {
    if (!isRecord(tool) || typeof tool.name !== 'string') continue
    const schema = isRecord(tool.input) ? tool.input : isRecord(tool.parameters) ? tool.parameters : undefined
    if (schema !== undefined) schemas.set(tool.name, schema)
  }
  return schemas
}

type AddressSchema = Readonly<{
  description?: string
  nullable: boolean
}>

function addressSchema(value: JsonValue | undefined): AddressSchema | undefined {
  if (!isRecord(value)) return undefined
  if (isAddressObject(value)) {
    return Object.freeze({
      ...(typeof value.description === 'string' ? { description: value.description } : {}),
      nullable: false,
    })
  }
  const variants = Array.isArray(value.oneOf) ? value.oneOf : Array.isArray(value.anyOf) ? value.anyOf : undefined
  if (variants === undefined) return undefined
  const address = variants.find((variant) => isAddressObject(variant))
  const nullable = variants.some((variant) => isRecord(variant) && variant.type === 'null')
  if (!isRecord(address) || !nullable) return undefined
  return Object.freeze({
    ...(typeof value.description === 'string'
      ? { description: value.description }
      : typeof address.description === 'string'
        ? { description: address.description }
        : {}),
    nullable: true,
  })
}

function isAddressObject(value: JsonValue): boolean {
  if (!isRecord(value) || value.type !== 'object' || !isRecord(value.properties)) return false
  const fields = Object.keys(value.properties).sort()
  return fields.length === 2
    && fields[0] === 'block'
    && fields[1] === 'ref'
    && isRecord(value.properties.block)
    && value.properties.block.type === 'string'
    && isRecord(value.properties.ref)
    && value.properties.ref.type === 'string'
    && value.additionalProperties === false
}

function minimaxSchema(value: JsonValue): JsonValue {
  const address = addressSchema(value)
  if (address !== undefined) {
    const kinds = address.nullable ? ['block', 'ref', 'null'] : ['block', 'ref']
    return {
      type: 'object',
      description: [
        address.description ?? 'Berry BlockAddress.',
        'MiniMax wire form: kind block uses an exact BlockId; kind ref uses a RefName; kind null clears the address and uses an empty value.',
      ].join(' '),
      properties: {
        kind: { type: 'string', enum: kinds },
        value: { type: 'string', description: 'Exact BlockId, RefName, or an empty string when kind is null.' },
      },
      required: ['kind', 'value'],
      additionalProperties: false,
    }
  }
  if (Array.isArray(value)) return value.map(minimaxSchema)
  if (!isRecord(value)) return value
  return json(Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, minimaxSchema(nested)])))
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
      output.push({ role: 'tool', tool_call_id: call.call, content: providerResult(withoutCall(result)) })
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

function providerResult(content: LlmContent): JsonValue {
  const media: LlmMedia[] = []
  const visible = resultJson(content, media)
  const text = { type: 'text', text: canonicalJson(visible) }
  return media.length === 0 ? text.text : [text, ...media.map(providerMedia)]
}

function resultJson(content: LlmContent, media: LlmMedia[]): JsonValue {
  if (isMedia(content)) {
    media.push(content)
    return {
      kind: 'media',
      block: content.block,
      blob: content.blob,
      mediaType: content.mediaType,
      size: content.size,
    }
  }
  if (content === null || typeof content === 'string' || typeof content === 'boolean' || typeof content === 'number') return content
  if (Array.isArray(content)) return content.map((value) => resultJson(value, media))
  invariant(isRecord(content), 'invalid_llm_content')
  return Object.fromEntries(Object.entries(content).map(([key, value]) => [key, resultJson(value as LlmContent, media)]))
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

function providerTools(tools: readonly JsonValue[], minimax: boolean): JsonValue[] {
  return tools.map((value) => {
    invariant(isRecord(value) && typeof value.name === 'string', 'invalid_tool_descriptor')
    const parameters = isRecord(value.input) ? value.input : isRecord(value.parameters) ? value.parameters : { type: 'object' }
    return {
      type: 'function',
      function: {
        name: value.name,
        description: typeof value.description === 'string' ? value.description : '',
        parameters: minimax ? minimaxSchema(parameters) : parameters,
      },
    }
  })
}
