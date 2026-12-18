import {boundedResponse} from '../../http/bounded-response.ts'
import {GenerationResponseError} from '../generation-response-error.ts'
import {outputLengthExceeded} from '../../../runtime/models/generation-result.ts'
import {inputCapacity} from '../../../runtime/models/usage.ts'
import {epochEvidence} from '../../../runtime/models/epoch.ts'
import {providerRefusal, streamIdleTimeoutMs, streamRefusal} from '../provider-refusal.ts'
import {ModelFunctions} from '../model-functions.ts'
import {GenerationPrefix} from '../generation-prefix.ts'
import type {Content as ProviderContent, Part, ThinkingLevel} from '@google/genai'
import {validateTurns, type GenerationInput} from '../../../runtime/models/generation.ts'
import type {GenerationResult} from '../../../runtime/models/generation-result.ts'
import type {ToolCall} from '../../../runtime/models/tool-result.ts'
import {finalAnswerOnly, turnNotice, type TurnObservation} from '../../../runtime/models/turn-observation.ts'
import {toolResponse, type ToolResult} from '../../../runtime/models/tool-result.ts'
import {tokenUsage, type TokenUsage} from '../../../runtime/models/usage.ts'
import {Content} from '../../../runtime/memory/content.ts'
import {capture, type Value} from '../../../runtime/memory/value.ts'
import {Contract} from '../../../runtime/linking/contract.ts'
import type {BindingDefinition} from '../../../runtime/linking/binding.ts'
import type {Executor, InvocationContext} from '../../../runtime/control/executor.ts'
import type {Logger} from '../../../utils/log.ts'
import {generationOutput, publishStreamText, structuredOutput} from '../generation-output.ts'
import {modelAccessRefused, modelConfiguration, type ModelAccess} from '../access.ts'
import {GenerationContract, RequestSizeError, type GenerationConfiguration} from '../generation-contract.ts'
import {fundingRefused, type ModelFunding} from '../funding.ts'
import {generationMedia} from '../generation-media.ts'
import type {Parts} from '../content.ts'

const configuration = GenerationContract.selection(16777216, {
  model: {type: 'string', pattern: '^[a-zA-Z0-9._-]+$'}, inputModalities: {const: ['text']},
})
// This adapter supports text and explicit function proposals. Reject other
// modalities instead of quietly dropping parts or granting built-in tools.
const contentContract = new Contract({input: {type: 'object', additionalProperties: false,
  required: ['role', 'parts'], properties: {role: {const: 'model'}, parts: {type: 'array', minItems: 1,
    items: {type: 'object', additionalProperties: false, properties: {
      text: {type: 'string'}, thought: {type: 'boolean'}, thoughtSignature: {type: 'string'},
      functionCall: {type: 'object', additionalProperties: false, required: ['name', 'args'], properties: {
        name: {type: 'string'}, id: {type: 'string', minLength: 1}, args: {},
      }},
    }}}}}}, 8192)
const stateContract = new Contract({input: {type: 'object', additionalProperties: false,
  required: ['binding', 'prefix', 'content'], properties: {binding: {type: 'string'}, prefix: {type: 'string'}, content: contentContract.definition.input}}}, 8192)

function userContent(parts: Parts): {text: string}[] {
  if (typeof parts === 'string') return [{text: parts}]
  return parts.map(part => {
    if (!('text' in part)) throw new Error('Gemini requires text input')
    return {text: part.text}
  })
}

export class GeminiGeneration implements Executor {
  readonly #body: Content
  readonly #selected: GenerationConfiguration
  readonly #contract: GenerationContract
  readonly #key: ModelAccess['key']
  readonly #send: typeof fetch
  readonly #admit: ModelFunding | undefined
  readonly #log: Logger | undefined

