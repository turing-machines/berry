import type {LiveServerMessage} from '@google/genai'
import type {InvocationContext} from '../../../runtime/control/executor.ts'
import type {Outcome} from '../../../runtime/control/outcome.ts'
import type {Reference} from '../../../runtime/memory/reference.ts'
import {encode, type Value} from '../../../runtime/memory/value.ts'
import type {AudioAttachment} from '../../realtime-audio/attachment.ts'
import {isObject, hasKeys} from '../../../utils/object.ts'
import {validateBase64} from '../../../utils/base64.ts'
import {pcmBytes, pcmSamples} from '../../../utils/pcm.ts'
import {interrupted} from '../../../utils/promise.ts'
import {logError, type Logger} from '../../../utils/log.ts'
import type {ModelFunctions} from '../model-functions.ts'
import type {GeminiCallbacks, GeminiConnection, GeminiMessage} from './connection.ts'

export type LiveLimits = Readonly<{milliseconds: number; turns: number; outputSamples: number; tokens: number; continuation?: 'provider_checkpoint'}>

// One invocation owns its media lease, supplier connection and ordered
// observations. Only the caller can turn a provider proposal into a child Call.
export class GeminiConversation {
  readonly #ctx: InvocationContext
  readonly #media: AudioAttachment
  readonly #functions: ModelFunctions
  readonly #limits: LiveLimits
  readonly #log: Logger | undefined
  readonly #stop = new AbortController()
  readonly #stopInput = new AbortController()
  readonly #lifetime: AbortSignal
  readonly #signal: AbortSignal
  readonly #ready = Promise.withResolvers<void>()
  readonly #done = Promise.withResolvers<string>()
  readonly #proposals = new Map<string, {name: string; status: 'offered' | 'cancelled' | 'answered'}>()
  readonly #submitted = new Map<number, ReturnType<typeof Promise.withResolvers<void>>>()
  #connection?: GeminiConnection
  #events = Promise.resolve()
  #output = Promise.resolve()
  #inputFrames = 0
  #sequence = 0
  #turns = 0
  #samples = 0
  #remoteEnded = false
  #releasing = false
  #inputComplete = false
  #turn: 'idle' | 'responding' | 'complete' = 'idle'
  #checkpoint: string | true | undefined
  #retirement: NodeJS.Timeout | undefined
  #continuing: ReturnType<typeof Promise.withResolvers<void>> | undefined
  #generation = 0
  #omitted = 0

  constructor(ctx: InvocationContext, media: AudioAttachment, functions: ModelFunctions, limits: LiveLimits, log?: Logger) {
    this.#ctx = ctx
    this.#media = media
    this.#functions = functions
    this.#limits = limits
    this.#log = log
    this.#lifetime = AbortSignal.any([ctx.signal, media.signal, AbortSignal.timeout(limits.milliseconds + 60000)])
    this.#signal = AbortSignal.any([this.#lifetime, this.#stop.signal])
    void this.#done.promise.catch(() => {})
  }

