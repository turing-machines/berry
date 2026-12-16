import {Content} from '../../runtime/memory/content.ts'
import {Resource} from '../resource.ts'
import type {Clock} from '../../runtime/time/clock.ts'
import type {Executor, InvocationContext} from '../../runtime/control/executor.ts'
import {failure, type Outcome} from '../../runtime/control/outcome.ts'
import type {BindingDefinition} from '../../runtime/linking/binding.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import type {Logger} from '../../utils/log.ts'
import type {AudioInvitation} from '../audio/invitation.ts'
import {audioWire} from '../audio/pcm.ts'
import {AudioConnection} from './connection.ts'
import {resultObject} from '../../runtime/linking/contract.ts'

type Limits = Readonly<{seconds: number; connections: number}>
type Use = Readonly<{session: string; connection: AudioConnection}>

// A transport exists only for the lifetime of its original admitted Call.
// Closing a browser or losing the host cannot create a replacement use.
export class AudioResource extends Resource implements Executor {
  static readonly interface = Object.freeze({name: 'audio.open', version: 1})
  static readonly requirement = new Content({kind: AudioResource.interface.name}, 1024)
  readonly interfaces = Object.freeze([AudioResource.interface])
  readonly facility: readonly [string, BindingDefinition]
  readonly #clock: Clock
  readonly #maximum: number
  readonly #uses = new Map<string, Use>()
  readonly #log: Logger | undefined

  constructor(id: string, clock: Clock, limits: Limits, log?: Logger) {
    if (!id.trim() || !Number.isSafeInteger(limits.connections) || limits.connections < 1
      || !Number.isSafeInteger(limits.seconds) || limits.seconds < 1 || limits.seconds > 3600)
      throw new Error('Audio requires a named transport and bounded call capacity')
    const body = new Content({requirement: AudioResource.requirement.ref, protocol: audioWire.protocol, ...limits}, 4096)
    super({package: 'realtime-audio', id, identity: body.ref})
    this.#clock = clock
    this.#maximum = limits.connections
    this.#log = log?.scope('audio')
    this.facility = [AudioResource.requirement.ref, {id: this.id, body: body.value,
      description: 'Open a bounded duplex audio connection. Connect a client to the original session and call from audio.ready. Send {type: "close"} to finish.',
      input: {type: 'object', required: ['seconds'], additionalProperties: false, properties: {seconds: {type: 'integer', minimum: 1, maximum: limits.seconds}}},
      output: resultObject({closed: {type: 'boolean'}, connected: {type: 'boolean'}, startedAt: {type: ['number', 'null']}, endedAt: {type: ['number', 'null']},
        input_frames: {type: 'integer'}, output_frames: {type: 'integer'}, remote_playback: {const: 'unobserved'}, error: {type: ['string', 'null']}}), executor: this}]
  }

  connection(session: string, call: string): AudioConnection {
    const use = this.#uses.get(call)
    if (!use || use.session !== session) throw new Error('Original audio call is unavailable in this session')
    return use.connection
  }

  async execute(ctx: InvocationContext): Promise<Outcome> {
    ctx.signal.throwIfAborted()
    if (this.#uses.size >= this.#maximum || this.#uses.has(ctx.id))
      return {status: 'failed', value: {error: 'Audio transport is at capacity'}}
    const connection = new AudioConnection((ctx.input as {seconds: number}).seconds, this.#clock, ctx.signal)
    this.#uses.set(ctx.id, {session: ctx.sessionId, connection})
    const log = this.#log?.with({rootId: ctx.sessionId, callId: ctx.id})
    try {
      log?.emit('trace', 'audio.open')
      await ctx.io.write({type: 'audio.ready', session: ctx.sessionId, call: ctx.id, deadline: connection.deadline} satisfies AudioInvitation)
      const end = Promise.race([ctx.io.read(), connection.closing.then(() => null), connection.done.then(() => null)])
      if (await Promise.race([connection.ready.then(() => true), end.then(() => false)]))
        await ctx.io.write({type: 'audio.connected', call: ctx.id})
      const message = await end
      if (message && !message.done && (!isObject(message.value) || !hasKeys(message.value, ['type']) || message.value.type !== 'close'))
        throw new Error('Audio input accepts a close message')
      await connection.close()
      await connection.done
      return {status: 'completed', value: connection.result()}
    } catch (error) {
      await connection.close()
      log?.emit('warn', 'audio.failed', {outcome: 'failed'})
      return {status: 'failed', value: {error: failure(error), observation: connection.result()}}
    } finally {this.#uses.delete(ctx.id)}
  }
}
