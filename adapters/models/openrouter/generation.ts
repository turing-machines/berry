import {GenerationResponseError} from '../generation-response-error.ts'
import {publishStreamText} from '../generation-output.ts'
import {generationStreamFailure, httpRefusal} from './failure.ts'
import {generationMedia} from '../generation-media.ts'
import {GenerationPrefix} from '../generation-prefix.ts'
import {OpenRouterFiles} from './files.ts'
import {isObject} from '../../../utils/object.ts'
import {userContent} from './content.ts'
import type {Stream} from 'openai/streaming'
import type {GenerationInput} from '../../../runtime/models/generation.ts'
import type {Content} from '../../../runtime/memory/content.ts'
import {jsonBytes, ValueBytesExceeded, type Value} from '../../../runtime/memory/value.ts'
import type {BindingDefinition} from '../../../runtime/linking/binding.ts'
import type {Executor, InvocationContext} from '../../../runtime/control/executor.ts'
import {logError, type Logger} from '../../../utils/log.ts'
import {openRouterClient} from './client.ts'
import {Completion} from './completion.ts'
import {Chat} from './chat.ts'
import {modelAccessRefused, modelConfiguration, type ModelAccess} from '../access.ts'
import {GenerationContract, type GenerationConfiguration} from '../generation-contract.ts'
import {fundingRefused, type ModelFunding} from '../funding.ts'
import {providerPreferences, providerSchema, streamTimeoutSchema} from './settings.ts'

type Configuration = GenerationConfiguration & Readonly<{routing: Readonly<Record<string, Value>>; structuredOutput: boolean
  streamTimeout?: Readonly<{first_data_ms: number; idle_ms: number}>}>
const configuration = GenerationContract.selection(67108864, {
  routing: providerSchema, structuredOutput: {type: 'boolean'}, streamTimeout: streamTimeoutSchema,
  inputModalities: {type: 'array', uniqueItems: true, items: {enum: ['text', 'image', 'audio', 'video', 'file']}},
}, ['routing', 'structuredOutput'])

export class OpenRouterGeneration implements Executor {
  readonly #body: Content
  readonly #selected: Configuration
  readonly #contract: GenerationContract
  readonly #key: ModelAccess['key']
  readonly #send: typeof fetch
  readonly #admit: ModelFunding | undefined
  readonly #files?: OpenRouterFiles
  readonly #log: Logger | undefined

