import {Resource} from './resource.ts'
import {address, type Json} from './memory/value.ts'
import type {ServiceDriver, ServiceHandle} from './services.ts'
import type {AudioAttachment, AudioAttachmentScope, AudioIO} from './audio-attachment.ts'
import type {Binding} from './control/step.ts'
import {hasKeys, isObject} from '../utils/object.ts'
export type {AudioFrame as RealtimeAudioFrame, AudioWriteReceipt} from './audio-attachment.ts'

export const realtimeAudioInterface = Object.freeze({name: 'berry.webrtc-audio', version: 1})
export const realtimeOutputFormat = Object.freeze({encoding: 'pcm_s16le', sampleRate: 48000, channels: 1} as const)
export type PeerConfiguration = Readonly<{iceServers: readonly Readonly<{urls: string; username?: string; credential?: string}>[];
  iceTransportPolicy: 'all' | 'relay'; expiresAt?: number}>

export interface RealtimeAudioConnection extends ServiceHandle, AudioIO {
  readonly done: Promise<void>
  readonly generation: number
  // One client owns negotiation for this use. This is local participation
  // correlation under host admission, not a guest credential or recovery token.
  readonly peerClaim: string | undefined
  claimPeer(participant: string, signal: AbortSignal): Promise<PeerConfiguration>
  // One server offer and one answer with finite candidate sets. Gathering can
  // end at a bound with observed candidates; no trickle, restart or renegotiation.
  // SDP is ephemeral access material, never retained in State.
  offer(): Promise<Readonly<{type: 'offer'; sdp: string; track: 'audio'; mid: string}>>
  answer(sdp: string): Promise<void>
  // Host composition admits the exact scope before claiming exclusive frame IO.
  attach(scope: AudioAttachmentScope, signal: AbortSignal): AudioAttachment
  // Immediately fences old producers; completion joins the worker's queue cut.
  // Already submitted native/network/device audio cannot be retracted.
  cut(): Promise<Readonly<{generation: number}>>
  result(): Json
}

export function realtimeAudioBinding(resource: RealtimeAudioResource): Binding {
  const id = resource.component + '.open_audio'
  const maximum = resource.taskMaxSeconds
  return {id, version: address({implementation: 'task-audio-2', resource: resource.identity, driver: resource.version,
    ...(maximum !== 300 ? {max_seconds: maximum} : {})}),
    port: {input: true, output: true, limits: {messages: 8, bytes: 16384, pending: 2}},
    tool: {definition: {name: id, description: 'Open one task-scoped WebRTC audio use for a bounded wall-time. The returned call ID is usable only by this invocation. A machine-authorized client negotiates SDP through the audio channel; SDP is never Port content. Send {type: close} to join cleanup. Cancellation or expiry closes the original use without reconnecting.',
      input: {type: 'object', properties: {seconds: {type: 'integer', minimum: 1, maximum}}, required: ['seconds'], additionalProperties: false}},
      execute: async (args, call) => {
        if (!call.port || !isObject(args) || !hasKeys(args, ['seconds']) || !Number.isSafeInteger(args.seconds) || Number(args.seconds) < 1 || Number(args.seconds) > maximum)
          throw new Error(`Task audio requires its admitted Port and 1 to ${maximum} seconds`)
        const connection = await resource.start(call.id, {seconds: args.seconds as number}, call.signal)
        let error: string | null = null, cleanup: string | null = null
        try {
          await call.port.emit({id: 'audio:ready', kind: 'progress', content: {type: 'audio.ready', call: call.id,
            component: resource.component, resource: resource.id, identity: resource.identity}})
          const message = await Promise.race([call.port.receive(), connection.done.then(() => undefined)])
          if (message && (!isObject(message.content) || !hasKeys(message.content, ['type']) || message.content.type !== 'close'))
            throw new Error('Task audio accepts only close; negotiation uses the authorized host channel')
        } catch (failure) {error = failure instanceof Error ? failure.message : 'Audio use ended without a valid completion'}
        // Preserve the owner's final facts even when done rejects. A failure to
        // complete media and confirmation of process release are independent.
        try {await connection.close()}
        catch (failure) {cleanup = failure instanceof Error ? failure.message : 'Audio release is unconfirmed'}
        const observation = connection.result()
        return {isError: error !== null || cleanup !== null,
          content: error !== null || cleanup !== null ? {error, cleanup, observation} : observation}
      }}}
}

// A transport access scope, supplied by an installation. The same actual owner
// is the Services driver; there is no independent call/session registry.
export abstract class RealtimeAudioResource extends Resource implements ServiceDriver {
  // A negotiated call ends with its peer and host; it is never restarted.
  readonly temporary = true
  get interfaces() {return [realtimeAudioInterface]}
  get taskMaxSeconds(): number {return 300}
  abstract readonly name: string
  abstract readonly version: string
  abstract validate(configuration: Json): Promise<void>
  abstract start(id: string, configuration: Json, signal: AbortSignal): Promise<RealtimeAudioConnection>
  abstract connection(id: string): RealtimeAudioConnection | undefined
}
