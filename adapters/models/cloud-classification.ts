import {GatewayClient, GatewayFailure, type ClassificationProfile, type Replay} from '@berry/cloud-client/gateway'
import {readClassificationInput} from '@berry/cloud-client/classification'
import {ClassificationResource, type ModelAccess} from '../../machine/models/resource.ts'
import type {ClassificationDescriptor} from '../../machine/models/descriptor.ts'
import {readQuestions, readClassification, type ClassificationInput} from '../../machine/models/classification.ts'
import {inputLimit, textInputCapacity, textInputPolicy} from '../../machine/models/input.ts'
import {ModelConstraintError} from '../../machine/models/constraints.ts'
import {validateValue, type ToolDefinition} from '../../machine/control/tool-definition.ts'
import type {Clock} from '../../machine/control/clock.ts'
import type {Tool, ToolResult} from '../../machine/control/tool.ts'
import {immutable, type Json} from '../../machine/memory/value.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {readRetry, waitForRetry} from './retry.ts'
import {cloudSubmission} from './cloud-operation.ts'

type Prepared = {serviceRevision: string; input: string; retry?: Json}

/** A Classification resource funded through the same account as Cloud generation. */
export class CloudClassification extends ClassificationResource {
  readonly definition: ToolDefinition = {name: 'classify', description: 'Answer typed questions about complete state using the account allowance and retained Cloud operation.',
    input: {type: 'object'}, output: {type: 'object'}}
  readonly #profile: ClassificationProfile
  readonly #client: GatewayClient
  readonly #clock: Clock
  readonly #active: boolean
  constructor(descriptor: ClassificationDescriptor, profile: ClassificationProfile, client: GatewayClient, clock: Clock, access: ModelAccess, active: boolean) {
    super(descriptor, access)
    this.#profile = profile; this.#client = client; this.#clock = clock; this.#active = active
  }
  override get unavailable() {
    return this.#active ? undefined : 'This Cloud classification profile is retained for recovery. Refresh Cloud models and reopen the machine to select an available profile.'
  }
  override get admission(): Json {
    return {...textInputPolicy, request_maximum: textInputCapacity(this.#profile.inputTokens),
      question_maximum: textInputCapacity(this.#profile.contextTokens), funding: 'current-account-period',
      reservation: {input: this.#profile.inputTokens, output: this.#profile.outputTokens, basis: this.#profile.reservation === 'estimated-tokens-v1'
        ? 'server-estimated-input-with-bounded-company-coverage' : 'verified-full-native-ceilings'},
      includes: 'Complete shared state, instructions and every criterion. Local byte capacity is a planning estimate, never billing authority.',
      recovery: 'Read the original Cloud operation; missing output never permits another classification.'}
  }
  prepare(input: ClassificationInput, settings: Readonly<Record<string, Json>>): Json {
    if (this.unavailable) throw new Error(this.unavailable)
    validateValue(settings, this.descriptor.settings)
    if (Object.keys(settings).length) throw new Error('Cloud classification does not accept generation settings')
    const questions = readQuestions(input.questions), payload = immutable({state: input.state, questions}) as Record<string, Json>
    ModelConstraintError.check(inputLimit(payload, this.#profile.inputTokens)
      ?? Object.entries(questions).map(([name, question]) => inputLimit({state: input.state, questions: {[name]: question}},
        this.#profile.contextTokens, 0, `question:${name}`)).find(Boolean))
    const source = JSON.stringify(payload)
    readClassificationInput(source)
    const retry = readRetry(input.retry)
    return immutable({serviceRevision: this.#profile.revision, input: source, ...(retry ? {retry} : {})})
  }
  #request(args: unknown, callId: string) {
    const prepared = immutable(args) as Prepared
    if (!isObject(prepared) || !hasKeys(prepared, ['serviceRevision', 'input'], ['retry'])
      || prepared.serviceRevision !== this.#profile.revision || typeof prepared.input !== 'string') throw new Error('Invalid retained Cloud classification request')
    const wire = readClassificationInput(prepared.input), questions = readQuestions(wire.questions)
    readRetry(prepared.retry)
    return {prepared, questions, submission: cloudSubmission(callId, prepared)}
  }
  async execute(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult> {
    const request = this.#request(args, call.id)
    await waitForRetry(request.prepared.retry, this.#clock, call.signal)
    let status: number | undefined
    try {await this.#client.submit(request.submission, call.signal)} catch (error) {
      call.signal.throwIfAborted()
      if (error instanceof GatewayFailure) status = error.status
    }
    let replay: Replay
    try {replay = await this.#client.wait(request.submission, call.signal)} catch {
      throw new Error(`Cloud classification observation is unavailable${status === undefined ? '' : ` after HTTP ${status}`}. The original call and possible charge remain unresolved; recovery reads that operation only.`)
    }
    const result = this.#result(request.questions, replay)
    if (!result) throw new Error(`Cloud classification observation is ${replay.state}. A complete valid result was not established; preserve the original call and reconcile it without resubmitting.`)
    return result
  }
  async recover(args: unknown, call: Parameters<Tool['execute']>[1]): Promise<ToolResult | undefined> {
    const request = this.#request(args, call.id)
    try {return this.#result(request.questions, await this.#client.recover(request.submission, call.signal))} catch {return undefined}
  }
  #result(questions: ClassificationInput['questions'], replay: Replay): ToolResult | undefined {
    if (replay.state === 'cancelled') return {isError: true, content: {error: 'Cloud cancelled this classification before dispatch.', receipt: replay.page as unknown as Json}}
    if (replay.state !== 'complete' || replay.format !== 'json') return undefined
    const {observations: _pageObservations, ...receipt} = replay.page!
    const evidence = {receipt, providerId: replay.providerId, observations: replay.observations} as unknown as Json
    if (!replay.success) return {isError: true, content: {error: 'Cloud retained a complete supplier error. No replacement classification was sent.', evidence}}
    try {
      const body: unknown = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(replay.body))
      if (!isObject(body) || body.model !== this.#profile.model || body.id !== replay.providerId || !isObject(body.usage)
        || ![body.usage.input_tokens, body.usage.output_tokens].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)) return undefined
      const result = readClassification({answers: body.answers, usage: body.usage,
        metadata: {model: body.model, id: body.id, provider: body.provider ?? null, cloud: evidence}}, questions)
      return {isError: false, content: result as unknown as Json}
    } catch {return undefined}
  }
}