  constructor(selected: Omit<GenerationConfiguration, 'access'>, access: ModelAccess, send: typeof fetch = fetch, log?: Logger, admit?: ModelFunding) {
    this.#admit = admit
    this.#body = modelConfiguration(selected, access, configuration, 8192)
    this.#selected = this.#body.value as GenerationConfiguration
    this.#contract = new GenerationContract(this.#selected, {
      temperature: {type: 'number', minimum: 0, maximum: 2},
      effort: {type: 'string', minLength: 1},
    }, 16384)
    this.#log = log?.scope('gemini.generation')
    this.#key = access.key.bind(access)
    this.#send = send
  }

  binding(id: string): BindingDefinition {
    return {id, body: this.#body.value, ...this.#contract.definition, executor: this}
  }

  validate(body: Content): void {
    if (body.ref !== this.#body.ref) throw new Error('Generation binding changed')
  }

  async execute(ctx: InvocationContext): ReturnType<Executor['execute']> {
    const log = this.#log?.with({rootId: ctx.sessionId, executionId: ctx.threadId, callId: ctx.id})
    let input: GenerationInput, functions: ModelFunctions, contents: ProviderContent[], prefix: string, output: Contract
    try {
      input = this.#contract.request(ctx.input)
      functions = new ModelFunctions(input.tools, input.deferredTools ? {deferredTools: input.deferredTools} : undefined)
      output = new Contract({output: input.output}, this.#selected.responseBytes)
      const projection = await generationMedia(input, this.#selected.inputModalities, this.#selected.requestBytes, ctx, userContent)
      const request = this.#contents(projection.input, functions, output, userContent(projection.content), projection.media)
      contents = request.messages
      prefix = request.prefix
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
    const endpoint = 'https://generativelanguage.googleapis.com'
    const {GoogleGenAI, ApiError, FinishReason, FunctionCallingConfigMode} = await import('@google/genai')
    const destination = `${endpoint}/v1beta/models/${this.#selected.model}:streamGenerateContent?alt=sse`
    // ApiError discards response headers. Keep the headers from this one dispatch.
    let refusalHeaders: Headers | undefined
    let refusedBody: Error | undefined
    const maxOutputTokens = (input.config.max_output_tokens as number | undefined) ?? this.#selected.maxOutputTokens
    using reservations = new DisposableStack()
    const funding: {receipt?: Awaited<ReturnType<ModelFunding>>} = {}
    const client = new GoogleGenAI({apiKey: key, vertexai: false, apiVersion: 'v1beta', httpOptions: {
      baseUrl: endpoint, retryOptions: {attempts: 1}, fetch: async (input, init) => {
        const url = input instanceof Request ? input.url : String(input)
        if (url !== destination || init?.method !== 'POST') throw new Error('Unexpected generation destination')
        // Limit the actual SDK-encoded request, including replayed turns and tool schemas.
        if (typeof init.body !== 'string' || Buffer.byteLength(init.body) > this.#selected.requestBytes) {
          refusedBody = typeof init.body === 'string' ? new RequestSizeError({requestBytes: Buffer.byteLength(init.body), limitBytes: this.#selected.requestBytes})
            : new Error('Expected an encoded generation request')
          throw refusedBody
        }
        // Explicit access cannot be replaced by SDK environment defaults or
        // forwarded by a redirect. Every inference is one admitted attempt.
        if (this.#admit) {
          funding.receipt = reservations.use(await this.#admit(ctx, maxOutputTokens))
          if (!funding.receipt) throw new Error(fundingRefused.value.error)
        }
        const response = await this.#send(input, {...init, redirect: 'error', headers: {
          'x-goog-api-key': key, 'content-type': 'application/json', accept: 'text/event-stream',
        }})
        if (response.ok) return response
        refusalHeaders = response.headers
        return boundedResponse(response, this.#selected.responseBytes, 'Generation response exceeds byte capacity', log)
      },
    }})
    log?.emit('debug', 'generation.dispatch', {count: input.turns.length})
    const request = new AbortController()
    const parts: Part[] = []
    let usage: TokenUsage | null = null
    let terminalUsage: Value | undefined
    let finished = false, chunks = 0, streamed = '', phase = 'connect'
    let timer = setTimeout(() => request.abort('first_data_timeout'), streamIdleTimeoutMs)
    const armIdle = () => {
      clearTimeout(timer)
      timer = setTimeout(() => request.abort('idle_timeout'), streamIdleTimeoutMs)
    }
    const effort = input.config.effort as string | undefined
    const thinkingConfig = effort === undefined ? undefined
      : effort === 'none' ? {thinkingBudget: 0}
      : {thinkingLevel: effort.toUpperCase() as ThinkingLevel}
    try {
      // Buffered and published answers share one provider request and parser.
      // The SDK owns SSE framing; Berry owns publication and final acceptance.
      const responses = await client.models.generateContentStream({model: this.#selected.model, contents, config: {
        systemInstruction: input.instructions, maxOutputTokens,
        ...(input.config.temperature === undefined ? {} : {temperature: input.config.temperature as number}),
        ...(thinkingConfig && {thinkingConfig}), candidateCount: 1,
        ...(structuredOutput(input.output) ? {responseMimeType: 'application/json', responseJsonSchema: input.output} : {}),
        abortSignal: AbortSignal.any([ctx.signal, request.signal]), automaticFunctionCalling: {disable: true},
        ...(input.tools.length && finalAnswerOnly(input) ? {toolConfig: {functionCallingConfig: {mode: FunctionCallingConfigMode.NONE}}} : {}),
        ...(input.tools.length ? {tools: [{functionDeclarations: Array.from(functions.declarations, ([name, tool]) => ({
          name, description: tool.description, parametersJsonSchema: tool.parameters,
        }))}]} : {}),
      }})
      phase = 'receive'
      for await (const response of responses) {
        armIdle()
        chunks++
        let text = ''
        try {
          const measured = response.usageMetadata
          if (measured?.promptTokenCount !== undefined && measured.totalTokenCount !== undefined) {
            usage = tokenUsage(capture({inputTokens: measured.promptTokenCount, totalTokens: measured.totalTokenCount,
              ...(measured.cachedContentTokenCount ? {cachedTokens: measured.cachedContentTokenCount} : {})}, 1024))
          }
          if (response.modelVersion !== this.#selected.responseModel) throw new Error('Unexpected response model')
          const candidate = response.candidates?.[0]
          if (response.candidates?.length !== 1 || !candidate || (candidate.index !== undefined && candidate.index !== 0)) throw new Error('Invalid generation sequence')
          if (candidate.finishReason !== undefined) {
            finished = true
            if (funding.receipt) terminalUsage = capture(measured ?? null, this.#selected.responseBytes)
            if (candidate.finishReason !== FinishReason.STOP) {
              // Keep the provider's enumerated reason. Its free-form message can include user input.
              const reason = Object.values(FinishReason).includes(candidate.finishReason) ? candidate.finishReason : 'UNKNOWN'
              log?.emit('warn', 'generation.incomplete', {reason, outcome: 'failed'})
              const problem = reason === FinishReason.MAX_TOKENS
                ? GenerationResponseError.failure(new GenerationResponseError(outputLengthExceeded))
                : {error: 'Incomplete generation response', message: 'Gemini stopped generation with reason ' + reason + '. Review the provider’s finish reason and the request before submitting it again.'}
              return {status: 'failed', value: {...problem, reason, usage}}
            }
          }
          if (candidate.content) {
            const content = capture(candidate.content, this.#selected.responseBytes)
            text = this.#project(content, functions).content as string
            // Preserve signed parts in their original order. Concatenating
            // visible text must never merge or discard the provider's state.
            parts.push(...(content as ProviderContent).parts!)
          }
        } catch (error) {
          const problem = GenerationResponseError.failure(error)
          log?.emit('warn', 'generation.invalid', {outcome: 'failed', reason: problem.error})
          return {status: 'failed', value: {...problem, usage}}
        }
        if (input.stream && text) {
          streamed += text
          ctx.stream?.(text)
        }
        if (finished) break
      }
      request.signal.throwIfAborted()
      phase = 'finish'
      if (!finished) throw new Error('Generation ended without a terminal response')
    } catch (error) {
      ctx.signal.throwIfAborted()
      if (refusedBody) return GenerationContract.refused(refusedBody, log, this.#selected.requestBytes)
      if (funding.receipt === null) return fundingRefused
      const refusal = error instanceof ApiError && providerRefusal(error.status, {message: error.message}, 'Provider refused generation request', refusalHeaders, !refusalHeaders)
      if (refusal) {
        if (refusalHeaders) await funding.receipt?.settle(null)
        log?.emit('warn', 'generation.refused', {outcome: 'failed', statusCode: error.status})
        return refusal
      }
      return streamRefusal('Gemini', error, phase, request.signal, chunks > 0, ctx.attempt, log)
    } finally {
      clearTimeout(timer)
      // The SDK releases its reader lock on early return; abort also closes the
      // underlying transport after validation, publication or cancellation fails.
      request.abort()
      // The provider can finish and charge even when its answer fails local validation.
      if (terminalUsage !== undefined) await funding.receipt?.settle(terminalUsage)
    }
    try {
      const content = capture({role: 'model', parts}, this.#selected.responseBytes)
      const projected = this.#result(content, input, functions, output)
      const result: GenerationResult = {...projected, ...inputCapacity(this.#selected.contextTokens, maxOutputTokens), state: {binding: this.#body.ref, prefix, content}, usage}
      this.#contract.output(result)
      if (input.stream && streamed) await publishStreamText(ctx.io.write, ctx.valueBytes, streamed)
      log?.emit('debug', 'generation.completed', {outcome: 'completed', count: result.calls.length})
      return {status: 'completed', value: result}
    } catch (error) {
      const problem = GenerationResponseError.failure(error)
      log?.emit('warn', 'generation.invalid', {outcome: 'failed', reason: problem.error})
      return {status: 'failed', value: {...problem, usage}}
    }
  }

  #contents(input: GenerationInput, functions: ModelFunctions, output: Contract, user: Part[], media: ReadonlyMap<ToolResult, Part[]>) {
    const portable = validateTurns(input)
    const contents = new GenerationPrefix<ProviderContent>(input, functions, this.#selected.requestBytes, input.instructions)
    contents.push({role: 'user', parts: user})
    const evidence = epochEvidence(input.epoch)
    if (evidence) contents.push({role: 'user', parts: [{text: JSON.stringify(evidence)}]})
    const attach = (results: readonly ToolResult[]) => {
      for (const result of results) {
        const parts = media.get(result)
        if (parts) contents.push({role: 'user', parts})
      }
    }
    const notify = (observation: TurnObservation) => {
      const notice = turnNotice(observation)
      // Completion is new input, not a rewrite of the earlier function receipt.
      if (notice) contents.push({role: 'user', parts: [{text: notice}]})
      attach(observation.notifications)
    }
    for (const [turnIndex, turn] of input.turns.entries()) {
      notify(turn)
      if (turnIndex < portable) {
        const {text, wireCalls} = functions.portable(turn.response, turnIndex)
        if (wireCalls) {
          const modelParts: Part[] = [
            ...(text ? [{text}] : []),
            ...wireCalls.map(call => ({
              functionCall: {id: call.id, name: call.name, args: call.arguments as Record<string, unknown>},
            })),
          ]
          if (modelParts.length) contents.push({role: 'model', parts: modelParts})
          if (turn.results.length) {
            contents.push({role: 'user', parts: turn.results.map((result, index) => ({
              functionResponse: {id: wireCalls[index]!.id, name: wireCalls[index]!.name, response: toolResponse(result) as Record<string, unknown>},
            }))})
            attach(turn.results)
          }
        } else {
          contents.push({role: 'model', parts: [{text}]})
          if (turn.results.length) {
            contents.push({role: 'user', parts: [{text: JSON.stringify({toolResults: turn.results.map(toolResponse)})}]})
            attach(turn.results)
          }
        }
        continue
      }
      stateContract.input(turn.response.state)
      const stateContent = contents.verify(turn.response.state, this.#body.ref, 'content')
      const projected = this.#result(stateContent, input, functions, output)
      // Raw vendor state must describe the same accepted proposals/results.
      // It cannot retarget a tool when declarations change or are reordered.
      if (new Content(projected, this.#selected.responseBytes).ref !== new Content({content: turn.response.content,
        calls: turn.response.calls}, this.#selected.responseBytes).ref) throw new Error('Incoherent tool exchange')
      contents.push(stateContent as ProviderContent)
      if (turn.results.length) {
        const parts = (stateContent as ProviderContent).parts!.filter(part => part.functionCall)
        contents.push({role: 'user', parts: parts.map((part, index) => {
          const proposal = part.functionCall!, result = turn.results[index]!
          return {functionResponse: {name: proposal.name!, ...(proposal.id ? {id: proposal.id} : {}),
            response: toolResponse(result)}}
        })})
        attach(turn.results)
      }
    }
    notify(input)
    return contents.finish()
  }

  #result(content: Value, input: GenerationInput, functions: ModelFunctions, output: Contract): Pick<GenerationResult, 'content' | 'calls'> {
    const result = this.#project(content, functions)
    if (result.calls.length) return result
    // Fragments and tool commentary are not final values. Decode only the
    // complete answer and validate locally; provider schema support is a subset.
    const value = generationOutput(result.content as string, structuredOutput(input.output) ? 'json' : 'text', output, this.#selected.responseBytes)
    return {...result, content: value}
  }

  #project(content: Value, functions: ModelFunctions): Pick<GenerationResult, 'content' | 'calls'> {
    contentContract.input(content)
    const parts = (content as ProviderContent).parts!
    const calls: ToolCall[] = []
    let text = ''
    for (const [index, part] of parts.entries()) {
      if (part.text !== undefined) {
        if (part.functionCall) throw new Error('Ambiguous generation part')
        if (!part.thought) text += part.text
      } else if (part.functionCall) {
        const proposal = part.functionCall
        if (part.thought) throw new Error('Unadvertised tool proposal')
        // Some models omit protocol IDs. Part position supplies a unique local
        // proposal ID; the admitted Call receives its own identity in Control.
        calls.push(functions.proposal(proposal.id ?? String(index), proposal.name, () => proposal.args, this.#selected.responseBytes))
      } else if (!part.thoughtSignature) throw new Error('Empty generation part')
    }
    if (new Set(calls.map(call => call.id)).size !== calls.length) throw new GenerationResponseError('duplicate_tool_id')
    return {content: text, calls}
  }
}
