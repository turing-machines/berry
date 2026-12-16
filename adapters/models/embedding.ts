import {APIError} from 'openai'
import {openAIClient} from './openai/client.ts'
import {providerRefusal} from './provider-refusal.ts'
import {httpRefusal, responseFailure, unresolved} from './openrouter/failure.ts'
import {Embedding, embeddingSpec, type EmbeddingSpec} from '../../runtime/models/embedding.ts'
import {tokenUsage, type TokenUsage} from '../../runtime/models/usage.ts'
import type {Content} from '../../runtime/memory/content.ts'
import {capture} from '../../runtime/memory/value.ts'
import {Contract} from '../../runtime/linking/contract.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import type {Executor, InvocationContext} from '../../runtime/control/executor.ts'
import {failure} from '../../runtime/control/outcome.ts'
import type {Logger} from '../../utils/log.ts'
import {openRouterClient} from './openrouter/client.ts'
import {modelAccessRefused, modelConfiguration, type ModelAccess} from './access.ts'
import {fundingRefused, type ModelFunding} from './funding.ts'

// OpenRouter's route ID and the upstream response's model ID occupy different
// namespaces. Pin both explicitly; never guess aliases or accept either form.
type Configuration = Readonly<{model: string; responseModel: string; provider?: string; access: string; embedding: EmbeddingSpec}>
const configuration = new Contract({input: {type: 'object', additionalProperties: false,
  required: ['model', 'responseModel', 'access', 'embedding'], properties: {
    model: {type: 'string', minLength: 1}, provider: {type: 'string', minLength: 1},
    responseModel: {type: 'string', minLength: 1},
    access: {type: 'string', minLength: 1}, embedding: embeddingSpec,
  }}}, 8192)

export class APIEmbedding implements Executor {
  readonly #body: Content
  readonly #configuration: Configuration
  readonly embedding: Embedding
  readonly #key: ModelAccess['key']
  readonly #send: typeof fetch
  readonly #admit: ModelFunding | undefined
  readonly #responseBytes: number
  readonly #log: Logger | undefined

  constructor(selected: Omit<Configuration, 'access'>, access: ModelAccess, send: typeof fetch = fetch, log?: Logger, admit?: ModelFunding) {
    this.#admit = admit
    this.#body = modelConfiguration(selected, access, configuration, 8192)
    this.#configuration = this.#body.value as Configuration
    this.embedding = new Embedding(this.#configuration.embedding)
    this.#responseBytes = this.#configuration.embedding.maxInputs * this.#configuration.embedding.dimensions * 32 + 4096
    this.#log = log?.scope(selected.provider ? 'openrouter.embedding' : 'openai.embedding')
    // Retained access identity and bounded response data are operation facts;
    // credential custody and SDK request isolation use the common transport.
    this.#key = access.key.bind(access)
    this.#send = send
  }

  binding(id: string): BindingDefinition {
    return {id, body: this.#body.value, ...this.embedding.contract.definition, executor: this}
  }

  validate(body: Content): void {
    if (body.ref !== this.#body.ref) throw new Error('Embedding binding changed')
  }

  async execute(ctx: InvocationContext): ReturnType<Executor['execute']> {
    const log = this.#log?.with({rootId: ctx.sessionId, executionId: ctx.threadId, callId: ctx.id})
    let input
    try {
      input = this.embedding.input(ctx.input)
    } catch {
      log?.emit('warn', 'embedding.refused', {outcome: 'failed'})
      return {status: 'failed', value: {error: 'Embedding binding or input is invalid'}}
    }
    ctx.signal.throwIfAborted()
    let key: string
    try {key = await this.#key(ctx.signal)} catch {
      log?.emit('warn', 'embedding.access.refused', {outcome: 'failed'})
      return modelAccessRefused
    }
    ctx.signal.throwIfAborted()
    const selected = this.#configuration
    const client = selected.provider ? openRouterClient(key, this.#send, {timeout: 30000, operation: {path: '/embeddings', responseBytes: this.#responseBytes}}, log)
      : openAIClient(key, '/embeddings', this.#responseBytes, this.#send)
    using receipt = await this.#admit?.(ctx)
    if (receipt === null) return fundingRefused
    log?.emit('trace', 'embedding.dispatch', {count: input.texts.length})
    let response
    try {
      const request = {model: selected.model, input: [...input.texts], ...(selected.model !== 'text-embedding-ada-002' && {dimensions: selected.embedding.dimensions}),
        encoding_format: 'float' as const, ...(selected.provider && {provider: {only: [selected.provider], allow_fallbacks: false}})}
      response = await client.embeddings.create(request, {signal: ctx.signal})
    } catch (error) {
      // A received refusal differs from losing an inference result. Neither
      // authorizes an SDK retry; the core keeps uncertainty on the original Call.
      if (selected.provider) return await httpRefusal(error, 'embedding', log, receipt) ?? unresolved(error, 'embedding', log)
      ctx.signal.throwIfAborted()
      if (error instanceof APIError) {
        const refusal = providerRefusal(error.status, error.error, 'OpenAI refused embedding request', error.headers)
        if (refusal) return refusal
      }
      log?.emit('warn', 'embedding.unresolved', {outcome: 'unknown'})
      return {status: 'unknown', value: {error: 'OpenAI embedding outcome is unknown', usage: null}}
    }
    await receipt?.settle(capture(response?.usage ?? null, this.#responseBytes))
    const refused = selected.provider && responseFailure(response, 'embedding', log)
    if (refused) return refused
    let usage: TokenUsage | null = null
    try {
      usage = tokenUsage(capture(response.usage == null ? null
        : {inputTokens: response.usage.prompt_tokens, totalTokens: response.usage.total_tokens}, 1024))
      if (response.model !== selected.responseModel) throw new Error('Embedding response model differs from the selected model')
      if (response.object !== 'list' || !Array.isArray(response.data)
        || response.data.length !== input.texts.length || response.data.some(row => !row || row.object !== 'embedding'
          || !Number.isSafeInteger(row.index) || row.index < 0 || row.index >= input.texts.length)
        || new Set(response.data.map(row => row.index)).size !== input.texts.length) throw new Error('Invalid embedding rows')
      const result = this.embedding.result(capture({space: input.space,
        vectors: [...response.data].sort((a, b) => a.index - b.index).map(row => row.embedding),
        usage,
      }, this.#responseBytes), input.texts.length)
      log?.emit('trace', 'embedding.completed', {count: result.vectors.length, outcome: 'completed'})
      return {status: 'completed', value: result}
    } catch (error) {
      log?.emit('warn', 'embedding.invalid', {outcome: 'failed'})
      return {status: 'failed', value: {error: failure(error), usage}}
    }
  }
}
