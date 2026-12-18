import {APIError} from 'openai'
import {Responses} from './responses.ts'
import {GenerationResponseError} from '../generation-response-error.ts'
import {inputCapacity, readTokenUsage} from '../../../runtime/models/usage.ts'
import {epochEvidence} from '../../../runtime/models/epoch.ts'
import {providerRefusal, streamIdleTimeoutMs, streamRefusal} from '../provider-refusal.ts'
import {ModelFunctions, toolResponseText} from '../model-functions.ts'
import {GenerationPrefix} from '../generation-prefix.ts'
import type {Response as OpenAIResponse} from 'openai/resources/responses/responses'
import {readArguments, strictParameters} from './parameters.ts'
import {validateTurns, type GenerationInput} from '../../../runtime/models/generation.ts'
import {outputLengthExceeded, type GenerationResult} from '../../../runtime/models/generation-result.ts'
import {finalAnswerOnly, turnNotice, type TurnObservation} from '../../../runtime/models/turn-observation.ts'
import {toolResponse, type ToolCall, type ToolResult} from '../../../runtime/models/tool-result.ts'
import type {Content} from '../../../runtime/memory/content.ts'
import {FileRefusal} from '../../../runtime/memory/file.ts'
import {capture, ValueBytesExceeded, type Value} from '../../../runtime/memory/value.ts'
import {MediaRepresentationError} from '../media-representation-error.ts'
import {Contract} from '../../../runtime/linking/contract.ts'
import type {BindingDefinition} from '../../../runtime/linking/binding.ts'
import type {Executor, InvocationContext} from '../../../runtime/control/executor.ts'
import {isObject, sameValue} from '../../../utils/object.ts'
import type {Logger} from '../../../utils/log.ts'
import {envelopeSchema} from '../../../utils/json-schema.ts'
import {generationOutput, publishStreamText, structuredOutput} from '../generation-output.ts'
import {modelAccessRefused, modelConfiguration, type ModelAccess} from '../access.ts'
import {GenerationContract, type GenerationConfiguration} from '../generation-contract.ts'
import {userContent} from './content.ts'
import {generationMedia} from '../generation-media.ts'

const configuration = GenerationContract.selection(67108864, {
  inputModalities: {type: 'array', uniqueItems: true, items: {enum: ['text', 'image', 'file']}},
})

// GPT-5+ Responses models (excluding chat snapshots) support freeform custom tools.
function supportsCustomTools(model: string): boolean {
  const base = model.startsWith('ft:') ? model.split(':')[1] ?? model : model
  return /^gpt-(?:5|6|7|8|9)(?:[-.]|$)/.test(base) && !/(?:^|-)chat(?:-|$)/.test(base)
}

// GPT-5.4+ Responses models (excluding chat snapshots) support hosted tool search and deferred namespaces.
function supportsToolSearch(model: string): boolean {
  const base = model.startsWith('ft:') ? model.split(':')[1] ?? model : model
  return /^gpt-(?:5\.(?:[4-9]|\d{2,})|[6-9])(?:[-.]|$)/.test(base) && !/(?:^|-)chat(?:-|$)/.test(base)
}

// Choose one deterministic namespace name that cannot collide with declared tool names.
function deferredNamespace(functions: ModelFunctions<boolean>): string | undefined {
  if (!functions.hasDeferred) return undefined
  if (!functions.declarations.has('deferred')) return 'deferred'
  for (let n = 2; ; n++) {
    const candidate = '_deferred_' + n
    if (!functions.declarations.has(candidate)) return candidate
  }
}

export class OpenAIGeneration implements Executor {
  readonly #body: Content
  readonly #selected: GenerationConfiguration
  readonly #contract: GenerationContract
  readonly #key: ModelAccess['key']
  readonly #responses: Responses
  readonly #log: Logger | undefined

