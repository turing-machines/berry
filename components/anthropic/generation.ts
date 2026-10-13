import {GenerationResource, type ModelAccess} from '../../machine/models/resource.ts'
import {presentInput} from '../../adapters/models/input.ts'
import {portableExchange} from '../../adapters/models/replay.ts'
import Anthropic from '@anthropic-ai/sdk'
import { transportError } from '../../adapters/models/transport.ts'
import { immutable, encode, type Json } from '../../machine/memory/value.ts'
import { normalizeUsage } from '../../adapters/models/usage.ts'
import { validateValue, type ToolDefinition, type Schema } from '../../machine/control/tool-definition.ts'
import type { ToolResult } from '../../machine/control/tool.ts'
import type { GenerationInput, GenerationResult, GenerationObservation} from '../../machine/models/generation.ts'
import {readToolChoice, supportsToolChoice} from '../../machine/models/tool-choice.ts'
import type {GenerationDescriptor} from '../../machine/models/descriptor.ts'
import { toolSchema, toolCall, outputSchema, outputInstructions, outputText, toolContent, budgetMessage, callNotification, portMessage } from '../../adapters/models/format.ts'
import { userContent } from './content.ts'
import {anthropicDialect} from './dialect.ts'
import {outputGrammar} from './output.ts'
import {plainDialect, type Dialect} from '../../adapters/models/dialect.ts'
import type { Clock } from '../../machine/control/clock.ts'
import type { Retry } from '../../machine/models/error.ts'
import { apiError, readRetry, waitForRetry } from '../../adapters/models/retry.ts'
import { recoverInference } from '../../adapters/models/recovery.ts'
import { ModelConstraintError } from '../../machine/models/constraints.ts'
import { contextError, inputLimit } from '../../machine/models/input.ts'

type Prepared = Readonly<{ body: Readonly<Record<string, Json>>; tools: readonly ToolDefinition[]; output?: Schema; retry?: Retry }>

export class AnthropicGeneration extends GenerationResource {
  static readonly endpoint = 'https://api.anthropic.com'
  readonly recover = recoverInference
  readonly definition: ToolDefinition = { name: 'generate', description: 'Generate the next response from a prepared model request.',
    input: { type: 'object' }, output: { type: 'object' } }
  readonly #client: Anthropic
  readonly #clock: Clock

