import {GenerationResource, type ModelAccess} from '../../machine/models/resource.ts'
import {presentInput} from '../../adapters/models/input.ts'
import {portableExchange} from '../../adapters/models/replay.ts'
import OpenAI from 'openai'
import { immutable, encode, type Json } from '../../machine/memory/value.ts'
import { normalizeUsage } from '../../adapters/models/usage.ts'
import { validateValue, type ToolDefinition, type Schema } from '../../machine/control/tool-definition.ts'
import type { ToolResult } from '../../machine/control/tool.ts'
import type { GenerationInput, GenerationResult, GenerationObservation} from '../../machine/models/generation.ts'
import {readToolChoice, supportsToolChoice, type ToolChoice} from '../../machine/models/tool-choice.ts'
import {isObject} from '../../utils/object.ts'
import type {GenerationDescriptor} from '../../machine/models/descriptor.ts'
import type { Clock } from '../../machine/control/clock.ts'
import type { Port } from '../../machine/ports/port.ts'
import { streamCompletion, StreamError } from './stream.ts'
import { transportError } from '../../adapters/models/transport.ts'
import { errorDiagnostic } from '../../utils/error.ts'
import { toolSchema, toolCall, markupCall, outputSchema, outputInstructions, outputText, toolContent, budgetMessage, callNotification, portMessage } from '../../adapters/models/format.ts'
import { modelJson } from '../../adapters/models/json-text.ts'
import { userContent } from './content.ts'
import { replayContinuation } from './continuation.ts'
import { readRetry, waitForRetry } from '../../adapters/models/retry.ts'
import { recoverInference } from '../../adapters/models/recovery.ts'
import { generationError, responseError } from './error.ts'
import type { Retry } from '../../machine/models/error.ts'
import { plainDialect, type Dialect } from '../../adapters/models/dialect.ts'
import { anthropicDialect } from '../anthropic/dialect.ts'
import { ModelConstraintError } from '../../machine/models/constraints.ts'
import { contextError, inputLimit } from '../../machine/models/input.ts'
import {providerRouting} from './routing.ts'
import {StreamTimeout, streamTimeouts, type StreamTimeouts} from './timeout.ts'
import {outputGrammar} from './output.ts'

type Prepared = Readonly<{ body: Readonly<Record<string, Json>>; tools: readonly ToolDefinition[]; output?: Schema; retry?: Retry; stream_timeout?: StreamTimeouts }>

export class OpenRouterGeneration extends GenerationResource {
  static readonly endpoint = 'https://openrouter.ai/api/v1'
  readonly recover = recoverInference
  readonly definition: ToolDefinition = { name: 'generate', description: 'Generate the next response from a prepared model request.',
    input: { type: 'object' }, output: { type: 'object' } }
  readonly #client: OpenAI
  readonly #clock: Clock
  readonly #dialect: Dialect