  constructor(selected: Omit<Configuration, 'access'>, access: ModelAccess, send: typeof fetch = fetch, log?: Logger, admit?: ModelFunding) {
    this.#admit = admit
    this.#body = modelConfiguration(selected, access, configuration, 16384)
    this.#selected = this.#body.value as Configuration
    this.#contract = new GenerationContract(this.#selected, {
      temperature: {type: 'number', minimum: 0, maximum: 2}, top_p: {type: 'number', minimum: 0, maximum: 1},
      effort: {type: 'string', minLength: 1},
    }, 32768)
    this.#log = log?.scope('openrouter.generation')
    this.#key = access.key.bind(access)
    this.#send = send
    const {routing, inputModalities} = this.#selected
    const privateRoute = routing.zdr || routing.data_collection === 'deny' || [routing.only, routing.order].some(routes =>
      Array.isArray(routes) && routes.some(name => typeof name === 'string' && /\/zdr$/i.test(name)))
    if (!admit && !privateRoute && inputModalities.includes('image'))
      this.#files = new OpenRouterFiles(send, this.#key, this.#log)
  }

  binding(id: string): BindingDefinition {return {id, body: this.#body.value, ...this.#contract.definition, executor: this}}
  validate(body: Content): void {if (body.ref !== this.#body.ref) throw new Error('Generation binding changed')}

  async execute(ctx: InvocationContext): ReturnType<Executor['execute']> {
    const log = this.#log?.with({rootId: ctx.sessionId, executionId: ctx.threadId, callId: ctx.id})
    let input: GenerationInput, chat: Chat, body: Value
    let media: boolean
    try {
      input = this.#contract.request(ctx.input)
      const projection = await generationMedia(input, this.#selected.inputModalities, this.#selected.requestBytes, ctx, userContent)
      media = typeof projection.content !== 'string' || projection.media.size > 0
      chat = new Chat(projection.input, this.#body.ref, this.#selected, userContent(projection.content), projection.media)
      body = await projection.files.prepare({...chat.request, model: this.#selected.model, stream: true, stream_options: {include_usage: true}, n: 1,
        provider: providerPreferences(this.#selected.routing)}, log)
    } catch (error) {
      ctx.signal.throwIfAborted()
      return GenerationContract.refused(error, log, this.#selected.requestBytes)
    }
    ctx.signal.throwIfAborted()
    let key: string
    try {key = await this.#key(ctx.signal)} catch {
      // No provider request has been dispatched. Custody refusal is a failed
      // admission to this external operation, not an uncertain provider effect.
      log?.emit('warn', 'generation.access.refused', {outcome: 'failed'})
      return modelAccessRefused
    }
    ctx.signal.throwIfAborted()
    const timeout = this.#selected.streamTimeout
    const client = openRouterClient(key, this.#send, {timeout: timeout?.first_data_ms ?? 60000, operation: {path: '/chat/completions', stream: true, responseBytes: this.#selected.responseBytes}}, log)
    const completion = new Completion(this.#selected.responseModel, this.#selected.responseBytes)
    using receipt = await this.#admit?.(ctx, Number(chat.request.max_tokens))
    if (receipt === null) return fundingRefused
    const files = media && this.#files && await ctx.use?.(this.#files)
    const messages = files && isObject(body) && await this.#files?.project(files, body.messages!, key, ctx.signal)
    ctx.signal.throwIfAborted()
    const projected = messages && isObject(body) && {...body, messages,
      session_id: GenerationPrefix.cacheKey(ctx.sessionId, this.#selected.model)}
    const request = new AbortController()
    let timer = timeout && setTimeout(() => request.abort('first_data_timeout'), timeout.first_data_ms)
    let received = false
    let phase = 'connect'
    let lastProgressAt = 0, lastProgressPhase: string | undefined, lastProgressDetail: string | undefined
    const emitProgress = (update: {phase: 'connecting' | 'reasoning' | 'tool_args' | 'generating'; bytes?: number; detail?: string}) => {
      if (!ctx.progress) return
      const nowMs = performance.now()
      const changed = update.phase !== lastProgressPhase || update.detail !== lastProgressDetail
      if (!changed && nowMs - lastProgressAt < 250) return
      lastProgressAt = nowMs
      lastProgressPhase = update.phase
      lastProgressDetail = update.detail
      ctx.progress(update)
    }
    log?.emit('debug', 'generation.dispatch', {targetId: this.#selected.model, count: input.turns.length})
    emitProgress({phase: 'connecting'})
    try {
      // Both buffered and published results use this single request/parser.
      // OpenAI's SDK preserves unknown JSON fields, including OpenRouter media.
      const signal = AbortSignal.any([ctx.signal, request.signal])
      const post = (body: Value) => client.post<Stream<unknown>>('/chat/completions', {body, stream: true, signal})
      const stream = files && projected && jsonBytes(projected) <= this.#selected.requestBytes
        ? await post(projected).catch(error => {
          if (signal.aborted || error?.admission?.reason !== 'invalid_file') throw error
          files.disabled = true
          log?.emit('debug', 'generation.files.unavailable', {reason: 'invalid_file'})
          return post(body)
        }) : await post(body)
      phase = 'receive'
      for await (const chunk of stream) {
        received = true
        phase = 'decode'
        const text = completion.append(chunk)
        phase = 'receive'
        if (text === undefined) continue
        const progress = completion.progress
        if (progress) emitProgress(progress)
        clearTimeout(timer)
        if (input.stream && text) ctx.stream?.(text)
        if (timeout) timer = setTimeout(() => request.abort('idle_timeout'), timeout.idle_ms)
        phase = 'receive'
      }
      request.signal.throwIfAborted()
      phase = 'finish'
      if (completion.finishReason === undefined) throw new Error('Generation ended without a terminal response')
    } catch (error) {
      ctx.signal.throwIfAborted()
      if (error instanceof ValueBytesExceeded) return {status: 'failed', value: {...GenerationResponseError.failure(error), usage: completion.usage}}
      const refusal = phase === 'connect' && await httpRefusal(error, 'generation', log, receipt)
      if (refusal) return refusal
      const ended = completion.finishReason !== undefined
      const decision = generationStreamFailure(error, phase, request.signal, ended, received, ctx.attempt, log)
      if (decision) {
        if (completion.terminalUsage !== null) await receipt?.settle(completion.terminalUsage)
        if ('status' in decision && decision.status === 'unknown') return {...decision, value: {...decision.value, usage: completion.usage}}
        return decision
      }
    } finally {clearTimeout(timer); request.abort()}
    await receipt?.settle(completion.terminalUsage)
    phase = 'completion'
    try {
      const {message, usage} = completion.result()
      phase = 'projection'
      const result = chat.result(message, usage)
      phase = 'contract'
      this.#contract.output(result)
      if (input.stream && completion.text) await publishStreamText(ctx.io.write, ctx.valueBytes, completion.text)
      log?.emit('debug', 'generation.completed', {outcome: 'completed', count: result.calls.length,
        ...(usage && {inputTokens: usage.inputTokens, outputTokens: usage.totalTokens - usage.inputTokens})})
      return {status: 'completed', value: result}
    } catch (error) {
      const problem = GenerationResponseError.failure(error)
      log?.emit('warn', 'generation.invalid', () => ({...logError(error), outcome: 'failed', phase, reason: problem.error}))
      return {status: 'failed', value: {...problem, usage: completion.usage}}
    }
  }
}