  constructor(descriptor: GenerationDescriptor, key: string, send: typeof fetch, clock: Clock, access: ModelAccess) {
    super(descriptor, access)
    if (!key) throw new Error('Anthropic API key is required')
    if (descriptor.tool_choice?.includes('allowed_tools')) throw new Error('Anthropic Messages does not support allowed_tools without removing definitions')
    if (descriptor.operation !== 'generation' || descriptor.interaction !== 'request'
      || descriptor.input_modalities.some(modality => !['text', 'image', 'file'].includes(modality))
      || descriptor.output_modalities.join() !== 'text') {
      throw new Error('Unsupported Anthropic generation modalities')
    }
    this.#clock = clock
    this.#client = new Anthropic({ apiKey: key, authToken: null, baseURL: AnthropicGeneration.endpoint,
      fetch: send, fetchOptions: { redirect: 'error' }, maxRetries: 0, logLevel: 'off' })
  }

  prepare(input: GenerationInput, settings: Readonly<Record<string, Json>>, contextChanged = false): Json {
    validateValue(settings, this.descriptor.settings)
    if (Object.keys(settings).some(k => !['max_output_tokens', 'effort', 'temperature'].includes(k))) throw new Error('Unsupported Anthropic setting')
    const max = settings.max_output_tokens
    if (!Number.isSafeInteger(max) || typeof max !== 'number' || max < 1 || max > this.descriptor.max_output_tokens) {
      throw new Error('Invalid output token allowance')
    }
    if (settings.temperature !== undefined && (typeof settings.temperature !== 'number' || settings.temperature < 0 || settings.temperature > 1)) {
      throw new Error('Invalid temperature')
    }
    if (input.tools.length && !this.descriptor.tools || input.output && !this.descriptor.structured_output) throw new Error('Unsupported generation capability')
    const toolChoice = readToolChoice(input.toolChoice, input.tools)
    if (typeof toolChoice !== 'string' || !supportsToolChoice(this.descriptor.tool_choice, toolChoice)) {
      throw new Error(`Anthropic Messages does not support the requested tool_choice ${typeof toolChoice === 'string' ? toolChoice : toolChoice.type}; tool definitions cannot be removed`)
    }
    const content = (value: Json) => userContent(value, this.descriptor.input_modalities)
    const schema = input.output === undefined ? undefined : outputSchema(input.output)
    const wireSchema = schema && outputGrammar(schema)
    const instructions = outputInstructions(input.instructions, wireSchema === undefined ? schema : undefined)
    const messages: Json[] = []
    if (input.input !== undefined) messages.push({ role: 'user', content: content(presentInput(input.input,input.inputSchema)) })
    if (input.summary !== undefined) messages.push({ role: 'user', content: `Context summary (derived from earlier completed exchanges):\n${input.summary}` })
    let previous: GenerationObservation | undefined, budgeted = false
    for (const turn of input.turns) {
      for (const notification of turn.notifications ?? []) messages.push({role: 'user', content: toolContent(callNotification(notification), content)})
      for (const message of turn.messages ?? []) messages.push({ role: 'user', content: content(portMessage(message)) })
      if (turn.budget) messages.push({ role: 'user', content: budgetMessage(turn.budget, turn.observation, turn.callModes, previous, !budgeted) })
      budgeted ||= turn.budget !== undefined
      previous = turn.observation
      if (turn.replay === 'portable') {
        messages.push({role: 'user', content: toolContent(portableExchange(turn), content)})
        continue
      }
      if (!Array.isArray(turn.response.continuation)) throw new Error('Invalid Anthropic continuation')
      if (contextChanged && turn.response.continuation.some(block => block && typeof block === 'object' && !Array.isArray(block)
        && (block.type === 'thinking' || block.type === 'redacted_thinking'))) {
        throw new Error('Context edit cannot replay Anthropic thinking under a changed prefix')
      }
      messages.push({ role: 'assistant', content: turn.response.continuation })
      if (turn.results.length) messages.push({ role: 'user', content: turn.results.map(result => ({ type: 'tool_result', tool_use_id: result.id,
        is_error: !['completed', 'accepted'].includes(result.outcome.status), content: result.outcome.status === 'completed'
          ? result.outcome.content === '' ? '' : toolContent(result.outcome.content, content)
          : encode(result.outcome) })) })
    }
    for (const notification of input.notifications ?? []) messages.push({role: 'user', content: toolContent(callNotification(notification), content)})
    for (const message of input.messages ?? []) messages.push({ role: 'user', content: content(portMessage(message)) })
    if (input.budget) messages.push({ role: 'user', content: budgetMessage(input.budget, input.observation, input.callModes, previous, !budgeted) })
    // This protocol requires an initial user turn even without invocation input.
    // Use the authored instructions, never invent an invocation.
    const instructionsOnly = (messages[0] as { role?: string } | undefined)?.role !== 'user'
    if (instructionsOnly) messages.unshift({ role: 'user', content: instructions })
    const output_config: Record<string, Json> = {}
    if (settings.effort !== undefined) output_config.effort = settings.effort
    if (wireSchema) output_config.format = { type: 'json_schema', schema: wireSchema }
    const body = { model: this.descriptor.id, ...(instructionsOnly ? {} : { system: instructions }), messages, max_tokens: max,
      ...(settings.temperature === undefined ? {} : { temperature: settings.temperature }),
      ...(Object.keys(output_config).length ? { output_config } : {}),
      ...(toolChoice === 'none' && input.tools.length ? {tool_choice: {type: 'none'}} : {}),
      tools: input.tools.map(tool => {
        if (!/^[a-zA-Z0-9_-]{1,128}$/.test(tool.name)) throw new Error('Tool name is not supported by Anthropic')
        return { name: tool.name, description: tool.description, input_schema: anthropicDialect.tool(toolSchema(tool), tool.input?.document !== undefined).schema }
      }) }
    const retry = readRetry(input.retry)
    const prepared = immutable({ body, tools: input.tools, ...(input.output === undefined ? {} : { output: input.output }), ...(retry ? { retry } : {}) })
    ModelConstraintError.check(this.#capacity(prepared))
    return prepared
  }

  #capacity(request: Prepared) {
    const textual = JSON.parse(JSON.stringify(request.body, (_key, value) =>
      value && typeof value === 'object' && ['image', 'document'].includes(value.type) ? {type: value.type} : value)) as Json
    return inputLimit(textual, this.descriptor.context_length, request.body.max_tokens as number)
  }

  async execute(args: unknown, call: Readonly<{ id: string; signal: AbortSignal }>): Promise<ToolResult> {
    const request = immutable(args) as Prepared
    if (!request || !request.body || request.body.model !== this.descriptor.id || !Array.isArray(request.tools)) {
      return { isError: true, content: 'Invalid prepared model request' }
    }
    const matches = (dialect: Dialect) => encode(request.body.tools ?? []) === encode(request.tools.map(tool => ({
      name: tool.name, description: tool.description, input_schema: dialect.tool(toolSchema(tool), tool.input?.document !== undefined).schema,
    })))
    // Accepted older requests keep their exact wire schemas and decoder.
    const dialect = matches(anthropicDialect) ? anthropicDialect : matches(plainDialect) ? plainDialect : undefined
    if (!dialect) return {isError: true, content: 'Prepared tool schemas do not match the configured model dialect'}
    const overflow = this.#capacity(request)
    if (overflow) return {isError: true, content: overflow}
    await waitForRetry(request.retry, this.#clock, call.signal)
    let body: Record<string, Json>
    try {
      body = await this.#client.messages.create(request.body as unknown as Anthropic.MessageCreateParamsNonStreaming,
        { signal: call.signal }) as unknown as Record<string, Json>
    } catch (error) {
      call.signal.throwIfAborted()
      if (error instanceof Anthropic.APIError && error.status !== undefined) {
        if (error.status === 400 && /prompt is too long/i.test(JSON.stringify(error.error)))
          return {isError: true, content: contextError(this.descriptor.context_length)}
        return { isError: true, content: apiError('Anthropic', error.status, error.headers, this.#clock.now()) }
      }
      if (error instanceof Anthropic.APIConnectionError) return { isError: true, content: apiError('Anthropic', undefined) }
      throw transportError(error)
    }
    if (!body || !Array.isArray(body.content) || typeof body.stop_reason !== 'string') throw new Error('Malformed model response')
    let text = ''
    const calls: GenerationResult['calls'][number][] = []
    for (const value of body.content) {
      const block = value as Record<string, Json>
      if (!block || typeof block.type !== 'string') throw new Error('Malformed model content')
      if (block.type === 'text' && typeof block.text === 'string') text += block.text
      else if (block.type === 'tool_use') {
        if (typeof block.id !== 'string' || typeof block.name !== 'string') throw new Error('Malformed tool call')
        calls.push(toolCall(block.id, block.name, request.tools, () => {
          const tool = request.tools.find(tool => tool.name === block.name)!
          return dialect.tool(toolSchema(tool), tool.input?.document !== undefined).decode(block.input!)
        }))
      } else if (block.type !== 'thinking' && block.type !== 'redacted_thinking') throw new Error('Unsupported model content')
    }
    const status: GenerationResult['status'] = body.stop_reason === 'end_turn' ? 'completed'
      : body.stop_reason === 'tool_use' ? 'tool_calls' : body.stop_reason === 'refusal' ? 'refused' : 'incomplete'
    // Truncated tool arguments never authorize an action.
    if (status === 'completed' && calls.length) throw new Error('Inconsistent generation completion')
    if (status !== 'tool_calls') calls.length = 0
    let outputError: string | undefined
    if (status === 'completed' && request.output) {
      try { text = outputText(text, request.output) }
      catch (error) { outputError = (error as Error).message }
    }
    return { isError: false, content: { status, text, calls, continuation: body.content,
      ...(outputError ? {error: outputError} : {}),
      usage: normalizeUsage(body.usage ?? null, ['input_tokens', 'output_tokens'], ['cache_creation_input_tokens', 'cache_read_input_tokens']),
      metadata: { id: body.id ?? null, model: body.model ?? null, provider: 'anthropic', stop_reason: body.stop_reason },
      ...(status === 'incomplete' && body.stop_reason === 'max_tokens' ? { incomplete_details: { reason: 'max_output_tokens' } } : {}) } }
  }
}