  async run(connect: (callbacks: GeminiCallbacks, signal: AbortSignal) => GeminiConnection | Promise<GeminiConnection>): Promise<Outcome> {
    const signal = this.#signal
    let input: Promise<void> | undefined, commands: Promise<void> | undefined
    let reason: string | undefined, failed = false, refused = false
    try {
      signal.throwIfAborted()
      this.#media.startOutput(this.#limits.outputSamples)
      this.#connection = await connect({message: value => this.#observe(value), drain: () => this.#events,
        failed: evidence => {refused = evidence === 'not-dispatched'; this.#done.reject(new Error('Gemini transport failed'))},
        closed: () => {void this.#events.then(() => {
          if (!this.#releasing && !this.#remoteEnded) this.#done.reject(new Error('Original provider connection ended'))
        }, error => this.#done.reject(error))}}, this.#lifetime)
      await interrupted(Promise.race([this.#ready.promise, this.#done.promise]), AbortSignal.any([signal, AbortSignal.timeout(15000)]))
      signal.throwIfAborted()
      if (!this.#remoteEnded) {
        await this.#emit({type: 'live.ready'})
        const accepting = AbortSignal.any([signal, this.#stopInput.signal])
        input = this.#capture(accepting).catch(error => this.#done.reject(error))
        commands = this.#commands(accepting).catch(error => {if (!accepting.aborted) this.#done.reject(error)})
      }
      const outputFailed = this.#media.outputFailed.then(() => {throw new Error('Audio output failed')})
      reason = await interrupted(Promise.race([this.#done.promise, outputFailed]), signal)
      if (reason === 'turn-complete' || reason === 'response-limit' || this.#remoteEnded) {
        await interrupted(this.#media.finishOutput(), signal)
      }
    } catch (error) {
      failed = true
      this.#log?.emit('warn', 'live.interrupted', {...logError(error), count: this.#inputFrames})
    }
    finally {
      this.#releasing = true
      clearTimeout(this.#retirement)
      this.#stop.abort()
      try {await this.#connection?.close()}
      finally {
        await Promise.allSettled([this.#events, input, commands])
        await this.#media.close()
      }
    }
    return {status: failed ? this.#connection && !refused ? 'unknown' : 'failed' : 'completed', value: {
      reason: reason ?? 'connection-interrupted', turns: this.#turns, inputFrames: this.#inputFrames, inputComplete: this.#inputComplete,
      continuations: this.#generation, omittedFrames: this.#omitted, media: this.#media.observation(), provider: this.#connection?.observation ?? null}}
  }

  #finish(reason: string) {
    // Stop dispatch synchronously at the terminal receipt. Already accepted
    // output has its own clock and can still drain to the original browser.
    this.#stopInput.abort()
    this.#done.resolve(reason)
  }

  #emit(value: Value) {
    return this.#output = this.#output.then(() => {
      this.#signal.throwIfAborted()
      return interrupted(this.#ctx.io.write(value), AbortSignal.any([this.#signal, AbortSignal.timeout(5000)]))
    })
  }

  #observe(message: GeminiMessage) {
    if (this.#releasing) return
    if (message.kind === 'submitted') {
      const pending = this.#submitted.get(message.id)
      if (!pending) {this.#done.reject(new Error('Unexpected Gemini submission receipt')); return}
      this.#submitted.delete(message.id)
      pending.resolve()
      return
    }
    // Keep provider order even when retaining PCM or admitting output takes
    // longer than reading the next frame. Submission receipts can still drain.
    this.#events = this.#events.then(async () => {
      if (message.kind === 'ready') {
        if (message.generation === 0) this.#ready.resolve()
        else {
          if (!this.#continuing || message.generation !== this.#generation + 1) throw new Error('Unexpected Gemini continuation')
          this.#generation = message.generation
          clearTimeout(this.#retirement)
          this.#retirement = undefined
          this.#continuing.resolve()
          this.#continuing = undefined
          await this.#emit({type: 'live.continued', generation: this.#generation, omittedFrames: this.#omitted})
        }
      }
      else if (message.kind === 'ended') {
        this.#remoteEnded = true
        this.#finish('provider-' + message.reason)
      } else if (message.kind === 'failure') throw new Error(message.reason)
      else if (message.kind === 'event' || message.kind === 'retired') {
        await this.#event(message.value, message.kind === 'retired')
        if (!this.#releasing) this.#connection!.send({kind: 'ack', id: message.id})
        if (message.kind === 'event') await this.#continue()
      }
    })
    void this.#events.catch(error => this.#done.reject(error))
  }

  #drain() {
    return interrupted(Promise.all([...this.#submitted.values()].map(item => item.promise)),
      AbortSignal.any([this.#signal, AbortSignal.timeout(2500)]))
  }

  get #pendingTools() {
    return Array.from(this.#proposals.values()).filter(item => item.status === 'offered').length
  }

  async #continue() {
    const connection = this.#connection, checkpoint = this.#checkpoint
    if (!this.#retirement || !checkpoint || !connection?.resume || this.#continuing || this.#turn === 'responding'
      || this.#pendingTools || this.#stopInput.signal.aborted || this.#releasing) return
    this.#continuing = Promise.withResolvers<void>()
    this.#checkpoint = undefined
    await this.#drain()
    await this.#media.interruptOutput()
    await connection.resume(checkpoint, this.#signal)
  }

  async #submit(value: Value, lifetime: AbortSignal) {
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(2500)])
    while (this.#submitted.size >= this.#connection!.inputWindow) {
      await interrupted(this.#submitted.values().next().value!.promise, signal)
    }
    signal.throwIfAborted()
    if (this.#continuing) return false
    const id = ++this.#sequence, receipt = Promise.withResolvers<void>()
    this.#submitted.set(id, receipt)
    this.#connection!.send({kind: 'realtimeInput', id, value})
    return true
  }

  async #capture(signal: AbortSignal) {
    const media = this.#media
    const frames: Value[] = []
    let written = Promise.resolve()
    const retain = async () => {
      // One segment can commit while the next is captured. A slow consumer
      // propagates backpressure at the next boundary without accumulating PCM.
      await written
      if (!frames.length) return
      const batch = frames.splice(0)
      written = this.#ctx.content.retain(batch).then(ref => this.#emit({type: 'live.input', frames: ref}))
      void written.catch(error => {if (!this.#releasing) this.#done.reject(error)})
    }
    const capture = await media.capture(async frame => {
      const data = Buffer.from(pcmBytes(frame.samples)).toString('base64')
      const observed = {track: frame.track, epoch: frame.epoch, sequence: frame.sequence, position: frame.position,
        receivedAt: frame.receivedAt, format: frame.format, data}
      frames.push(observed)
      this.#inputFrames++
      if (!await this.#submit({audio: {data, mimeType: 'audio/pcm;rate=48000'}}, signal)) {
        frames[frames.length - 1] = {...observed, submission: 'omitted-during-continuation'}
        this.#omitted++
      }
      if (frames.length === 100) await retain()
    }, signal, false)
    await retain()
    await written
    if (signal.aborted || this.#remoteEnded || this.#releasing) return
    if (!capture.complete) throw new Error('Incomplete audio capture: ' + capture.reason)
    this.#inputComplete = true
    await this.#drain()
    while (!await this.#submit({audioStreamEnd: true}, signal)) {
      if (this.#continuing) await interrupted(this.#continuing.promise, signal)
    }
    await this.#drain()
    if (this.#turn === 'complete') this.#finish('turn-complete')
  }

  async #commands(signal: AbortSignal) {
    for (;;) {
      const message = await interrupted(this.#ctx.io.read(), signal)
      signal.throwIfAborted()
      if (message.done) return
      const value = message.value
      if (!isObject(value)) throw new Error('Invalid live command')
      if (hasKeys(value, ['type']) && value.type === 'close') {this.#finish('closed-by-caller'); return}
      if (!hasKeys(value, ['type', 'id', 'outcome']) || value.type !== 'tool.result' || typeof value.id !== 'string')
        throw new Error('Expected a pending tool result')
      const tool = this.#proposals.get(value.id)
      if (tool?.status === 'cancelled') continue
      if (tool?.status !== 'offered') throw new Error('The provider has no such pending proposal')
      tool.status = 'answered'
      this.#connection!.send({kind: 'tools', value: {functionResponses: [{id: value.id, name: tool.name, response: {result: value.outcome as Value}}]}})
    }
  }

  async #event(value: Value, retired: boolean) {
    if (!isObject(value)) throw new Error('Invalid provider message')
    const event = value as unknown as LiveServerMessage
    // Resumption handles are credentials. A checkpoint does not grant a new
    // connection. An unexpected loss leaves the original effects uncertain.
    const {sessionResumptionUpdate: _checkpoint, ...observed} = value
    const content = event.serverContent
    const ref: Reference = await this.#ctx.content.retain(encode(observed as Value))
    await this.#emit({type: 'live.observation', event: ref, retired})
    if (retired) return
    if (event.usageMetadata) await this.#emit({type: 'live.usage', usage: value.usageMetadata!})
    if (this.#stopInput.signal.aborted) return
    if (content?.modelTurn || event.toolCall || content?.interrupted) {
      this.#turn = 'responding'
      this.#checkpoint = undefined
    }
    if (isObject(_checkpoint)) this.#checkpoint = _checkpoint.resumable !== true ? undefined
      : typeof _checkpoint.newHandle === 'string' && _checkpoint.newHandle.length > 0 && _checkpoint.newHandle.length <= 4096 ? _checkpoint.newHandle
      : _checkpoint.handleAvailable === true ? true : undefined
    if (event.goAway && !this.#retirement) {
      const duration = /^(\d+(?:\.\d+)?)s$/.exec(event.goAway.timeLeft ?? '')
      if (!this.#connection?.resume || this.#generation >= 4 || !duration || Number(duration[1]) <= 0) throw new Error('Unusable Gemini continuation')
      this.#retirement = setTimeout(() => this.#done.reject(new Error('Original Gemini checkpoint expired')), Math.min(30000, Number(duration[1]) * 1000))
    }
    if (content?.interrupted) {
      await this.#media.interruptOutput()
      await this.#emit({type: 'live.interrupted'})
    }
    for (const part of content?.modelTurn?.parts ?? []) if (part.inlineData) {
      const {mimeType, data} = part.inlineData
      if (mimeType !== 'audio/pcm;rate=24000' || !data) throw new Error('Unsupported output audio')
      validateBase64(data)
      const samples = pcmSamples(Buffer.from(data, 'base64'))
      this.#samples += samples.length
      if (!samples.length || this.#samples > this.#limits.outputSamples) throw new Error('Output audio allowance exceeded')
      this.#media.write(samples)
    }
    for (const [role, transcript] of [['user', content?.inputTranscription], ['assistant', content?.outputTranscription]] as const)
      if (transcript?.text) await this.#emit({type: 'live.transcript', role, text: transcript.text, final: transcript.finished ?? false})
    for (const id of event.toolCallCancellation?.ids ?? []) {
      const tool = this.#proposals.get(id)
      if (!tool) throw new Error('Unknown Gemini tool cancellation')
      if (tool.status === 'offered') {
        tool.status = 'cancelled'
        await this.#emit({type: 'tool.cancel', id})
      }
    }
    for (const fn of event.toolCall?.functionCalls ?? []) {
      if (!fn.id || fn.id.length > 256 || !fn.name || this.#proposals.has(fn.id) || this.#proposals.size >= 256 || this.#pendingTools >= 16)
        throw new Error('Invalid or repeated Gemini tool proposal')
      const proposal = this.#functions.proposal(fn.id, fn.name, () => fn.args ?? {}, 32768)
      this.#proposals.set(fn.id, {name: fn.name, status: 'offered'})
      await this.#emit({type: 'tool.call', proposal})
    }
    if (content?.turnComplete) {
      if (!this.#samples && (content.waitingForInput || content.turnCompleteReason === 'NEED_MORE_INPUT')) {
        this.#turn = 'idle'
        await this.#emit({type: 'live.listening'})
        return
      }
      this.#turns++
      this.#samples = 0
      this.#turn = 'complete'
      this.#media.flushOutput()
      await this.#emit({type: 'live.turn', turn: this.#turns, reason: content.turnCompleteReason ?? null, waitingForInput: content.waitingForInput ?? false})
      if (this.#inputComplete) this.#finish('turn-complete')
      else if (this.#connection!.responseLimit === 'runtime' && this.#turns >= this.#limits.turns) this.#finish('response-limit')
    }
  }
}
