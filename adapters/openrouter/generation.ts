import OpenAI from 'openai'
import { immutable, encode, type Json } from '../../machine/history/value.ts'
import { normalizeUsage } from '../models/usage.ts'
import { validateValue, type ToolDefinition, type Schema } from '../../machine/control/tool-definition.ts'
import type { ToolResult } from '../../machine/control/tool.ts'
import type { Generation, GenerationInput, GenerationResult } from '../../machine/models/generation.ts'
import type { GenerationDescriptor } from '../../machine/models/catalog.ts'
import type { Clock } from '../../machine/control/clock.ts'
import type { Port } from '../../machine/ports/port.ts'
import { streamCompletion } from './stream.ts'
import { toolSchema, toolArgs, outputSchema, outputText } from '../models/format.ts'
import { userContent } from './content.ts'

type Prepared = Readonly<{ body: Readonly<Record<string, Json>>; tools: readonly ToolDefinition[]; output?: Schema }>

export class OpenRouterGeneration implements Generation {
  readonly definition: ToolDefinition = { name: 'generate', description: 'Generate the next response from a prepared model request.',
    input: { type: 'object' }, output: { type: 'object' } }
  readonly #descriptor: GenerationDescriptor
  readonly #client: OpenAI
  readonly #clock: Clock

  constructor(descriptor: GenerationDescriptor, key: string, send: typeof fetch, clock: Clock) {
    if (!key) throw new Error('OpenRouter API key is required')
    if (descriptor.provider !== 'openrouter' || descriptor.operation !== 'generation'
      || descriptor.input_modalities.some(modality => !['text', 'image', 'audio', 'video', 'file'].includes(modality))
      || descriptor.output_modalities.join() !== 'text') {
      throw new Error('Unsupported OpenRouter generation modalities')
    }
    this.#descriptor = immutable(descriptor)
    this.#clock = clock
    this.#client = new OpenAI({ apiKey: key, baseURL: 'https://openrouter.ai/api/v1', organization: null, project: null,
      fetch: send, fetchOptions: { redirect: 'error' }, maxRetries: 0, logLevel: 'off' })
  }

  prepare(input: GenerationInput, settings: Readonly<Record<string, Json>>, contextChanged = false): Json {
    validateValue(settings, this.#descriptor.settings)
    if (Object.keys(settings).some(k => !['max_output_tokens', 'effort', 'temperature'].includes(k))) throw new Error('Unsupported OpenRouter setting')
    const max = settings.max_output_tokens
    if (!Number.isSafeInteger(max) || typeof max !== 'number' || max < 1 || max > this.#descriptor.max_output_tokens) throw new Error('Invalid output token allowance')
    if (settings.temperature !== undefined && (typeof settings.temperature !== 'number' || settings.temperature < 0 || settings.temperature > 2)) throw new Error('Invalid temperature')
    if (input.tools.length && !this.#descriptor.tools || input.output && !this.#descriptor.structured_output) throw new Error('Unsupported generation capability')
    const content = (value: Json | undefined) => userContent(value, this.#descriptor.input_modalities)
    const messages: Json[] = [{ role: 'system', content: input.instructions }, { role: 'user', content: content(input.input) }]
    if (input.summary !== undefined) messages.push({ role: 'user', content: `Context summary (derived from earlier completed exchanges):\n${input.summary}` })
    for (const turn of input.turns) {
      for (const message of turn.messages ?? []) messages.push({ role: 'user', content: content(message.content) })
      const continuation = turn.response.continuation as Record<string, Json>
      if (!continuation || continuation.role !== 'assistant') throw new Error('Invalid OpenRouter continuation')
      if (contextChanged && (continuation.reasoning || Array.isArray(continuation.reasoning_details) && continuation.reasoning_details.length)) {
        throw new Error('Context edit cannot replay OpenRouter reasoning under a changed prefix')
      }
      messages.push(continuation)
      for (const result of turn.results) messages.push({ role: 'tool', tool_call_id: result.id,
        content: result.outcome.status === 'completed'
          ? typeof result.outcome.content === 'string' ? result.outcome.content : encode(result.outcome.content)
          : encode(result.outcome) })
    }
    for (const message of input.messages ?? []) messages.push({ role: 'user', content: content(message.content) })
    const streaming = this.#descriptor.interaction === 'stream'
    const files = messages.some(value => {
      const message = value as Record<string, Json>
      return Array.isArray(message.content) && message.content.some(part => part && typeof part === 'object' && 'type' in part && part.type === 'file')
    })
    const body = { model: this.#descriptor.id, messages, max_tokens: max, stream: streaming,
      ...(files ? { plugins: [{ id: 'file-parser', pdf: { engine: 'native' } }] } : {}),
      ...(streaming ? { stream_options: { include_usage: true } } : {}),
      provider: { require_parameters: true, allow_fallbacks: false },
      ...(settings.temperature === undefined ? {} : { temperature: settings.temperature }),
      ...(settings.effort === undefined ? {} : { reasoning: { effort: settings.effort } }),
      ...(input.output === undefined ? {} : { response_format: { type: 'json_schema', json_schema: {
        name: 'routine_output', strict: true, schema: outputSchema(input.output),
      } } }),
      ...(input.tools.length === 0 ? {} : { tools: input.tools.map(tool => {
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name)) throw new Error('Tool name is not supported by OpenRouter')
        return { type: 'function', function: { name: tool.name, description: tool.description, parameters: toolSchema(tool) } }
      }) }) }
    return immutable({ body, tools: input.tools, ...(input.output === undefined ? {} : { output: input.output }) })
  }

  async execute(args: unknown, call: Readonly<{ id: string; signal: AbortSignal; port?: Port }>): Promise<ToolResult> {
    const request = immutable(args) as Prepared
    if (!request || !request.body || request.body.model !== this.#descriptor.id || !Array.isArray(request.tools)
      || request.body.stream !== (this.#descriptor.interaction === 'stream')
      || request.body.stream && (!call.port || !this.#descriptor.port)) {
      return { isError: true, content: 'Invalid prepared model request' }
    }
    let body: Record<string, Json>
    try {
      // OpenRouter extensions remain in the prepared body and opaque response.
      // The SDK serializes them without filtering by its OpenAI-specific types.
      body = request.body.stream
        ? await streamCompletion(this.#client, request.body, { ...call, port: call.port! }, this.#clock, this.#descriptor.port!.limits.bytes)
        : await this.#client.chat.completions.create(request.body as unknown as OpenAI.ChatCompletionCreateParamsNonStreaming,
          { signal: call.signal }) as unknown as Record<string, Json>
    } catch (error) {
      if (error instanceof OpenAI.APIError && error.status !== undefined) {
        return { isError: true, content: `OpenRouter request failed with HTTP ${error.status}` }
      }
      throw error
    }
    if (body?.error) return { isError: true, content: 'OpenRouter returned a generation error' }
    if (!body || !Array.isArray(body.choices) || body.choices.length !== 1) throw new Error('Malformed model response')
    const choice = body.choices[0] as Record<string, Json>
    const message = choice?.message as Record<string, Json>
    if (!message || message.role !== 'assistant' || typeof choice.finish_reason !== 'string') throw new Error('Malformed model response')
    let text = message.content === null || message.content === undefined ? '' : message.content
    if (typeof text !== 'string') throw new Error('Unsupported model content')
    const status: GenerationResult['status'] = message.refusal || choice.finish_reason === 'content_filter' ? 'refused'
      : choice.finish_reason === 'stop' ? 'completed' : choice.finish_reason === 'tool_calls' ? 'tool_calls' : 'incomplete'
    const calls: { id: string; name: string; args?: Json }[] = []
    if (status === 'tool_calls') {
      if (!Array.isArray(message.tool_calls)) throw new Error('Malformed tool calls')
      for (const value of message.tool_calls) {
        const native = value as Record<string, Json>
        const fn = native?.function as Record<string, Json>
        if (!native || native.type !== 'function' || typeof native.id !== 'string' || !fn || typeof fn.name !== 'string' || typeof fn.arguments !== 'string') {
          throw new Error('Malformed tool call')
        }
        const tool = request.tools.find(tool => tool.name === fn.name)
        if (!tool) return { isError: true, content: 'Model requested a tool that was not offered' }
        let args: Json | undefined
        try { args = toolArgs(tool, JSON.parse(fn.arguments) as Json) }
        catch { return { isError: true, content: 'Model tool arguments do not match the offered schema' } }
        calls.push({ id: native.id, name: fn.name, ...(args === undefined ? {} : { args }) })
      }
    } else if (status === 'completed' && Array.isArray(message.tool_calls) && message.tool_calls.length) {
      throw new Error('Inconsistent generation completion')
    }
    if (status === 'completed' && request.output) {
      try { text = outputText(text, request.output) }
      catch { return { isError: true, content: 'Model output does not satisfy the requested schema' } }
    }
    return { isError: false, content: { status, text, calls, continuation: message,
      usage: normalizeUsage(body.usage ?? null, ['prompt_tokens', 'completion_tokens']),
      metadata: { id: body.id ?? null, model: body.model ?? null, provider: body.provider ?? null } } }
  }
}
