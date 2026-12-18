import {boundedResponse} from '../../http/bounded-response.ts'
import {GenerationResponseError} from '../generation-response-error.ts'
import {inputCapacity} from '../../../runtime/models/usage.ts'
import {epochEvidence} from '../../../runtime/models/epoch.ts'
import {providerRefusal, streamIdleTimeoutMs, streamRefusal} from '../provider-refusal.ts'
import {ModelFunctions, toolResponseText} from '../model-functions.ts'
import {GenerationPrefix} from '../generation-prefix.ts'
import type AnthropicSDK from '@anthropic-ai/sdk'
import {validateTurns, type GenerationInput} from '../../../runtime/models/generation.ts'
import type {GenerationResult} from '../../../runtime/models/generation-result.ts'
import {finalAnswerOnly, turnNotice, type TurnObservation} from '../../../runtime/models/turn-observation.ts'
import {toolResponse, type ToolCall, type ToolResult} from '../../../runtime/models/tool-result.ts'
import type {Content} from '../../../runtime/memory/content.ts'
import {ValueBytesExceeded, type Value} from '../../../runtime/memory/value.ts'
import {Contract} from '../../../runtime/linking/contract.ts'
import type {BindingDefinition} from '../../../runtime/linking/binding.ts'
import type {Executor, InvocationContext} from '../../../runtime/control/executor.ts'
import {hasKeys, isObject, sameValue} from '../../../utils/object.ts'
import type {Logger} from '../../../utils/log.ts'
import {envelopeSchema} from '../../../utils/json-schema.ts'
import {generationOutput, publishStreamText, structuredOutput} from '../generation-output.ts'
import {modelAccessRefused, modelConfiguration, type ModelAccess} from '../access.ts'
import {GenerationContract, type GenerationConfiguration} from '../generation-contract.ts'
import {fundingRefused, type ModelFunding} from '../funding.ts'
import {userContent} from './content.ts'
import {generationMedia} from '../generation-media.ts'
import {Completion} from './completion.ts'

const configuration = GenerationContract.selection(67108864, {
  inputModalities: {type: 'array', uniqueItems: true, items: {enum: ['text', 'image', 'file']}},
})

export class AnthropicGeneration implements Executor {
  readonly #body: Content
  readonly #selected: GenerationConfiguration
  readonly #contract: GenerationContract
  readonly #key: ModelAccess['key']
  readonly #send: typeof fetch
  readonly #admit: ModelFunding | undefined
  readonly #log: Logger | undefined

