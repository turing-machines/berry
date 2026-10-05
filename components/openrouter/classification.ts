import {ClassificationResource, type ModelAccess} from '../../machine/models/resource.ts'
import { TypeSafeClient, APIError, APIConnectionError, type SystemOneRequestPayload } from '@typesafe-ai/sdk'
import { immutable, type Json } from '../../machine/memory/value.ts'
import { validateValue, type ToolDefinition } from '../../machine/control/tool-definition.ts'
import type { ToolResult } from '../../machine/control/tool.ts'
import type { Clock } from '../../machine/control/clock.ts'
import { apiError, readRetry, waitForRetry } from '../../adapters/models/retry.ts'
import { recoverInference } from '../../adapters/models/recovery.ts'
import { requestError } from './error.ts'
import { transportError } from '../../adapters/models/transport.ts'
import type {ClassificationDescriptor} from '../../machine/models/descriptor.ts'
import { readQuestions, readClassification, type ClassificationInput } from '../../machine/models/classification.ts'
import { ModelConstraintError } from '../../machine/models/constraints.ts'
import { contextError, inputLimit, textInputCapacity, textInputPolicy } from '../../machine/models/input.ts'

export class OpenRouterClassification extends ClassificationResource {
  static readonly endpoint = 'https://openrouter.ai/api'
  readonly recover = recoverInference
  readonly definition: ToolDefinition = { name: 'classify', description: 'Answer typed questions about the supplied state.',
    input: { type: 'object' }, output: { type: 'object' } }
  readonly #client: TypeSafeClient
  readonly #clock: Clock

  get admission(): Json {
    return {...textInputPolicy, request_maximum: textInputCapacity(this.descriptor.max_input_tokens ?? this.descriptor.context_length),
      question_maximum: textInputCapacity(this.descriptor.context_length),
      includes: 'Full encoded state (instructions and input) plus question criteria. Question batching never splits the shared state.'}
  }

  constructor(descriptor: ClassificationDescriptor, key: string, send: typeof fetch, clock: Clock, access: ModelAccess) {
    super(descriptor, access)
    if (!key) throw new Error('OpenRouter API key is required')
    if (descriptor.operation !== 'classification' || descriptor.interaction !== 'request'
      || descriptor.input_modalities.join() !== 'text' || descriptor.output_modalities.join() !== 'decisions'
      || Object.keys(descriptor.settings.properties ?? {}).length) throw new Error('Unsupported System One connection')
    this.#clock = clock
    this.#client = new TypeSafeClient({ apiKey: key, baseURL: OpenRouterClassification.endpoint, defaultModel: descriptor.id,
      retry: { maxRetries: 0 }, timeout: 10_000, logLevel: 'off', fetch: (url, init) => send(url, { ...init, redirect: 'error' }) })
  }

  prepare(input: ClassificationInput, settings: Readonly<Record<string, Json>>): Json {
    validateValue(settings, this.descriptor.settings)
    if (Object.keys(settings).length) throw new Error('System One does not accept generation settings')
    const questions = readQuestions(input.questions)
    for (const question of Object.values(questions)) {
      if (question.type === 'choice' && Object.keys(question.criteria).length > 255
        || question.type === 'score' && question.criteria.length > 10) throw new Error('System One question exceeds the supported number of criteria')
    }
    if (input.state !== null && typeof input.state !== 'string' && typeof input.state !== 'object') throw new Error('Unsupported System One state')
    const retry = readRetry(input.retry)
    const prepared = immutable({ model: this.descriptor.id, state: input.state, questions, ...(retry ? { retry } : {}) })
    ModelConstraintError.check(this.#capacity(prepared))
    return prepared
  }

  #capacity(prepared: Record<string, Json>) {
    const {retry: _retry, ...payload} = prepared
    return inputLimit(payload, this.descriptor.max_input_tokens ?? this.descriptor.context_length)
      ?? Object.entries(payload.questions as Record<string, Json>).map(([name, question]) =>
        inputLimit({state: payload.state!, questions: {[name]: question}}, this.descriptor.context_length, 0, `question:${name}`)).find(Boolean)
  }

  async execute(args: unknown, call: Readonly<{ id: string; signal: AbortSignal }>): Promise<ToolResult> {
    let request: Json
    try {
      const value = immutable(args) as { model: string; state: Json; questions: ClassificationInput['questions'] }
      if (!value || value.model !== this.descriptor.id || Object.keys(value).some(k => !['model', 'state', 'questions', 'retry'].includes(k))) {
        throw new Error('Invalid classification request')
      }
      request = this.prepare(value, {})
    } catch (error) { return {isError: true, content: error instanceof ModelConstraintError
      ? error.content : 'Invalid prepared classification request'} }
    const { retry, ...payload } = request as Record<string, Json>
    await waitForRetry(retry, this.#clock, call.signal)
    let wire: Record<string, Json>
    try {
      wire = await this.#client.systemOne(payload as unknown as SystemOneRequestPayload, { signal: call.signal }) as unknown as Record<string, Json>
    } catch (error) {
      call.signal.throwIfAborted()
      if (error instanceof APIError) {
        // Preserve the actionable limit, not arbitrary provider bodies that can
        // echo credentials or user content. This is a changed-input retry only.
        if (error.status === 400 && /max_tokens_exceeded|context_length_exceeded/.test(JSON.stringify(error.body))) {
          return {isError: true, content: contextError(this.descriptor.context_length)}
        }
        return { isError: true, content: requestError('OpenRouter classification', error.status, error.body, error.headers, this.#clock.now()) }
      }
      if (error instanceof APIConnectionError) return { isError: true, content: apiError('OpenRouter classification', undefined) }
      throw transportError(error)
    }
    try {
      if (!wire || typeof wire.model !== 'string') throw new Error('Missing serving model')
      const usage = wire.usage as Record<string, Json>
      if (!usage || ![usage.input_tokens, usage.output_tokens].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)) {
        throw new Error('Invalid classification usage')
      }
      const result = readClassification({ answers: wire.answers, usage,
        metadata: { model: wire.model, id: wire.id ?? null, provider: wire.provider ?? null } },
      (request as ClassificationInput).questions)
      return { isError: false, content: result }
    } catch { return { isError: true, content: 'Classification response does not match the requested questions' } }
  }
}