  constructor(descriptor: GenerationDescriptor, key: string, send: typeof fetch, clock: Clock, access: ModelAccess, dialect: Dialect = plainDialect) {
    super(descriptor, access)
    if (!key) throw new Error('OpenRouter API key is required')
    if (descriptor.operation !== 'generation'
      || descriptor.input_modalities.some(modality => !['text', 'image', 'audio', 'video', 'file'].includes(modality))
      || descriptor.output_modalities.join() !== 'text') {
      throw new Error('Unsupported OpenRouter generation modalities')
    }
    this.#clock = clock
    this.#dialect = dialect
    this.#client = new OpenAI({ apiKey: key, baseURL: OpenRouterGeneration.endpoint, organization: null, project: null,
      fetch: send, fetchOptions: { redirect: 'error' }, maxRetries: 0, timeout: 1800000, logLevel: 'off',
      defaultHeaders: {'X-OpenRouter-Metadata': 'enabled'} })
  }

  prepare(input: GenerationInput, settings: Readonly<Record<string, Json>>, contextChanged = false): Json {
    validateValue(settings, this.descriptor.settings)
    if (Object.keys(settings).some(k => !['max_output_tokens', 'effort', 'temperature', 'extra_body', 'stream_timeout'].includes(k))) throw new Error('Unsupported OpenRouter setting')
    if (settings.extra_body !== undefined) validateValue(settings.extra_body,
      {type: 'object', properties: {provider: {type: 'object'}}, required: ['provider'], additionalProperties: false})
    const routing = providerRouting((settings.extra_body as {provider: Json} | undefined)?.provider, this.#routingSchema())
    const timeout = this.descriptor.interaction === 'stream' ? streamTimeouts(settings.stream_timeout) : undefined
    if (!timeout && settings.stream_timeout !== undefined) throw new Error('Stream timeouts require streaming interaction')
    const max = settings.max_output_tokens
    if (!Number.isSafeInteger(max) || typeof max !== 'number' || max < 1 || max > this.descriptor.max_output_tokens) throw new Error('Invalid output token allowance')
    if (settings.temperature !== undefined && (typeof settings.temperature !== 'number' || settings.temperature < 0 || settings.temperature > 2)) throw new Error('Invalid temperature')
    if (input.tools.length && !this.descriptor.tools || input.output && !this.descriptor.structured_output) throw new Error('Unsupported generation capability')
    const toolChoice = this.#toolChoice(readToolChoice(input.toolChoice, input.tools), routing)
    const content = (value: Json) => userContent(value, this.descriptor.input_modalities)
    const schema = input.output === undefined ? undefined : outputSchema(input.output)
    // The output contract describes the final answer, not intermediate tool use.
    // A wire grammar applies to this entire response and can suppress tool calls
    // (and change serving-route eligibility). Keep final validation locally;
    // Constrain the wire only for tool-free text requests. Independent media
    // and schema capabilities do not establish their combined serving route.
    const instructions = outputInstructions(input.instructions, schema)
    const messages: Json[] = [{ role: 'system', content: instructions }]
    if (input.input !== undefined) messages.push({ role: 'user', content: content(presentInput(input.input,input.inputSchema)) })
    if (input.summary !== undefined) messages.push({ role: 'user', content: `Context summary (derived from earlier completed exchanges):\n${input.summary}` })
    let previous: GenerationObservation | undefined, budgeted = false
    for (const turn of input.turns) {
      for (const notification of turn.notifications ?? []) messages.push({role: 'user', content: content(callNotification(notification))})
      for (const message of turn.messages ?? []) messages.push({ role: 'user', content: content(portMessage(message)) })
      if (turn.budget) messages.push({ role: 'user', content: budgetMessage(turn.budget, turn.observation, turn.callModes, previous, !budgeted) })
      budgeted ||= turn.budget !== undefined
      previous = turn.observation
      if (turn.replay === 'portable') {
        messages.push({role: 'user', content: content(portableExchange(turn))})
        continue
      }
      const continuation = turn.response.continuation as Record<string, Json>
      if (!continuation || continuation.role !== 'assistant') throw new Error('Invalid OpenRouter continuation')
      // Plain reasoning text is replayable data. Encrypted, signed or unknown
      // detail blocks can depend on the old prefix and must not cross an edit.
      if (contextChanged && continuation.reasoning_details != null
        && (!Array.isArray(continuation.reasoning_details) || continuation.reasoning_details.some(detail =>
          !detail || typeof detail !== 'object' || Array.isArray(detail) || detail.type !== 'reasoning.text'
          || typeof detail.text !== 'string' || Object.keys(detail).some(key => !['type', 'text', 'format', 'index'].includes(key))))) {
        throw new Error('Context edit cannot replay OpenRouter reasoning under a changed prefix')
      }
      messages.push(replayContinuation(turn))
      for (const result of turn.results) messages.push({ role: 'tool', tool_call_id: result.id,
        content: result.outcome.status === 'completed'
          ? result.outcome.content === '' ? '' : toolContent(result.outcome.content, content)
          : encode(result.outcome) })
    }
    for (const notification of input.notifications ?? []) messages.push({role: 'user', content: content(callNotification(notification))})
    for (const message of input.messages ?? []) messages.push({ role: 'user', content: content(portMessage(message)) })
    if (input.budget) messages.push({ role: 'user', content: budgetMessage(input.budget, input.observation, input.callModes, previous, !budgeted) })
    const streaming = this.descriptor.interaction === 'stream'
    const files = messages.some(value => {
      const message = value as Record<string, Json>
      return Array.isArray(message.content) && message.content.some(part => part && typeof part === 'object' && 'type' in part && part.type === 'file')
    })
    const media = messages.some(value => {
      const message = value as Record<string, Json>
      return Array.isArray(message.content) && message.content.some(part => part && typeof part === 'object' && 'type' in part && part.type !== 'text')
    })
    const wireSchema = input.tools.length === 0 && !media && schema ? outputGrammar(schema, this.descriptor.id) : undefined
    const plugins: Json[] = files ? [{ id: 'file-parser', pdf: { engine: 'native' } }] : []
    if (wireSchema && !streaming) plugins.push({ id: 'response-healing' })
    const body = { model: this.descriptor.id, messages, max_tokens: max, stream: streaming,
      ...(plugins.length ? { plugins } : {}),
      ...(streaming ? { stream_options: { include_usage: true } } : {}),
      provider: routing,
      ...(settings.temperature === undefined ? {} : { temperature: settings.temperature }),
      ...(settings.effort === undefined ? {} : { reasoning: { effort: settings.effort } }),
      ...(wireSchema === undefined ? {} : { response_format: { type: 'json_schema', json_schema: {
        name: 'routine_output', strict: true, schema: wireSchema,
      } } }),
      ...(input.tools.length === 0 ? {} : { tools: this.#tools(input.tools) }),
      ...(input.tools.length && toolChoice !== 'auto' ? {tool_choice: toolChoice} : {}) }
    const retry = readRetry(input.retry)
    const prepared = immutable({ body, tools: input.tools, ...(input.output === undefined ? {} : { output: input.output }),
      ...(retry ? { retry } : {}), ...(timeout ? {stream_timeout: timeout} : {}) })
    ModelConstraintError.check(this.#capacity(prepared))
    return prepared
  }

  #capacity(request: Prepared) {
    const textual = JSON.parse(JSON.stringify(request.body, (_key, value) =>
      value && typeof value === 'object' && ['image_url', 'video_url', 'input_audio', 'file'].includes(value.type)
        ? {type: value.type} : value)) as Json
    return inputLimit(textual, this.descriptor.context_length, request.body.max_tokens as number)
  }

  #routingSchema(): Schema | undefined { return this.descriptor.settings.properties?.extra_body?.properties?.provider }

  #toolChoice(choice: ToolChoice, routing: Readonly<Record<string, Json>>): Json {
    const mode = typeof choice === 'string' ? choice : choice.type
    if (!supportsToolChoice(this.descriptor.tool_choice, mode)) {
      throw new Error(`This OpenRouter connection does not support tool_choice ${mode}; tool definitions cannot be removed`)
    }
    if (typeof choice === 'object' && (!this.descriptor.id.startsWith('openai/')
      || !Array.isArray(routing.only) || routing.only.length !== 1 || routing.only[0] !== 'openai'
      || routing.allow_fallbacks !== false)) {
      throw new Error('OpenRouter allowed_tools requires the verified OpenAI route with only: [openai] and allow_fallbacks: false')
    }
    return typeof choice === 'string' ? choice : {type: 'allowed_tools', mode: 'auto', tools: choice.tools.map(name => ({type: 'function', name}))}
  }

  async execute(args: unknown, call: Readonly<{ id: string; signal: AbortSignal; port?: Port }>): Promise<ToolResult> {
    const request = immutable(args) as Prepared
    if (!request || !request.body || request.body.model !== this.descriptor.id || !Array.isArray(request.tools)
      || request.body.stream !== (this.descriptor.interaction === 'stream')
      || request.body.stream && (!call.port || !this.descriptor.port)) {
      return { isError: true, content: 'Invalid prepared model request' }
    }
    // Accepted requests from before the explicit opt-out keep their exact wire
    // form on recovery. New preparation always preserves optional arguments.
    const matches = (dialect: Dialect) => [true, false].some(explicit => encode(request.body.tools ?? []) === encode(this.#tools(request.tools, explicit, dialect)))
    const dialect = matches(this.#dialect) ? this.#dialect
      : this.#dialect === anthropicDialect && matches(plainDialect) ? plainDialect : undefined
    if (!dialect) {
      return { isError: true, content: 'Prepared tool schemas do not match the configured model dialect' }
    }
    if (encode(request.body.provider) !== encode(providerRouting(request.body.provider, this.#routingSchema()))) {
      return {isError: true, content: 'Invalid prepared provider routing'}
    }
    // Validate the retained mask before IO too. OpenRouter Chat uses the flat
    // Responses spelling here; its nested OpenAI Chat spelling can be ignored.
    try {
      const wire = request.body.tool_choice === undefined ? 'auto' : request.body.tool_choice
      const mask = readToolChoice(isObject(wire)
        ? {type: 'allowed_tools', tools: (Array.isArray(wire.tools) ? wire.tools.map(tool => isObject(tool) ? tool.name : null) : null) as string[]}
        : wire as ToolChoice, request.tools)
      if (encode(wire) !== encode(this.#toolChoice(mask, request.body.provider as Record<string, Json>))) throw new Error('Noncanonical mask')
    } catch {
      return {isError: true, content: 'Invalid prepared tool choice'}
    }
    // Binary media size is not its model token cost. Capability admission has
    // already checked it; only textual context participates in this estimate.
    const overflow = this.#capacity(request)
    if (overflow) return {isError: true, content: overflow}
    await waitForRetry(request.retry, this.#clock, call.signal, call.port)
    const timeout = request.body.stream ? new StreamTimeout(streamTimeouts(request.stream_timeout), this.#clock, call.signal) : undefined
    let response
    try {
      // OpenRouter extensions remain in the prepared body and opaque response.
      // The SDK serializes them without filtering by its OpenAI-specific types.
      response = request.body.stream
        ? await timeout!.wait(() => this.#client.chat.completions.create(request.body as unknown as OpenAI.ChatCompletionCreateParamsStreaming, { signal: timeout!.signal }))
        : await this.#client.chat.completions.create(request.body as unknown as OpenAI.ChatCompletionCreateParamsNonStreaming,
          { signal: call.signal })
    } catch (error) {
      call.signal.throwIfAborted()
      if (error instanceof OpenAI.APIError && error.status !== undefined) {
        if (error.status === 400 && /context_length_exceeded|maximum context length|prompt is too long/i.test(JSON.stringify(error.error)))
          return {isError: true, content: contextError(this.descriptor.context_length)}
      }
      const failure = generationError(error, this.#clock.now())
      // Without an HTTP response, keep the sanitized transport cause beside the retry
      // evidence: a reset, a name-resolution failure and a timeout are different facts.
      if (failure) return { isError: true, content: failure.error.status === null
        ? { ...failure, diagnostic: errorDiagnostic(transportError(error)) } : failure }
      throw transportError(error)
    }
    // Partial tool proposals never execute. Recognized API/transport failures
    // before publication/terminal evidence use the common recorded retry policy.
    const decoder = this.#dialect.text()
    let body: Record<string, Json>
    try { body = request.body.stream
      ? await streamCompletion(response as AsyncIterable<unknown> & { controller: AbortController }, { ...call, port: call.port! }, this.#clock, this.descriptor.port!.limits.bytes, decoder, timeout!)
      : response as unknown as Record<string, Json>
    } catch (error) {
      call.signal.throwIfAborted()
      if (!(error instanceof StreamError) || !error.response) throw error
      return { isError: true, content: { ...error.response, metadata: error.metadata, diagnostic: errorDiagnostic(error) } }
    }
    if (body?.error) {
      // A contradictory completion/error envelope is not permission to replay
      // inference. Only an unambiguous API failure enters the retry policy.
      return { isError: true, content: (!body.choices ? responseError(body.error, undefined, this.#clock.now()) : undefined)
        ?? 'OpenRouter returned a generation error' }
    }
    if (!body || !Array.isArray(body.choices) || body.choices.length !== 1) throw new Error('Malformed model response')
    const choice = body.choices[0] as Record<string, Json>
    const message = choice?.message as Record<string, Json>
    if (!message || message.role !== 'assistant' || typeof choice.finish_reason !== 'string') throw new Error('Malformed model response')
    const rawText = message.content === null || message.content === undefined ? '' : message.content
    if (typeof rawText !== 'string') throw new Error('Unsupported model content')
    if (!request.body.stream) { decoder.write(rawText); decoder.finish() }
    let text = decoder.value
    // Leaked markup is a proposal the route left unparsed: a refused call beside
    // any calls it did parse, never a representation failure to regenerate.
    const markup = message.refusal || choice.finish_reason === 'content_filter' ? undefined : decoder.markup
    const status: GenerationResult['status'] = message.refusal || choice.finish_reason === 'content_filter' ? 'refused' : markup ? 'tool_calls' : decoder.error ? 'incomplete'
      : choice.finish_reason === 'stop' ? 'completed' : choice.finish_reason === 'tool_calls' ? 'tool_calls' : 'incomplete'
    const calls: GenerationResult['calls'][number][] = []
    if (status === 'tool_calls') {
      if (!Array.isArray(message.tool_calls) && !markup) throw new Error('Malformed tool calls')
      if (markup) calls.push(markupCall(markup, request.tools))
      for (const value of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        const native = value as Record<string, Json>
        const fn = native?.function as Record<string, Json>
        if (!native || native.type !== 'function' || typeof native.id !== 'string' || !fn || typeof fn.name !== 'string' || typeof fn.arguments !== 'string') {
          throw new Error('Malformed tool call')
        }
        calls.push(toolCall(native.id, fn.name, request.tools, () => {
          const tool = request.tools.find(tool => tool.name === fn.name)!
          return dialect.tool(toolSchema(tool)).decode(modelJson(fn.arguments as string))
        }))
      }
    } else if (status === 'completed' && Array.isArray(message.tool_calls) && message.tool_calls.length) {
      throw new Error('Inconsistent generation completion')
    }
    // Only a received, normally terminated response permits representation
    // feedback. An unknown finish reason remains incomplete without retry.
    let outputError = status === 'incomplete' && ['stop', 'tool_calls'].includes(choice.finish_reason)
      ? decoder.error : undefined
    const representation = markup ? undefined : decoder.error
    if (status === 'completed' && request.output) {
      try { text = outputText(text, request.output) }
      catch (error) { outputError = (error as Error).message }
    }
    return { isError: false, content: { status, text, calls, continuation: message,
      ...(outputError ? {error: outputError} : {}),
      usage: normalizeUsage(body.usage ?? null, ['prompt_tokens', 'completion_tokens']),
      metadata: { id: body.id ?? null, model: body.model ?? null, provider: body.provider ?? null, finish_reason: choice.finish_reason,
        ...(body.openrouter_metadata == null ? {} : {routing: body.openrouter_metadata}),
        ...(representation ? { error: representation } : {}) },
      ...(status === 'incomplete' && choice.finish_reason === 'length' ? { incomplete_details: { reason: 'max_output_tokens' } } : {}) } }
  }

  #tools(tools: readonly ToolDefinition[], explicitMode = true, dialect = this.#dialect): Json[] {
    return tools.map(tool => {
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name)) throw new Error('Tool name is not supported by OpenRouter')
      return { type: 'function', function: { name: tool.name, description: tool.description,
        // A gateway may use Responses upstream, where an omitted strict field
        // can make every property required. Berry validates the original schema.
        ...(explicitMode ? {strict: false} : {}),
        parameters: dialect.tool(toolSchema(tool)).schema } }
    })
  }
}