  constructor(selected: Omit<GenerationConfiguration, 'access'>, access: ModelAccess, send: typeof fetch = fetch, log?: Logger, admit?: ModelFunding) {
    this.#admit = admit
    this.#body = modelConfiguration(selected, access, configuration, 16384)
    this.#selected = this.#body.value as GenerationConfiguration
    this.#contract = new GenerationContract(this.#selected, {
      temperature: {type: 'number', minimum: 0, maximum: 1}, effort: {type: 'string', minLength: 1},
    }, 32768)
    this.#key = access.key.bind(access)
    this.#log = log?.scope('anthropic.generation')
    this.#send = async (input, init) => {
      if (String(input instanceof Request ? input.url : input) !== 'https://api.anthropic.com/v1/messages' || init?.method !== 'POST') {
        throw new Error('Unexpected generation destination')
      }
      const response = await send(input, init)
      return response.ok ? response : boundedResponse(response, this.#selected.responseBytes, 'Generation response exceeds byte capacity', this.#log)
    }
  }

  binding(id: string): BindingDefinition {return {id, body: this.#body.value, ...this.#contract.definition, executor: this}}
  validate(body: Content): void {if (body.ref !== this.#body.ref) throw new Error('Generation binding changed')}

  async execute(ctx: InvocationContext): ReturnType<Executor['execute']> {
    const log = this.#log?.with({rootId: ctx.sessionId, executionId: ctx.threadId, callId: ctx.id})
    let input: GenerationInput, functions: ModelFunctions, prefix: string, output: Contract, body: Value
    try {
      input = this.#contract.request(ctx.input)
      functions = new ModelFunctions(input.tools, {...(input.deferredTools && {deferredTools: input.deferredTools}), deferTools: true})
      output = new Contract({output: input.output}, this.#selected.responseBytes)
      const projection = await generationMedia(input, this.#selected.inputModalities, this.#selected.requestBytes, ctx, userContent)
      const request = this.#messages(projection.input, functions, output, userContent(projection.content), projection.media)
      prefix = request.prefix
      body = await projection.files.prepare(this.#request(input, functions, request.messages), log)
    } catch (error) {
      ctx.signal.throwIfAborted()
      return GenerationContract.refused(error, log, this.#selected.requestBytes)
    }
    ctx.signal.throwIfAborted()
    let key: string
    try {key = await this.#key(ctx.signal)} catch {
      log?.emit('warn', 'generation.access.refused', {outcome: 'failed'})
      return modelAccessRefused
    }
    ctx.signal.throwIfAborted()
    const {default: Anthropic} = await import('@anthropic-ai/sdk')
    const client = new Anthropic({apiKey: key, authToken: null, baseURL: 'https://api.anthropic.com', maxRetries: 0,
      logLevel: 'off', fetch: this.#send, fetchOptions: {redirect: 'error'}})
    const completion = new Completion(this.#selected.responseModel, this.#selected.responseBytes)
    using receipt = await this.#admit?.(ctx, Number((body as Record<string, Value>).max_tokens))
    if (receipt === null) return fundingRefused
    const request = new AbortController()
    let opened = false, phase = 'connect', streamed = ''
    let timer = setTimeout(() => request.abort('first_data_timeout'), streamIdleTimeoutMs)
    const armIdle = () => {
      clearTimeout(timer)
      timer = setTimeout(() => request.abort('idle_timeout'), streamIdleTimeoutMs)
    }
    log?.emit('debug', 'generation.dispatch', {count: input.turns.length})
    try {
      // Buffered results and explicit publication share one bounded request.
      // The SDK owns the wire protocol; it neither retries nor changes schemas.
      const stream = await client.messages.create(body as unknown as AnthropicSDK.MessageCreateParamsStreaming,
        {signal: AbortSignal.any([ctx.signal, request.signal])})
      opened = true
      phase = 'receive'
      for await (const event of stream) {
        armIdle()
        phase = 'decode'
        const text = completion.append(event)
        if (completion.finished) break
        phase = 'receive'
        if (input.stream && text) {
          streamed += text
          ctx.stream?.(text)
        }
      }
      request.signal.throwIfAborted()
      phase = 'finish'
      if (!completion.finished) throw new Error('Generation ended without a terminal response')
    } catch (error) {
      ctx.signal.throwIfAborted()
      if (phase === 'decode' || error instanceof ValueBytesExceeded) return {status: 'failed', value: {...GenerationResponseError.failure(error), usage: completion.usage}}
      const refusal = error instanceof Anthropic.APIError && providerRefusal(error.status, error.error, 'Provider refused generation request', error.headers, opened)
      if (refusal) {
        if (!opened) await receipt?.settle(null)
        log?.emit('warn', 'generation.refused', {outcome: 'failed', statusCode: error.status})
        return refusal
      }
      return streamRefusal('Anthropic', error, phase, request.signal, opened, ctx.attempt, log)
    } finally {clearTimeout(timer); request.abort()}
    await receipt?.settle(completion.terminalUsage)
    try {
      const {content, usage} = completion.result()
      const result: GenerationResult = {...this.#project(content, input, functions, output), ...inputCapacity(this.#selected.contextTokens, Number((body as Record<string, Value>).max_tokens)), usage,
        state: {binding: this.#body.ref, prefix, content}}
      this.#contract.output(result)
      if (input.stream && streamed) await publishStreamText(ctx.io.write, ctx.valueBytes, streamed)
      log?.emit('debug', 'generation.completed', {outcome: 'completed', count: result.calls.length})
      return {status: 'completed', value: result}
    } catch (error) {
      const problem = GenerationResponseError.failure(error)
      log?.emit('warn', 'generation.invalid', {outcome: 'failed', reason: problem.error})
      return {status: 'failed', value: {...problem, usage: completion.usage}}
    }
  }

  #request(input: GenerationInput, functions: ModelFunctions, messages: readonly Value[]): Value {
    const output = {
      ...(input.config.effort === undefined ? {} : {effort: input.config.effort}),
      ...(structuredOutput(input.output) ? {format: {type: 'json_schema', schema: envelopeSchema(input.output, 'result')}} : {}),
    }
    return {model: this.#selected.model, system: input.instructions, messages, stream: true,
      cache_control: {type: 'ephemeral'},
      max_tokens: input.config.max_output_tokens ?? this.#selected.maxOutputTokens,
      ...(input.config.temperature === undefined ? {} : {temperature: input.config.temperature}),
      ...(Object.keys(output).length ? {output_config: output} : {}),
      ...(input.tools.length && finalAnswerOnly(input) ? {tool_choice: {type: 'none'}} : {}),
      ...(input.tools.length ? {tools: [
        ...(functions.hasDeferred ? [{type: 'tool_search_tool_bm25_20251119', name: 'tool_search_tool_bm25'}] : []),
        ...Array.from(functions.declarations, ([name, tool]) => ({
          name, description: tool.description, input_schema: tool.parameters,
          ...(tool.deferred && {defer_loading: true}),
        })),
      ]} : {}),
    }
  }

  #messages(input: GenerationInput, functions: ModelFunctions, output: Contract, content: Value, media: ReadonlyMap<ToolResult, Value>) {
    const portable = validateTurns(input)
    const messages = new GenerationPrefix(input, functions, this.#selected.requestBytes, input.instructions)
    messages.push({role: 'user', content})
    const evidence = epochEvidence(input.epoch)
    if (evidence) messages.push({role: 'user', content: JSON.stringify(evidence)})
    const notify = (observation: TurnObservation) => {
      const notice = turnNotice(observation)
      if (notice) messages.push({role: 'user', content: notice})
      for (const result of observation.notifications) if (media.has(result)) messages.push({role: 'user', content: media.get(result)!})
    }
    const results = (items: readonly ToolResult[], calls: readonly {id: string}[]) => {
      if (items.length) messages.push({role: 'user', content: items.map((result, index) => {
        const text = toolResponseText(result)
        const blocks = media.get(result)
        return {type: 'tool_result', tool_use_id: calls[index]!.id,
          is_error: result.outcome !== null && result.outcome.status !== 'completed',
          content: Array.isArray(blocks) ? [{type: 'text', text}, ...blocks] : text}
      })})
    }
    for (const [turnIndex, turn] of input.turns.entries()) {
      notify(turn)
      if (turnIndex < portable) {
        const {text, wireCalls} = functions.portable(turn.response, turnIndex)
        if (wireCalls) {
          const blocks: Value[] = [
            ...(text ? [{type: 'text', text}] : []),
            ...wireCalls.map(call => ({
              type: 'tool_use', id: call.id,
              name: call.name, input: call.arguments,
            })),
          ]
          if (blocks.length) messages.push({role: 'assistant', content: blocks})
          results(turn.results, wireCalls)
        } else {
          messages.push({role: 'assistant', content: text})
          if (turn.results.length) {
            messages.push({role: 'user', content: JSON.stringify({toolResults: turn.results.map(toolResponse)})})
            for (const result of turn.results) if (media.has(result)) messages.push({role: 'user', content: media.get(result)!})
          }
        }
        continue
      }
      const stateContent = messages.verify(turn.response.state, this.#body.ref, 'content')
      const projected = this.#project(stateContent, input, functions, output)
      if (!sameValue(projected, {content: turn.response.content, calls: turn.response.calls})) throw new Error('Incoherent tool exchange')
      messages.push({role: 'assistant', content: stateContent})
      results(turn.results, projected.calls)
    }
    notify(input)
    return messages.finish()
  }

  #project(content: Value, input: GenerationInput, functions: ModelFunctions, output: Contract): Pick<GenerationResult, 'content' | 'calls'> {
    if (!Array.isArray(content)) throw new GenerationResponseError('invalid_assistant_message')
    let text = ''
    const calls: ToolCall[] = []
    for (const block of content) {
      if (!isObject(block)) throw new GenerationResponseError('invalid_assistant_message')
      if (block.type === 'text' && hasKeys(block, ['type', 'text'], ['citations']) && typeof block.text === 'string'
        && (block.citations == null || Array.isArray(block.citations) && !block.citations.length)) text += block.text
      else if (block.type === 'thinking' && hasKeys(block, ['type', 'thinking', 'signature'])
        && typeof block.thinking === 'string' && typeof block.signature === 'string' && block.signature) continue
      else if (block.type === 'redacted_thinking' && hasKeys(block, ['type', 'data']) && typeof block.data === 'string' && block.data) continue
      else if (block.type === 'server_tool_use' && typeof block.id === 'string' && block.id && block.name === 'tool_search_tool_bm25') continue
      else if (block.type === 'tool_search_tool_result' && typeof block.tool_use_id === 'string' && block.tool_use_id && isObject(block.content)) continue
      else if (block.type === 'tool_use' && hasKeys(block, ['type', 'id', 'name', 'input'], ['caller']) && typeof block.id === 'string' && block.id
        && (block.caller === undefined || isObject(block.caller) && block.caller.type === 'direct')) {
        calls.push(functions.proposal(block.id, block.name, () => block.input, this.#selected.responseBytes))
      } else throw new GenerationResponseError('invalid_assistant_message')
    }
    if (new Set(calls.map(call => call.id)).size !== calls.length) throw new GenerationResponseError('duplicate_tool_id')
    const result = calls.length ? text : generationOutput(text, structuredOutput(input.output) ? 'envelope' : 'text', output, this.#selected.responseBytes)
    return {content: result, calls}
  }
}
