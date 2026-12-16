import type {Content} from '../runtime/memory/content.ts'
import type {Control} from '../runtime/control/control.ts'
import type {InvocationContext} from '../runtime/control/executor.ts'
import {AudioResource} from '../adapters/realtime-audio/audio.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {GeminiLiveResource, type LiveAccess} from '../adapters/models/gemini-live/resource.ts'
import type {Logger} from '../utils/log.ts'
import {isObject} from '../utils/object.ts'
import type {BindingDefinition} from '../runtime/linking/binding.ts'
import {transcriptionKind, transcriptionRequirement} from '../runtime/models/transcription.ts'
import type {LocalModels} from './local-models.ts'

export function transcriptionFacility(binding: BindingDefinition) {
  return [transcriptionRequirement.ref, {...binding, id: transcriptionKind}] as const
}

// The socket and the selected live model must resolve the same audio calls.
export function realtimeAudio(runtime: () => Pick<Control, 'resident'>, access: LiveAccess | undefined, log?: Logger) {
  const channel = new AudioResource('audio.open', new SystemClock(), {seconds: 1860, connections: 2}, log)
  const bind = (access: LiveAccess) => new GeminiLiveResource(access, audioAttachments(runtime, channel), log).facility
  return {channel, bind, facilities: [channel.facility, ...(access ? [bind(access)] : [])]}
}

// Installed package preparation serializes acquisition. A host retains the
// exact binding and its supplier lease while admitted sessions can use it.
export function localAudio(runtime: () => Pick<Control, 'resident'>, models: LocalModels, provider: string | undefined,
  transcription: string | undefined, lifetime: AsyncDisposableStack, log?: Logger) {
  const audio = realtimeAudio(runtime, undefined, log)
  const bindings = new Map<string, BindingDefinition>()
  return {...audio, bindings, async acquire({ref}: Content, signal: AbortSignal) {
    const current = bindings.get(ref)
    if (current) return current
    const live = ref === GeminiLiveResource.requirement.ref
    if (!live && (ref !== transcriptionRequirement.ref || !transcription)) return
    try {
      const opened = await models.audio(signal, live ? undefined : transcription, live ? provider : null)
      const binding = opened.live ? audio.bind(opened.live)[1] : opened.facilities.get(ref)
      if (!binding) {await opened.close(); return}
      lifetime.defer(opened.close)
      bindings.set(ref, binding)
      return binding
    } catch (error) {
      signal.throwIfAborted()
      throw new Error(error instanceof Error ? error.message : 'Audio supplier unavailable.')
    }
  }}
}

// The consumer's identity comes from its admission. A routine can use a
// sibling audio call it opened, or lend it once in its immediate child's input.
export function audioAttachments(runtime: () => Pick<Control, 'resident'>, audio: AudioResource) {
  return (ctx: Pick<InvocationContext, 'id' | 'sessionId'>, id: string, milliseconds: number, signal: AbortSignal) => {
    signal.throwIfAborted()
    const session = runtime().resident(ctx.sessionId), caller = session.call(ctx.id).caller
    const source = session.call(id).view
    if (source.phase === 'ready' || source.outcome || source.cancellation) throw new Error('Audio source is no longer active')
    if (source.parent !== caller.id) {
      const lender = caller.view, input = lender.input.value
      if (!lender.parent || source.parent !== lender.parent || !isObject(input) || !isObject(input.audio)
        || input.audio.call !== id || typeof input.audio.milliseconds !== 'number' || !Number.isSafeInteger(input.audio.milliseconds)
        || input.audio.milliseconds < milliseconds) throw new Error('Audio source was not lent to this routine')
    }
    return audio.connection(ctx.sessionId, id).attach({invocation: ctx.id, sender: caller.id, source: id, milliseconds}, signal)
  }
}
