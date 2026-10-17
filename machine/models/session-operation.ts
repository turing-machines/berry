import {immutable} from '../memory/value.ts'
import type {Tool, ToolResult} from '../control/tool.ts'
import type {ModelAccounting} from './accounting.ts'
import type {ModelSessionResource} from './resource.ts'
import {readModelSessionCommand, type ModelSession, type ModelSessionAudio} from './session.ts'
import {readGeneration} from './generation.ts'
import type {AudioAttachment, AudioAttachments, CapturedAudio} from '../audio-attachment.ts'

// The existing catalog projects one bounded invocation over the opened use.
// Each response is admitted by an ordinary sender call and metered by Usage.
// The invocation occupies one Tool slot for its declared finite lifetime.
export function modelSessionOperation(resource: ModelSessionResource, accounting?: ModelAccounting, attachments?: AudioAttachments): Tool {
  const open = resource.open.bind(resource), authorize = resource.authorize.bind(resource)
  const descriptor = resource.descriptor, clock = resource.clock, definition = immutable(resource.definition)
  return {definition, execute: async (args, call) => {
    if (!call.port) return {isError: true, content: {error: 'A model session requires its admitted duplex Port'}}
    if (descriptor.input_audio?.delivery === 'stream' && (!accounting || descriptor.session.metering === 'session' && !accounting.observe))
      return {isError: true, content: {error: 'Streaming model input requires the existing Usage admission owner'}}
    const lifetime = new AbortController(), timerStop = new AbortController()
    const signal = AbortSignal.any([call.signal, lifetime.signal])
    const timer = clock.wait(descriptor.session.max_duration_ms, timerStop.signal).then(() => {
      lifetime.abort(new Error('Model session lifetime exhausted'))
    }, () => {})
    let session: ModelSession | undefined, attachment: AudioAttachment | undefined, responses = 0, emitted = 0
    const sources = new Set<string>()
    let stream: ModelSessionAudio | undefined
    const denied = (): ToolResult => ({isError: true, content: {error: {type: 'connection_unavailable',
      message: 'The original model access is unavailable. No further response was dispatched; restore access or prepare a new connection explicitly.'}, responses}})
    try {
      signal.throwIfAborted()
      try {await authorize()} catch {signal.throwIfAborted(); return denied()}
      signal.throwIfAborted()
      session = await open(args, signal, {callId: call.id})
      const lost = session.closed.then(() => {throw new Error('Model session connection ended; unfinished inference must not be replayed')})
      // Observe rejection even while cleanup is running.
      void lost.catch(() => {})
      const wait = <T>(operation: Promise<T>) => interrupted(Promise.race([operation, lost]),
        attachment ? AbortSignal.any([signal, attachment.signal]) : signal)
      await wait(call.port.emit({id: 'session:ready', kind: 'progress', content: {type: 'session.ready', observation: session.ready}}))
      const receive = async (cancel = signal) => {
        const message = await interrupted(wait(call.port!.receive()), cancel)
        const command = readModelSessionCommand(message.content)
        if (!message.source || !('call' in message.source) || sources.has(message.source.call)) throw new Error('Each session command requires a distinct admitted sender call')
        sources.add(message.source.call)
        return {message: {...message, source: message.source}, command}
      }
      const emit = async (message: Awaited<ReturnType<typeof receive>>['message'], result: ToolResult, final = false) => {
        const audio = session!.takeAudio?.()
        let delivery: string | null = null
        if (attachment && stream && final) {
          try {await attachment.finishOutput(); delivery = 'locally-accepted'}
          catch {delivery = 'incomplete-no-retry'}
        } else if (attachment && stream) delivery = 'streaming'
        else if (attachment && audio) {
          try {await attachment.play(audio); delivery = 'locally-accepted'}
          catch {delivery = 'incomplete-no-retry'}
        }
        if (final) await attachment?.close()
        // Closing the lease aborts its local IO signal. The original invocation
        // still admits the semantic result and its distinct cleanup observation.
        await interrupted(Promise.race([call.port!.emit({id: `session:response:${++emitted}`, kind: 'message',
          content: {type: 'session.response', request: message.id, source: message.source!, result,
            ...(attachment ? {media: {observation: attachment.observation(), delivery}} : {})}}), lost]), signal)
        if (delivery === 'incomplete-no-retry') throw new Error('Audio delivery ended; model evidence and charge remain recorded, output will not be retried')
      }
      for (;;) {
        const {message, command} = await receive()
        if (command.type === 'close') {
          const observation = await session.close()
          return {isError: false, content: {status: 'closed', responses, observation}}
        }
        if (command.type === 'listen') {
          if (descriptor.session.trigger !== 'voice_activity' || !session.listen || !accounting?.observe || !attachments
            || command.audio.milliseconds * 48 > descriptor.input_audio!.max_samples)
            throw new Error('This connection does not admit the requested continuous audio use')
          attachment = await attachments({invocation: call.id, sender: message.source!.call,
            source: command.audio.call, milliseconds: command.audio.milliseconds}, signal)
          const media = attachment
          media.startOutput(descriptor.output_audio!.max_buffer_samples!)
          stream = {capture: (consume, cancel, retain) => media.capture(consume, cancel, retain), write: samples => media.write(samples),
            flush: () => media.flushOutput(), interrupt: () => media.interruptOutput(), failed: media.outputFailed,
            finish: async cancel => {
              const stopped = AbortSignal.any([signal, media.signal, cancel])
              stopped.throwIfAborted()
              await interrupted(media.finishOutput(), stopped)
              return media.observation()
            }}
          const listen = session.listen.bind(session), audio = stream
          const operation: Tool = {definition, execute: async () => listen(signal, audio, {
            authorize: async () => {await wait(authorize()); signal.throwIfAborted()},
            receive: async cancel => {
              const next = await receive(cancel)
              await wait(authorize())
              return next.command
            },
            emit: async event => {
              let allowed = true
              if (event.type === 'response' && event.complete)
                allowed = await accounting.observe!(descriptor, message.source!.call, `turn:${event.turn}`, event.result)
              if (event.type === 'connection' && event.phase === 'continuing')
                allowed = await accounting.observe!(descriptor, message.source!.call, `continuation:${event.continuation}`,
                  {isError: false, content: {usage: null, observation: event.observation}})
              // Observation has its own deadline. A stalled semantic reader
              // cannot keep a dependent microphone/model running indefinitely.
              const deadline = new AbortController(), timerStop = new AbortController()
              const timer = clock.wait(2000, timerStop.signal).then(() => deadline.abort(new Error('Live semantic output admission timed out')), () => {})
              try {
                await interrupted(call.port!.emit({id: `session:event:${++emitted}`, kind: 'message', content: {
                  type: 'session.event', request: message.id, source: message.source!, event,
                  media: media.observation()}}), AbortSignal.any([signal, deadline.signal]))
              } finally {timerStop.abort(); await timer}
              return allowed
            },
          })}
          const result = await accounting.bind(descriptor, operation, {session: call.id, message: message.id, source: message.source!})
            .execute(command, {id: message.source!.call, signal})
          await media.close()
          return {isError: result.isError, content: {result: result.content, media: media.observation()}}
        }
        if (descriptor.session.trigger === 'voice_activity') throw new Error('This connection requires an explicit bounded listen command before audio or provider activity')
        if (responses >= descriptor.session.max_responses) throw new Error('Model session response allowance exhausted')
        try {await wait(authorize())} catch {signal.throwIfAborted(); return denied()}
        signal.throwIfAborted()
        if ('audio' in command) {
          if (!descriptor.input_audio || !attachments || command.audio.milliseconds * 48 > descriptor.input_audio.max_samples)
            throw new Error('This model invocation has no admitted audio attachment profile')
          attachment = await attachments({invocation: call.id, sender: message.source!.call, source: command.audio.call, milliseconds: command.audio.milliseconds}, signal)
          if (descriptor.input_audio.delivery === 'stream') {
            attachment.startOutput(descriptor.output_audio!.max_buffer_samples!)
            const media = attachment
            stream = {capture: (consume, cancel) => media.capture(consume, cancel), write: samples => media.write(samples),
              flush: () => media.flushOutput(), interrupt: () => media.interruptOutput(), failed: media.outputFailed}
          }
        }
        let captured: CapturedAudio | undefined
        if (attachment && !stream) {
          captured = await attachment.capture()
          if (!captured.complete) {
            await attachment.close()
            return {isError: true, content: {error: 'Audio input is incomplete; no model input or inference was dispatched',
              media: attachment.observation(), reason: captured.reason,
              // A failed bounded acquisition retains its partial packets in the
              // original Tool outcome without creating a model charge receipt.
              frames: captured.frames.map(frame => ({...frame, samples: Array.from(frame.samples)}))}}
          }
          await wait(authorize())
        }
        // Some providers pause a single billed turn for blocking function calls.
        // Keep that one Usage dispatch pending through the admitted continuations;
        // tool batches are semantic yields, not separately priced completions.
        let responseMessage = message
        const operation: Tool = {definition, execute: async () => {
          let next = command
          for (;;) {
            const responseSignal = attachment ? AbortSignal.any([signal, attachment.signal]) : signal
            responseSignal.throwIfAborted()
            const result = await wait(session!.respond(next, responseSignal, captured, stream))
            captured = undefined
            responses++
            if (descriptor.session.metering !== 'turn' || result.isError || readGeneration(result.content).status !== 'tool_calls') return result
            await emit(responseMessage, result)
            const continuation = await receive()
            if (continuation.command.type !== 'respond' || !('results' in continuation.command))
              throw new Error('A billed model turn is waiting for its exact tool results; closing leaves its charge unknown')
            if (responses >= descriptor.session.max_responses) throw new Error('Model session response allowance exhausted')
            await wait(authorize())
            signal.throwIfAborted()
            responseMessage = continuation.message
            next = continuation.command
          }
        }}
        const scope = {session: call.id, message: message.id, source: message.source!}
        const metered = accounting?.bind(descriptor, operation, scope) ?? operation
        const result = await wait(metered.execute(command, {id: message.source!.call, signal}))
        await emit(responseMessage, result, true)
        attachment = undefined
        stream = undefined
        if (result.isError) return result
      }
    } catch (error) {
      if (!stream) throw error
      const observation = await session?.close()
      await attachment?.close()
      return {isError: true, content: {error: error instanceof Error ? error.message : 'Streaming model use ended',
        observation: observation ?? null, media: attachment?.observation() ?? null,
        recovery: 'No automatic retry. Inspect original media and Usage observations before admitting new work.'}}
    } finally {
      lifetime.abort(new Error('Model session invocation ended'))
      timerStop.abort()
      await timer
      try {await session?.close()} finally {await attachment?.close()}
    }
  }}
}

async function interrupted<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  const aborted = Promise.withResolvers<never>()
  const stop = () => aborted.reject(signal.reason)
  signal.addEventListener('abort', stop, {once: true})
  try {return await Promise.race([operation, aborted.promise])}
  finally {signal.removeEventListener('abort', stop)}
}
