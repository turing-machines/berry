import type {Executor, InvocationContext} from '../../../runtime/control/executor.ts'
import type {BindingDefinition} from '../../../runtime/linking/binding.ts'
import {Contract} from '../../../runtime/linking/contract.ts'
import {Content} from '../../../runtime/memory/content.ts'
import {classification, readClassification} from '../../../runtime/models/classification.ts'
import type {Logger} from '../../../utils/log.ts'
import {isObject} from '../../../utils/object.ts'
import {modelAccessRefused, modelConfiguration, type ModelAccess} from '../access.ts'
import {fundingRefused, type ModelFunding} from '../funding.ts'
import {reportedUsage} from '../usage.ts'
import {httpRefusal, responseFailure, unresolved} from './failure.ts'
import {openRouterClient} from './client.ts'
import {decisionInput} from './decision-state.ts'

type Selection = Readonly<{model: string; inputModalities: readonly string[]}>
const selection = new Contract({input: {type: 'object', additionalProperties: false, required: ['model', 'inputModalities', 'access'],
  properties: {model: {type: 'string', minLength: 1}, access: {type: 'string', minLength: 1},
    inputModalities: {type: 'array', minItems: 1, uniqueItems: true, items: {enum: ['text', 'image']}}}}}, 4096)

export class OpenRouterClassification implements Executor {
  readonly #body: Content
  readonly #model: Selection
  readonly #access: ModelAccess
  readonly #send: typeof fetch
  readonly #admit: ModelFunding | undefined
  readonly #log: Logger | undefined

  constructor(selected: Selection, access: ModelAccess, send: typeof fetch = fetch, log?: Logger, admit?: ModelFunding) {
    this.#admit = admit
    this.#body = modelConfiguration(selected, access, selection, 8192)
    this.#model = this.#body.value as Selection
    this.#access = access
    this.#send = send
    this.#log = log?.scope('openrouter.classification')
  }

  binding(id: string): BindingDefinition {return {id, body: this.#body.value, ...classification, executor: this}}

  validate(body: Content): void {
    if (body.ref !== this.#body.ref) throw new Error('Classification binding changed')
  }

  async execute(ctx: InvocationContext): ReturnType<Executor['execute']> {
    const log = this.#log?.with({callId: ctx.id, rootId: ctx.sessionId, executionId: ctx.threadId})
    let input
    try {
      input = {model: this.#model.model, ...await decisionInput(ctx.input, this.#model.inputModalities, 8 * 1024 * 1024, ctx)}
      new Content(input, 8 * 1024 * 1024)
    } catch (error) {
      log?.emit('warn', 'classification.refused', {outcome: 'failed'})
      return {status: 'failed', value: {error: error instanceof Error ? error.message : 'Invalid classification request'}}
    }
    let key: string
    try {key = await this.#access.key(ctx.signal)} catch {return modelAccessRefused}
    ctx.signal.throwIfAborted()
    // The call signal owns cancellation. The SDK also requires a native timer duration.
    const timeout = Math.max(1, Math.min(ctx.remainingTimeMs, 2 ** 31 - 1))
    const client = openRouterClient(key, this.#send, {timeout, operation: {path: '/systemone', responseBytes: 8388608}}, log)
    using receipt = await this.#admit?.(ctx)
    if (receipt === null) return fundingRefused
    log?.emit('trace', 'classification.dispatch', {count: Object.keys(input.questions).length})
    let response: unknown
    try {response = await client.post('/systemone', {body: input, signal: ctx.signal})}
    catch (error) {
      return await httpRefusal(error, 'classification', log, receipt) ?? unresolved(error, 'classification', log)
    }
    // A received but unusable answer can still carry measured usage. Returning
    // a definite failure here never authorizes another paid inference.
    const usage = reportedUsage(response) ?? null
    await receipt?.settle(usage)
    const failure = responseFailure(response, 'classification', log)
    if (failure) return failure
    // The requested model can be an alias. Keep the revision the supplier
    // actually served alongside the exact selection in this Call's body.
    if (!isObject(response) || typeof response.model !== 'string' || !response.model.trim() || !usage)
      return {status: 'failed', value: {error: 'The classifier response omitted its model identity or usage. Check the provider’s response before repeating a paid request.', usage}}
    try {
      const value = readClassification({answers: response.answers, usage, metadata: {
        model: response.model, id: response.id ?? null, provider: response.provider ?? null}}, input.questions)
      log?.emit('trace', 'classification.completed', {outcome: 'completed'})
      return {status: 'completed', value}
    } catch {
      return {status: 'failed', value: {error: 'The classifier returned answers that do not match the questions. Check that each requested question has one answer of its declared type with valid scores or probabilities.', usage}}
    }
  }
}