  constructor(selected: Omit<GenerationConfiguration, 'access'>, access: ModelAccess, send: typeof fetch = fetch, log?: Logger,
    sockets = false) {
    this.#body = modelConfiguration(selected, access, configuration, 16384)
    this.#selected = this.#body.value as GenerationConfiguration
    this.#responses = new Responses(send, sockets, this.#selected.responseBytes)
    this.#contract = new GenerationContract(this.#selected, {
      effort: {type: 'string', minLength: 1},
    }, 32768)
    this.#key = access.key.bind(access)
    this.#log = log?.scope('openai.generation')
  }

  binding(id: string): BindingDefinition {return {id, body: this.#body.value, ...this.#contract.definition, executor: this}}
  validate(body: Content): void {if (body.ref !== this.#body.ref) throw new Error('Generation binding changed')}

  async execute(ctx: InvocationContext): ReturnType<Executor['execute']> {
    const log = this.#log?.with({rootId: ctx.sessionId, executionId: ctx.threadId, callId: ctx.id})
    let input: GenerationInput, functions: ModelFunctions<boolean>, prefix: string, output: Contract, body: Value
    let prepare: <T extends {input: Value[]}>(request: T) => Promise<T>
    try {
      input = this.#contract.request(ctx.input)
      functions = new ModelFunctions(input.tools, {strictParameters, customText: supportsCustomTools(this.#selected.model),
        ...(input.deferredTools && {deferredTools: input.deferredTools}), deferTools: supportsToolSearch(this.#selected.model)})
      output = new Contract({output: input.output}, this.#selected.responseBytes)
      const projection = await generationMedia(input, this.#selected.inputModalities, this.#selected.requestBytes, ctx, userContent)
      prepare = request => projection.files.prepare(request, log)
      const request = this.#messages(projection.input, functions, output, userContent(projection.content), projection.media)
      prefix = request.prefix
      // Route KV-cache affinity by the shared static prefix (model + instructions + tools)
      // so new sessions reuse warm Turn-1 prefixes; WebSocket previous_response_id pins later turns.
      const cacheKey = GenerationPrefix.cacheKey(this.#selected.model, input.instructions, [...functions.declarations])
      body = this.#request(input, functions, request.messages, cacheKey)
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
    let completed: OpenAIResponse | undefined
    let usage: GenerationResult['usage'] = null
    let text = ''
    const request = new AbortController()
    let phase = 'connect'
    let timer = setTimeout(() => request.abort('first_data_timeout'), streamIdleTimeoutMs)
    const armIdle = () => {
      clearTimeout(timer)
      timer = setTimeout(() => request.abort('idle_timeout'), streamIdleTimeoutMs)
    }
    log?.emit('debug', 'generation.dispatch', {count: input.turns.length})
    try {
      let headers: Headers | undefined
      const stream = this.#responses.events(ctx, key, body, input, prefix, AbortSignal.any([ctx.signal, request.signal]),
        prepare,
        value => {phase = 'receive'; headers = value}, log)
      for await (const event of stream) {
        armIdle()
        if (event.type === 'response.failed' || event.type === 'error') {
          const status = 'status' in event && typeof event.status === 'number' ? event.status : undefined
          throw new APIError(status, event.type === 'error' ? event : event.response.error ?? {}, undefined, headers)
        }
        if (input.stream && event.type === 'response.output_text.delta') {
          text += event.delta
          ctx.stream?.(event.delta)
        }
        if (event.type === 'response.completed' || event.type === 'response.incomplete') {
          const measured = event.response.usage
          if (measured) {
            const inputDetails = measured.input_tokens_details as {cached_tokens?: number; cache_write_tokens?: number} | undefined
            usage = readTokenUsage({
              inputTokens: measured.input_tokens,
              totalTokens: measured.total_tokens,
              cachedTokens: inputDetails?.cached_tokens,
              cacheWriteTokens: inputDetails?.cache_write_tokens,
              reasoningTokens: measured.output_tokens_details?.reasoning_tokens,
            })
          }
          if (event.type === 'response.completed') {
            completed = event.response
            break
          }
          const reason = event.response.incomplete_details?.reason
          log?.emit('warn', 'generation.incomplete', {phase, observed: true, reason: reason ?? 'unknown'})
          const kind = reason === 'max_output_tokens' ? outputLengthExceeded
            : reason === 'content_filter' ? 'generation_refused' : 'invalid_finish_reason'
          return {status: 'failed', value: {...GenerationResponseError.failure(new GenerationResponseError(kind)), usage}}
        }
      }
      request.signal.throwIfAborted()
      phase = 'finish'
      if (!completed || completed.status !== 'completed') throw new Error('Missing completed response')
    } catch (error) {
      ctx.signal.throwIfAborted()
      const opened = phase !== 'connect'
      if (!opened && (error instanceof ValueBytesExceeded || error instanceof MediaRepresentationError || error instanceof FileRefusal))
        return GenerationContract.refused(error, log, this.#selected.requestBytes)
      const refusal = error instanceof APIError && providerRefusal(error.status, error.error, 'Provider refused generation request', error.headers, opened)
      if (refusal) {
        const failure = 'retryAt' in refusal ? refusal.failure : refusal.value
        log?.emit('warn', opened ? 'generation.stream.failed' : 'generation.refused',
          {phase, observed: opened, outcome: 'failed', statusCode: error.status, reason: failure.error})
        return refusal
      }
      return streamRefusal('OpenAI', error, phase, request.signal, opened, ctx.attempt, log)
    } finally {clearTimeout(timer); request.abort()}

    try {
      const content = capture(completed.output, this.#selected.responseBytes)
      const result: GenerationResult = {...this.#project(content, input, functions, output), ...inputCapacity(this.#selected.contextTokens, Number((body as Record<string, Value>).max_output_tokens)), usage,
        state: {binding: this.#body.ref, prefix, content}}
      this.#contract.output(result)
      if (input.stream && text) await publishStreamText(ctx.io.write, ctx.valueBytes, text)
      log?.emit('debug', 'generation.completed', {outcome: 'completed', count: result.calls.length})
      return {status: 'completed', value: result}
    } catch (error) {
      const problem = GenerationResponseError.failure(error)
      log?.emit('warn', 'generation.invalid', {outcome: 'failed', reason: problem.error})
      return {status: 'failed', value: {...problem, usage}}
    }
  }

  #tools(functions: ModelFunctions<boolean>): Value[] {
    const eager: Value[] = []
    const deferred: Value[] = []
    const deferredNames: string[] = []
    for (const [name, tool] of functions.declarations) {
      const wire = tool.custom
        ? {type: 'custom', name, description: tool.description, ...(tool.deferred && {defer_loading: true})}
        : {type: 'function', name, description: tool.description, parameters: tool.parameters, strict: !!tool.strict,
          ...(tool.deferred && {defer_loading: true})}
      if (tool.deferred) {
        deferred.push(wire)
        deferredNames.push(name)
      } else eager.push(wire)
    }
    const namespace = deferredNamespace(functions)
    if (!namespace) return eager
    return [
      ...eager,
      {type: 'namespace', name: namespace, description: 'Additional tools (load via tool_search): ' + deferredNames.join(', '), tools: deferred},
      {type: 'tool_search'},
    ]
  }

  #request(input: GenerationInput, functions: ModelFunctions<boolean>, messages: readonly Value[], cacheKey?: string): Value {
    return {model: this.#selected.model, input: messages, stream: true, store: false,
      include: ['reasoning.encrypted_content'], max_output_tokens: input.config.max_output_tokens ?? this.#selected.maxOutputTokens,
      ...(cacheKey && {prompt_cache_key: cacheKey}),
      ...(input.config.effort && {reasoning: {effort: input.config.effort}}),
      ...(structuredOutput(input.output) && {text: {format: {type: 'json_schema', name: 'result', strict: false, schema: envelopeSchema(input.output, 'result')}}}),
      ...(input.tools.length && finalAnswerOnly(input) ? {tool_choice: 'none'} : {}),
      ...(input.tools.length ? {tools: this.#tools(functions)} : {}),
    }
  }

  #messages(input: GenerationInput, functions: ModelFunctions<boolean>, output: Contract, content: Value, media: ReadonlyMap<ToolResult, Value>) {
    const portable = validateTurns(input)
    // Place instructions as the leading developer message in input[] so
    // Responses API prompt caching covers the full static prefix.
    const messages = new GenerationPrefix(input, functions, this.#selected.requestBytes)
    messages.push(...(input.instructions ? [{role: 'developer', content: input.instructions}] : []), {role: 'user', content})
    const evidence = epochEvidence(input.epoch)
    if (evidence) messages.push({role: 'user', content: JSON.stringify(evidence)})
    const notify = (observation: TurnObservation) => {
      const notice = turnNotice(observation)
      if (notice) messages.push({role: 'user', content: notice})
      for (const result of observation.notifications) if (media.has(result)) messages.push({role: 'user', content: media.get(result)!})
    }
    for (const [turnIndex, turn] of input.turns.entries()) {
      notify(turn)
      if (turnIndex < portable) {
        const {text, wireCalls} = functions.portable(turn.response, turnIndex)
        if (wireCalls) {
          if (text) messages.push({type: 'message', role: 'assistant', content: text, phase: wireCalls.length ? 'commentary' : 'final_answer'})
          const namespace = deferredNamespace(functions)
          for (const wire of wireCalls) {
            const scoped = wire.deferred && namespace ? {namespace} : {}
            if (wire.custom) messages.push({type: 'custom_tool_call', call_id: wire.id, ...scoped, name: wire.name, input: wire.input})
            else messages.push({type: 'function_call', call_id: wire.id, ...scoped, name: wire.name, arguments: JSON.stringify(wire.arguments)})
          }
          for (const [index, result] of turn.results.entries()) {
            const wire = wireCalls[index]!
            messages.push({type: wire.custom ? 'custom_tool_call_output' : 'function_call_output', call_id: wire.id, output: toolResponseText(result)})
            if (media.has(result)) messages.push({role: 'user', content: media.get(result)!})
          }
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
      const customCalls = new Set<string>()
      for (const block of stateContent as Value[]) {
        if (isObject(block) && block.type === 'custom_tool_call' && typeof block.call_id === 'string') customCalls.add(block.call_id)
      }
      messages.push(...stateContent as Value[])
      for (const [index, result] of turn.results.entries()) {
        const callId = projected.calls[index]!.id
        messages.push({type: customCalls.has(callId) ? 'custom_tool_call_output' : 'function_call_output', call_id: callId, output: toolResponseText(result)})
        if (media.has(result)) messages.push({role: 'user', content: media.get(result)!})
      }
    }
    notify(input)
    return messages.finish()
  }

  #project(content: Value, input: GenerationInput, functions: ModelFunctions<boolean>, output: Contract): Pick<GenerationResult, 'content' | 'calls'> {
    if (!Array.isArray(content)) throw new GenerationResponseError('invalid_assistant_message')
    const namespace = deferredNamespace(functions)
    let text = ''
    const calls: ToolCall[] = []
    for (const block of content) {
      if (!isObject(block)) throw new GenerationResponseError('invalid_assistant_message')
      if (block.type === 'message' && block.role === 'assistant' && Array.isArray(block.content)) {
        for (const part of block.content) {
          if (!isObject(part) || part.type !== 'output_text' || typeof part.text !== 'string') throw new GenerationResponseError('invalid_assistant_message')
          text += part.text
        }
      } else if (block.type === 'reasoning' && typeof block.encrypted_content === 'string') continue
      else if ((block.type === 'tool_search_call' || block.type === 'tool_search_output') && block.execution === 'server') continue
      else if (block.type === 'function_call' && typeof block.call_id === 'string' && block.call_id && typeof block.arguments === 'string') {
        if (block.namespace !== undefined && (!namespace || block.namespace !== namespace)) throw new GenerationResponseError('invalid_assistant_message')
        const args = block.arguments
        calls.push(functions.proposal(block.call_id, block.name, strict => readArguments(args, strict), this.#selected.responseBytes))
      } else if (block.type === 'custom_tool_call' && typeof block.call_id === 'string' && block.call_id && typeof block.input === 'string') {
        if (block.namespace !== undefined && (!namespace || block.namespace !== namespace)) throw new GenerationResponseError('invalid_assistant_message')
        calls.push(functions.customProposal(block.call_id, block.name, block.input, this.#selected.responseBytes))
      } else throw new GenerationResponseError('invalid_assistant_message')
    }
    if (new Set(calls.map(call => call.id)).size !== calls.length) throw new GenerationResponseError('duplicate_tool_id')
    const result = calls.length ? text : generationOutput(text, structuredOutput(input.output) ? 'envelope' : 'text', output, this.#selected.responseBytes)
    return {content: result, calls}
  }
}
