import {Content} from '../../../runtime/memory/content.ts'
import {Resource} from '../../resource.ts'
import type {Value} from '../../../runtime/memory/value.ts'
import {operationSchema, resultObject, type Operation} from '../../../runtime/linking/contract.ts'
import type {BindingDefinition} from '../../../runtime/linking/binding.ts'
import type {Executor, InvocationContext} from '../../../runtime/control/executor.ts'
import type {Outcome} from '../../../runtime/control/outcome.ts'
import type {AudioAttachment} from '../../realtime-audio/attachment.ts'
import {ModelFunctions} from '../model-functions.ts'
import type {ModelAccess} from '../access.ts'
import type {Logger} from '../../../utils/log.ts'
import {interrupted} from '../../../utils/promise.ts'
import {sdkConnection, type GeminiConnection, type GeminiCallbacks} from './connection.ts'
import {GeminiConversation, type LiveLimits} from './conversation.ts'
import {liveConfig, liveSetup, type LiveSetup} from './setup.ts'

export type LiveAccess = Readonly<{provider: string; identity: Value; model: string; limits: LiveLimits; tools: boolean
  open(ctx: InvocationContext, setup: LiveSetup, callbacks: GeminiCallbacks, signal: AbortSignal): Promise<GeminiConnection> | GeminiConnection}>
export type AttachAudio = (ctx: InvocationContext, source: string, milliseconds: number, signal: AbortSignal) => AudioAttachment

type Input = Readonly<{instructions: string; audio: {call: string; milliseconds: number}; tools?: readonly Operation[];
  voice?: string; max_output_tokens?: number}>

// Admission and recovery remain ordinary Calls. The selected supplier owns the
// provider protocol. Only the placement can lend an active audio connection.
export class GeminiLiveResource extends Resource implements Executor {
  readonly interfaces = Object.freeze([Object.freeze({name: 'live', version: 1})])
  static readonly requirement = new Content({kind: 'live'}, 1024)
  readonly facility: readonly [string, BindingDefinition]
  readonly #access: LiveAccess
  readonly #attach: AttachAudio
  readonly #log: Logger | undefined
  readonly #uses = new WeakMap<AbortSignal, {stop: AbortController; done: Promise<Outcome>}>()

  constructor(access: LiveAccess, attach: AttachAudio, log?: Logger) {
    const body = new Content({model: access.model, access: access.identity, limits: access.limits, tools: access.tools}, 8192)
    super({package: access.provider, id: access.model, identity: body.ref})
    this.#access = access
    this.#attach = attach
    this.#log = log?.scope('gemini.live')
    this.facility = [GeminiLiveResource.requirement.ref, {id: 'live/' + body.ref, body: body.value, imports: {'content_retain': 'content_retain'},
      description: 'Talk with the selected live model using a lent duplex audio call. Read transcript, turn and tool proposal messages. Send tool results or close the original call.',
      input: {type: 'object', required: ['audio', 'instructions'], additionalProperties: false, properties: {
        instructions: {type: 'string', minLength: 1, maxLength: 16384},
        audio: {type: 'object', required: ['call', 'milliseconds'], additionalProperties: false, properties: {
          call: {type: 'string', minLength: 1}, milliseconds: {type: 'integer', minimum: 10, multipleOf: 10, maximum: access.limits.milliseconds}}},
        tools: {type: 'array', maxItems: access.tools ? 16 : 0, items: operationSchema},
        voice: {enum: ['Aoede', 'Kore', 'Puck', 'Charon', 'Fenrir']},
        max_output_tokens: {type: 'integer', minimum: 1, maximum: access.limits.tokens}}},
      output: resultObject({reason: {type: 'string'}, turns: {type: 'integer'}, inputFrames: {type: 'integer'}, inputComplete: {type: 'boolean'},
        continuations: {type: 'integer'}, omittedFrames: {type: 'integer'}, media: {type: 'object'}, provider: {type: ['object', 'null']}}), executor: this}]
  }

  static byKey(model: string, credential: ModelAccess, limits: LiveLimits, endpoint = 'https://generativelanguage.googleapis.com'): LiveAccess {
    return {provider: 'gemini', model, identity: {credential: credential.identity, endpoint}, limits, tools: true, async open(_call, setup, callbacks, signal) {
      const key = await credential.key(signal)
      signal.throwIfAborted()
      const authorize = limits.continuation && (async (renewal: AbortSignal) => {
        if (await credential.key(renewal) !== key) throw new Error('Original Gemini credential is unavailable')
      })
      return sdkConnection(key, model, endpoint, authorize, liveConfig(setup, !!authorize), callbacks, signal)
    }}
  }

  async execute(ctx: InvocationContext): Promise<Outcome> {
    const input = ctx.input as Input, stop = new AbortController()
    const signal = AbortSignal.any([ctx.signal, stop.signal])
    signal.throwIfAborted()
    const log = this.#log?.with({callId: ctx.id, rootId: ctx.sessionId, executionId: ctx.threadId})
    const functions = new ModelFunctions(input.tools ?? [])
    const setup = liveSetup(input.instructions, functions, input.voice ?? 'Aoede', input.max_output_tokens ?? Math.min(1024, this.#access.limits.tokens))
    let media: AudioAttachment
    try {media = this.#attach(ctx, input.audio.call, input.audio.milliseconds, signal)}
    catch {return {status: 'failed', value: {error: 'The original audio call was not lent or is unavailable'}}}
    log?.emit('trace', 'live.open')
    const conversation = new GeminiConversation(ctx, media, functions, this.#access.limits, log)
    const done = conversation.run((callbacks, lifetime) => this.#access.open(ctx, setup, callbacks, lifetime))
    this.#uses.set(ctx.signal, {stop, done})
    const outcome = await done
    this.#uses.delete(ctx.signal)
    log?.emit(outcome.status === 'completed' ? 'trace' : 'warn', 'live.closed', {outcome: outcome.status})
    return outcome
  }

  async release(lifetime: AbortSignal, signal: AbortSignal) {
    const use = this.#uses.get(lifetime)
    if (!use) return
    use.stop.abort()
    await interrupted(use.done, signal)
  }
}
