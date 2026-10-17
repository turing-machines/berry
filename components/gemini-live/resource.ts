import {schemaDocument} from '../../machine/control/tool-definition.ts'
import {sdkConnection, type GeminiConnection, type GeminiConnectionFactory} from './connection.ts'
import type {ActivityHandling, Behavior, Modality, LiveConnectConfig, LiveServerMessage, UsageMetadata} from '@google/genai'
import {ModelSessionResource, type ModelAccess} from '../../machine/models/resource.ts'
import type {ModelSessionDescriptor} from '../../machine/models/descriptor.ts'
import type {ModelSessionInput, ModelSessionCommand, ModelSession, ModelSessionAudio, ModelSessionExchange} from '../../machine/models/session.ts'
import type {Clock} from '../../machine/control/clock.ts'
import type {ToolResult} from '../../machine/control/tool.ts'
import {validateInput, validateValue, type ToolDefinition} from '../../machine/control/tool-definition.ts'
import {encode, immutable, type Json} from '../../machine/memory/value.ts'
import {Memory, reference} from '../../machine/memory/memory.ts'
import {exportBundle} from '../../machine/memory/bundle.ts'
import {readGeneration, type GenerationResult} from '../../machine/models/generation.ts'
import {validateBase64} from '../../utils/base64.ts'

const inputRetention = Object.freeze({frames: 100, segments: 8, milliseconds: 10000})
import type {ComponentContent} from '../contracts.ts'
import type {AudioFrame, CapturedAudio} from '../../machine/audio-attachment.ts'

const request: ToolDefinition = immutable({name: 'open_model_session',
  description: 'Open one bounded Gemini Live context. Admitted text starts a turn; blocking function calls yield to the caller and exact admitted results continue that turn. Speech is retained as PCM with its provider transcript, never played automatically. No microphone, reconnect or replay is opened. Close joins the SDK worker.',
  input: {type: 'object', properties: {instructions: {type: 'string'}, tools: {type: 'array', maxItems: 16, items: {type: 'object'}},
    max_output_tokens: {type: 'integer', minimum: 1, maximum: 2048}, voice: {type: 'string', enum: ['Aoede', 'Kore', 'Puck', 'Charon', 'Fenrir']}},
    required: ['instructions', 'tools', 'max_output_tokens', 'voice'], additionalProperties: false}})
type Prepared = Readonly<{instructions: string; tools: readonly ToolDefinition[]; max_output_tokens: number; voice: string}>

export class GeminiLiveResource extends ModelSessionResource {
  static readonly endpoint = 'https://generativelanguage.googleapis.com'
  readonly definition: ToolDefinition
  readonly #connection: GeminiConnectionFactory
  readonly #content: ComponentContent
  constructor(descriptor: ModelSessionDescriptor, connection: string | GeminiConnectionFactory, clock: Clock, content: ComponentContent, access: ModelAccess,
    endpoint = GeminiLiveResource.endpoint) {
    super(descriptor, access, clock)
    if (!['turn', 'session'].includes(descriptor.session.metering) || descriptor.output_audio?.sample_rate !== 24000
      || descriptor.output_audio.max_samples > 1048576) throw new Error('Gemini requires the retained speech and turn metering profile')
    this.#connection = typeof connection === 'string' ? sdkConnection(connection, descriptor.id, endpoint, descriptor.session.continuation !== undefined) : connection; this.#content = content
    if (descriptor.session.continuation && !content.retain) throw new Error('Long sessions require incremental linking through the existing Content owner')
    this.definition = descriptor.input_audio ? {...request, description: 'Open one bounded Gemini Live context. Each explicitly admitted audio turn captures at most five seconds from an invocation-owned attachment; manual activity boundaries dispatch inference. Speech and input packets are retained, with optional scoped playback. Blocking functions yield to ordinary Control calls. No VAD, reconnect or replay.'} : request
    if (descriptor.input_audio?.delivery === 'stream') this.definition = {...request,
      description: 'Open one bounded Gemini Live context. An explicit audio command admits Usage before streaming up to five seconds from its invocation-owned attachment. Output plays incrementally through a bounded queue while original input and speech are retained. SDK submission is not network delivery; interrupted input may already have incurred a charge. Blocking functions use ordinary Control calls. No automatic VAD, reconnect or replay.'}
    if (descriptor.session.trigger === 'voice_activity') this.definition = {...request,
      description: 'Open one bounded Gemini Live context. A listen command admits one continuous audio use before its first input; provider VAD detects turns and interruptions. Original media, transcripts, tool proposals and usage observations are retained. Only ordinary caller Tools execute functions. Close stops this use and joins the SDK. Missing usage coverage remains unknown. No reconnect, context replay or automatic undo of Tool effects.'}
    if (descriptor.session.continuation) this.definition = {...request,
      description: 'Open one audio conversation of at most 30 minutes. An admitted listen command owns input, provider VAD and ordinary caller tools. Planned GoAway may continue from a current provider checkpoint after reauthorization, at most four times; audio during the transition is retained but not submitted. Input coverage at a checkpoint is unconfirmed. No replay of audio or tool effects and no recovery after unexpected loss. Original accounting and conservative budget provisions remain distinct.'}
  }
  prepare(input: ModelSessionInput, settings: Readonly<Record<string, Json>>): Json {
    validateValue(settings, this.descriptor.settings)
    const prepared = immutable({...input, ...settings})
    this.#read(prepared)
    return prepared
  }
  #read(value: unknown): Prepared {
    validateInput(this.definition, value)
    const prepared = value as Prepared
    if (prepared.instructions.length > 16384 || Buffer.byteLength(encode(prepared)) > 32768
      || new Set(prepared.tools.map(tool => tool.name)).size !== prepared.tools.length) throw new Error('Gemini preparation exceeds its allowance or repeats a function name')
    for (const tool of prepared.tools) {
      if (!/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(tool.name) || typeof tool.description !== 'string'
        || tool.input && tool.input.type !== 'object') throw new Error('Gemini functions require distinct names and object argument schemas')
    }
    return prepared
  }
  async open(args: unknown, signal: AbortSignal, context?: Readonly<{callId: string}>): Promise<ModelSession> {
    signal.throwIfAborted()
    const prepared = this.#read(args)
    const config: LiveConnectConfig = {responseModalities: ['AUDIO' as Modality], systemInstruction: prepared.instructions,
      maxOutputTokens: prepared.max_output_tokens, outputAudioTranscription: {},
      ...(this.descriptor.input_audio ? {inputAudioTranscription: {}} : {}),
      realtimeInputConfig: this.descriptor.session.trigger === 'voice_activity'
        ? {automaticActivityDetection: {disabled: false, prefixPaddingMs: 300, silenceDurationMs: 700},
          activityHandling: 'START_OF_ACTIVITY_INTERRUPTS' as ActivityHandling}
        : {automaticActivityDetection: {disabled: true}},
      speechConfig: {voiceConfig: {prebuiltVoiceConfig: {voiceName: prepared.voice}}},
      ...(this.descriptor.session.continuation ? {sessionResumption: {},
        contextWindowCompression: {triggerTokens: '65536', slidingWindow: {targetTokens: '32768'}}} : {}),
      tools: prepared.tools.length ? [{functionDeclarations: prepared.tools.map(tool => ({name: tool.name, description: tool.description,
        behavior: 'BLOCKING' as Behavior, parametersJsonSchema: tool.input ? schemaDocument(tool.input) : {type: 'object', properties: {}, additionalProperties: false}}))}] : []}
    const use = new GeminiUse(this.#connection, prepared, config, this.descriptor, this.#content, this.clock, signal, context)
    try {await use.open(); return use}
    catch (error) {await use.close(); throw error}
  }
}

// The opened use owns one worker and provider context. Content retains bytes;
// Control owns tool execution; Usage owns admission and the single turn receipt.
class GeminiUse implements ModelSession {
  readonly #connection: GeminiConnection
  readonly #prepared: Prepared
  readonly #config: LiveConnectConfig
  readonly #descriptor: ModelSessionDescriptor
  readonly #content: ComponentContent
  readonly #clock: Clock
  readonly #signal: AbortSignal
  readonly #ready = Promise.withResolvers<void>()
  readonly #closed = Promise.withResolvers<void>()
  readonly #useClosed = Promise.withResolvers<void>()
  readonly #abort: () => void
  #setup: Json = null
  #setupGeneration = -1
  #tail: Promise<void> = Promise.resolve()
  #pending: ReturnType<typeof Promise.withResolvers<ToolResult>> | undefined
  #tools: GenerationResult['calls'] = []
  #seenTools = new Set<string>()
  #events: Json[] = []
  #pcm: Buffer[] = []
  #samples = 0
  #transcript = ''
  #usage: UsageMetadata[] = []
  #turn = 0
  #batches = 0
  #totalEvents = 0
  #totalBytes = 0
  #failure: Error | undefined
  #closing: Promise<Json> | undefined
  #activeTurn = false
  #providerEnded: string | undefined
  #opened = false
  #exited = false
  #input: Json[] = []
  #delivery: Int16Array | undefined
  #stream: ModelSessionAudio | undefined
  #inputTask: Promise<void> | undefined
  readonly #mediaStop = new AbortController()
  readonly #submitted = new Map<number, {audio: boolean; receipt: ReturnType<typeof Promise.withResolvers<void>>}>()
  #submissionPeak = 0
  #submission = 0
  #inputComplete = false
  #inputObservation: Json = null
  #framesSubmitted = 0
  #live: {exchange: ModelSessionExchange; stop: AbortController; done: ReturnType<typeof Promise.withResolvers<string>>; interrupted: boolean} | undefined
  readonly #cancelledTools = new Set<string>()
  #inputSegments: Json[] = []
  #inputRetention: Promise<void> = Promise.resolve()
  #inputPending = 0
  #inputPendingPeak = 0
  #inputRetentionMs = 0
  #checkpoint: {handle?: string; submitted: number} | undefined
  #continuing = false
  #continuations = 0
  #omittedFrames = 0
  #goAway: AbortController | undefined
  #resumeTask: Promise<void> | undefined
  #resumed: ReturnType<typeof Promise.withResolvers<void>> | undefined

  constructor(connection: GeminiConnectionFactory, prepared: Prepared, config: LiveConnectConfig, descriptor: ModelSessionDescriptor,
    content: ComponentContent, clock: Clock, signal: AbortSignal, context?: Readonly<{callId: string}>) {
    this.#prepared = prepared; this.#config = config; this.#descriptor = descriptor
    this.#content = content; this.#clock = clock; this.#signal = signal
    this.#abort = () => this.#fail('Gemini session cancelled; unfinished inference and charge remain uncertain')
    void this.#ready.promise.catch(() => {})
    this.#connection = connection(prepared, config, {message: message => {
      // Input submission cannot wait behind Content retention or playback.
      if (message.kind === 'submitted') {
        const submitted = this.#submitted.get(message.id)
        if (submitted) {
          if (submitted.audio) this.#framesSubmitted++
          this.#submitted.delete(message.id); submitted.receipt.resolve()
        }
        return
      }
      this.#tail = this.#tail.then(async () => {
        if (this.#failure || this.#closing) {
          if (message.kind === 'event' || message.kind === 'retired') {
            await this.#event(message.value, true, message.generation)
            this.#connection.send({kind: 'ack', id: message.id})
          }
          return
        }
        if (message.kind === 'ready') {
          this.#opened = true
          if (message.generation) this.#resumed?.resolve()
          else this.#ready.resolve()
        }
        else if (message.kind === 'event' || message.kind === 'retired') {
          const generation = message.generation ?? 0
          // An event may already be queued in IPC when replacement is admitted.
          // Fence it here as well as in the worker; late proposals are evidence,
          // never fresh tool authority for the replacement connection.
          await this.#event(message.value, message.kind === 'retired' || generation < this.#continuations, generation)
          this.#connection.send({kind: 'ack', id: message.id})
        } else if (message.kind === 'ended') {
          this.#providerEnded = message.reason; this.#goAway?.abort()
          this.#mediaStop.abort(new Error('Original Cloud session allowance ended'))
          for (const item of this.#submitted.values()) item.receipt.reject(new Error('Original Cloud session allowance ended before submission acknowledgment'))
          this.#live?.done.resolve('cloud-' + message.reason)
        } else if (message.kind === 'failure') this.#fail(String(message.reason))
      }).catch(() => this.#fail('Gemini event or retention violated the admitted profile; no automatic replay'))
    }, drain: () => this.#tail, failed: () => this.#fail('Gemini transport failed; unfinished inference and charge remain uncertain'), closed: () => {
      this.#exited = true
      if (!this.#closing && !this.#providerEnded) this.#fail('Gemini connection ended; no automatic replay')
      this.#closed.resolve()
      // A normal Cloud terminal stops the provider while the existing media
      // lease may still drain. Its command Port must remain usable for End.
      if (!this.#providerEnded || this.#closing || this.#failure) this.#useClosed.resolve()
    }}, signal, context)
    signal.addEventListener('abort', this.#abort, {once: true})
    if (signal.aborted) this.#abort()
  }
  get ready(): Json {return {model: this.#descriptor.id, setup: this.#setup, requested: JSON.parse(JSON.stringify(this.#config)),
    ...(this.#connection.observation ? {connection: this.#connection.observation} : {}),
    output: 'retained-pcm-and-provider-transcript', metering: this.#descriptor.session.metering, configuration_echo: false,
    ...(this.#descriptor.input_audio?.delivery === 'stream' ? {audio_delivery: 'stream'} : {})}}
  get closed(): Promise<void> {return this.#useClosed.promise}
  async open(): Promise<void> {await this.#bounded(this.#ready.promise, 15000)}
  takeAudio(): Int16Array | undefined {const audio = this.#delivery; this.#delivery = undefined; return audio}
  async respond(command: ModelSessionCommand, signal: AbortSignal, audio?: CapturedAudio, stream?: ModelSessionAudio): Promise<ToolResult> {
    if (this.#descriptor.session.trigger === 'voice_activity') throw new Error('This connection requires its admitted continuous listen use')
    if (stream && (this.#descriptor.input_audio?.delivery !== 'stream' || audio)) throw new Error('Streaming audio profile mismatch')
    if ('audio' in command && !stream) {
      if (!this.#descriptor.input_audio || !audio || audio.frames.length > 500) throw new Error('Gemini audio requires an admitted bounded attachment')
      this.#input = audio.frames.map(retainFrame)
      if (!audio.complete || audio.frames.some(frame => frame.format.sampleRate !== 48000 || frame.format.channels !== 1 || frame.samples.length !== 480)
        || audio.frames.length * 480 !== command.audio.milliseconds * 48)
        throw new Error('Gemini audio capture is incomplete or incompatible; no input was dispatched')
    }
    signal.throwIfAborted()
    if (this.#failure) throw this.#failure
    if (!this.#opened || this.#closing || this.#pending) throw new Error('Gemini session is not ready for an admitted response')
    if (!('results' in command) ? this.#activeTurn || this.#tools.length > 0
      : !this.#activeTurn || !this.#tools.length || command.results.length !== this.#tools.length
        || new Set(command.results.map(result => result.id)).size !== this.#tools.length
        || command.results.some(result => !this.#tools.some(tool => tool.id === result.id)))
      throw new Error('Gemini continuation must satisfy the exact pending function calls')
    this.#pending = Promise.withResolvers<ToolResult>()
    const promise = this.#pending.promise
    if (!('results' in command)) {
      this.#activeTurn = true; this.#turn++; this.#usage = []
      this.#inputObservation = null
      this.#stream = stream
      if (stream) void stream.failed.then(() => {
        // Consume already delivered semantic events first. If the provider's
        // completion was observed, preserve its receipt despite failed playout.
        this.#tail = this.#tail.then(() => {
          if (this.#stream === stream && this.#activeTurn) this.#fail('Audio delivery failed during inference; unfinished charge remains uncertain')
        })
      })
      if ('input' in command) this.#connection.send({kind: 'content', value: {turns: [{role: 'user', parts: [{text: command.input}]}], turnComplete: true}})
      else if (stream) {
        const media = stream
        this.#inputTask = this.#sendAudio(media).catch(() => this.#fail('Audio input ended before a complete activity; dispatched input and charge remain uncertain'))
      }
      else this.#connection.send({kind: 'audio', frames: this.#input.map(frame => (frame as {data: string}).data)})
    } else {
      this.#connection.send({kind: 'tools', value: {functionResponses: command.results.map(result => ({id: result.id,
        name: this.#tools.find(tool => tool.id === result.id)!.name, response: {result: result.output}}))}})
      this.#tools = []
    }
    const abort = () => this.#fail('Gemini response cancelled; charge remains uncertain')
    signal.addEventListener('abort', abort, {once: true})
    try {return await this.#bounded(promise, 45000)}
    finally {signal.removeEventListener('abort', abort)}
  }
  async listen(signal: AbortSignal, audio: ModelSessionAudio, exchange: ModelSessionExchange): Promise<ToolResult> {
    if (this.#descriptor.session.trigger !== 'voice_activity' || this.#live || this.#closing || this.#failure)
      throw new Error('Continuous Gemini use is unavailable or already opened')
    signal.throwIfAborted()
    const live = {exchange, stop: new AbortController(), done: Promise.withResolvers<string>(), interrupted: false}
    const finishStop = new AbortController()
    let callerClosed = false
    this.#live = live; this.#stream = audio
    void live.done.promise.catch(() => {})
    const aborted = () => this.#fail('Continuous Gemini use cancelled; unreported input and inference charges remain uncertain')
    signal.addEventListener('abort', aborted, {once: true})
    this.#inputTask = this.#captureLive(audio, AbortSignal.any([live.stop.signal, this.#mediaStop.signal])).then(captured => {
      if (!captured.complete && !live.stop.signal.aborted && !this.#failure && !this.#providerEnded) this.#fail(`Continuous input ended (${captured.reason}); no input is replayed`)
      else live.done.resolve('input-allowance-ended')
    }).catch(() => {if (!this.#providerEnded) this.#fail('Continuous input submission failed; no input is replayed')})
    const commands = (async () => {
      while (!live.stop.signal.aborted) {
        const command = await exchange.receive(live.stop.signal)
        if (command.type === 'close') {callerClosed = true; finishStop.abort(new Error('Audio ended by caller')); live.done.resolve('closed-by-caller'); return}
        if (this.#providerEnded) throw new Error('The original provider use has ended')
        if (command.type !== 'respond' || !('results' in command)) throw new Error('An active listen use accepts exact function results or close')
        const results = command.results, ids = new Set(results.map(result => result.id))
        if (ids.size !== results.length || results.some(result => !this.#tools.some(tool => tool.id === result.id) && !this.#cancelledTools.has(result.id))
          || this.#tools.some(tool => !ids.has(tool.id))) throw new Error('Live function results do not match the exact pending or provider-cancelled calls')
        const accepted = results.filter(result => !this.#cancelledTools.has(result.id))
        if (accepted.length) this.#connection.send({kind: 'tools', value: {functionResponses: accepted.map(result => ({id: result.id,
          name: this.#tools.find(tool => tool.id === result.id)!.name, response: {result: result.output}}))}})
        this.#tools = []
        await exchange.emit({type: 'tool_results', accepted: accepted.map(result => result.id),
          cancelled: results.filter(result => this.#cancelledTools.has(result.id)).map(result => result.id)})
      }
    })().catch(() => {if (!live.stop.signal.aborted) this.#fail('Live function command failed; unfinished effects remain uncertain')})
    void audio.failed.then(() => {
      this.#tail = this.#tail.then(() => {if (!this.#closing && !live.stop.signal.aborted) this.#fail('Continuous playback failed; no output is replayed')})
    })
    try {
      let reason = await live.done.promise
      const drain = audio.finish && !this.#activeTurn && ['cloud-credits', 'cloud-response-limit', 'cloud-duration'].includes(reason)
      if (!drain) live.stop.abort()
      await this.#inputTask
      if (this.#failure) throw this.#failure
      if (this.#framesSubmitted && !this.#failure && !this.#providerEnded) await this.#submit({audioStreamEnd: true})
      let media: Json
      if (drain && !callerClosed) {
        // The provider and its financial observation finish independently of
        // local playback. No new provider command or input is admitted here.
        void this.#connection.close().catch(() => this.#fail('Original Cloud termination could not be joined'))
        const deadline = new AbortController(), timerStop = new AbortController()
        const timer = this.#clock.wait(Math.ceil(this.#descriptor.output_audio!.max_buffer_samples! / 24) + 2000, timerStop.signal)
          .then(() => deadline.abort(new Error('Final local audio drain timed out')), () => {})
        try {media = await audio.finish!(AbortSignal.any([signal, live.stop.signal, finishStop.signal, deadline.signal]))}
        catch (error) {if (!callerClosed) throw error; media = await audio.interrupt()}
        finally {timerStop.abort(); await timer}
      } else media = await audio.interrupt()
      if (callerClosed) reason = 'closed-by-caller'
      live.stop.abort()
      const observation = await this.close()
      if (this.#failure) throw this.#failure
      return {isError: false, content: {status: 'closed', reason, turns: this.#turn, usage: null,
        usage_status: 'response-observations-retained-unreported-continuous-input-unknown', media, observation}}
    } finally {
      live.stop.abort(); signal.removeEventListener('abort', aborted)
      await this.#inputTask; await commands
    }
  }
  async #captureLive(audio: ModelSessionAudio, signal: AbortSignal): Promise<CapturedAudio> {
    this.#framesSubmitted = 0
    const continuing = this.#descriptor.session.continuation !== undefined
    let observed = 0, lastSequence = -1
    const captured = await audio.capture(async frame => {
      const original = retainFrame(frame)
      this.#input.push(continuing ? {...original as object, submission: this.#continuing ? 'omitted-during-continuation' : 'requested'} as Json : original)
      observed++; lastSequence = frame.sequence
      if (this.#continuing) this.#omittedFrames++
      else {
        await this.#submit({audio: {data: (original as {data: string}).data, mimeType: 'audio/pcm;rate=48000'}})
      }
      this.#inputObservation = {complete: false, reason: 'input-in-progress', frames_submitted: this.#framesSubmitted,
        ...(continuing ? {frames_omitted: this.#omittedFrames, provider_consumption: 'unconfirmed'} : {})}
      if (continuing && this.#input.length >= inputRetention.frames) this.#retainInput()
    }, signal, !continuing)
    if (!this.#failure && !this.#providerEnded) await this.#drainSubmissions()
    this.#input.push(...(continuing ? captured.frames.filter(frame => frame.sequence !== lastSequence) : captured.frames.slice(observed)).map(retainFrame))
    this.#inputObservation = {complete: captured.complete, reason: captured.reason, frames_submitted: this.#framesSubmitted,
      ...(continuing ? {frames_omitted: this.#omittedFrames, provider_consumption: 'unconfirmed'} : {})}
    return captured
  }
  #retainInput(): void {
    // The native receive queue must not wait for a storage acknowledgment.
    // A short storage stall can use bounded memory without stalling media IO.
    if (this.#inputPending >= inputRetention.segments) {
      this.#fail('Audio retention backlog exceeded eight input segments; original partial input is retained')
      throw this.#failure
    }
    const input = this.#input; this.#input = []
    this.#inputPending++
    this.#inputPendingPeak = Math.max(this.#inputPendingPeak, this.#inputPending)
    const started = this.#clock.now()
    const prior = this.#inputRetention
    this.#inputRetention = (async () => {
      const memory = new Memory(), root = memory.put(encode(input))
      try {await this.#bounded(prior.catch(() => {}).then(() => this.#content.admit(exportBundle(memory, root))), inputRetention.milliseconds)}
      catch (error) {
        this.#input.push(...input)
        this.#input.sort((a, b) => (a as {sequence: number}).sequence - (b as {sequence: number}).sequence)
        throw error
      }
      finally {this.#inputPending--; this.#inputRetentionMs = Math.max(this.#inputRetentionMs, this.#clock.now() - started)}
      this.#inputSegments.push(reference(root))
    })()
    void this.#inputRetention.catch(() => this.#fail('Original audio could not be retained within its bounded storage allowance'))
  }
  async #drainSubmissions(): Promise<void> {
    await this.#bounded(Promise.all([...this.#submitted.values()].map(item => item.receipt.promise)), 2000)
  }
  async #submit(value: Json): Promise<void> {
    if (this.#failure) throw this.#failure
    const audio = value !== null && typeof value === 'object' && 'audio' in value
    // Cloud needs a finite window to absorb network RTT. Every receipt still
    // comes from the upstream SDK; accepting a local write is never substituted.
    if (!audio) await this.#drainSubmissions()
    while (this.#submitted.size >= this.#connection.inputWindow) {
      await this.#bounded(this.#submitted.values().next().value!.receipt.promise, 2000)
    }
    const id = ++this.#submission, pending = {audio, receipt: Promise.withResolvers<void>()}
    void pending.receipt.promise.catch(() => {})
    this.#submitted.set(id, pending)
    this.#submissionPeak = Math.max(this.#submissionPeak, this.#submitted.size)
    this.#connection.send({kind: 'realtimeInput', id, value})
    if (!audio || this.#connection.inputWindow === 1) await this.#bounded(pending.receipt.promise, 2000)
  }
  async #sendAudio(stream: ModelSessionAudio): Promise<void> {
    this.#input = []; this.#inputComplete = false; this.#framesSubmitted = 0
    this.#inputObservation = {complete: false, reason: 'input-in-progress', frames_submitted: 0}
    await this.#submit({activityStart: {}})
    const captured = await stream.capture(async frame => {
      const original = retainFrame(frame)
      this.#input.push(original)
      await this.#submit({audio: {data: (original as {data: string}).data, mimeType: 'audio/pcm;rate=48000'}})
      this.#inputObservation = {complete: false, reason: 'input-in-progress', frames_submitted: this.#framesSubmitted}
    }, this.#mediaStop.signal)
    // Includes the original offending packet when continuity/format validation
    // stopped the source before it could be sent to the provider.
    this.#input = captured.frames.map(retainFrame)
    this.#inputObservation = {complete: captured.complete, reason: captured.reason, frames_submitted: this.#framesSubmitted}
    if (!captured.complete) throw new Error(captured.reason ?? 'Incomplete audio input')
    this.#inputComplete = true
    await this.#submit({activityEnd: {}})
  }
  async #event(value: Json, retired = false, generation = 0): Promise<void> {
    const size = Buffer.byteLength(encode(value))
    this.#totalBytes += size
    const continuing = this.#descriptor.session.continuation !== undefined
    if (++this.#totalEvents > (continuing ? 65536 : 4096) || size > 262144 || this.#totalBytes > (continuing ? 268435456 : 8388608))
      throw new Error('Gemini event allowance exhausted')
    const event = value as unknown as LiveServerMessage
    // A resumable handle is ephemeral access material, not retained content.
    // Receiving an unsolicited checkpoint never authorizes reconnection.
    if (event.sessionResumptionUpdate) {
      const {sessionResumptionUpdate: original, ...observed} = event
      const checkpoint = original as typeof original & {handleAvailable?: boolean}
      if (continuing && !retired) {
        if (checkpoint.newHandle && (typeof checkpoint.newHandle !== 'string' || checkpoint.newHandle.length > 4096)) throw new Error('Invalid provider checkpoint')
        this.#checkpoint = checkpoint.resumable && (checkpoint.newHandle || checkpoint.handleAvailable === true)
          ? {...(checkpoint.newHandle ? {handle: checkpoint.newHandle} : {}), submitted: this.#framesSubmitted} : undefined
      }
      this.#events.push(JSON.parse(JSON.stringify({...observed, sessionResumptionUpdate: {
        resumable: checkpoint.resumable === true, handle_received: Boolean(checkpoint.newHandle), checkpoint_available: Boolean(checkpoint.newHandle || checkpoint.handleAvailable), handle_retained: false}, ...(retired ? {retired_connection: true} : {})})))
    } else this.#events.push(retired ? {retired_connection: true, event: value} : value)
    if (retired) return
    if (event.setupComplete) {
      if (generation !== this.#continuations || generation <= this.#setupGeneration
        || this.#setup !== null && !this.#continuing || this.#activeTurn) throw new Error('Unexpected setup acknowledgment')
      this.#setupGeneration = generation
      this.#setup = immutable(event.setupComplete) as unknown as Json
    }
    if (this.#live) {await this.#liveEvent(event); this.#continue(); return}
    if (event.goAway || event.toolCallCancellation || event.serverContent?.interrupted)
      throw new Error('Provider interruption or resumption is outside this explicit bounded profile')
    if (!event.serverContent && !event.toolCall && !event.usageMetadata) return
    if (!this.#activeTurn || !this.#pending && (event.serverContent || event.toolCall)) throw new Error('Provider generated outside an admitted response')
    if (event.usageMetadata) this.#usage.push(event.usageMetadata)
    const content = event.serverContent
    this.#appendContent(content)
    const functions = event.toolCall?.functionCalls
    if (this.#stream && !this.#inputComplete && (functions?.length || content?.turnComplete))
      throw new Error('Provider completed before the explicitly admitted audio activity ended')
    if (functions?.length) {
      if (content?.turnComplete) throw new Error('Invalid Gemini function boundary')
      this.#tools = this.#functions(functions)
      await this.#settle(this.#tools, false)
    } else if (content?.turnComplete) {
      if (content.interactionStatus && content.interactionStatus !== 'IDLE'
        && content.interactionStatus !== 'INTERACTION_STATUS_UNSPECIFIED') throw new Error('Provider background inference is outside this bounded profile')
      this.#activeTurn = false
      await this.#settle([], true, content.turnCompleteReason)
    }
  }
  #appendContent(content: LiveServerMessage['serverContent']): void {
    if (content?.inputTranscription && !this.#descriptor.input_audio) throw new Error('Audio input was not admitted')
    if (content?.outputTranscription?.text) this.#transcript += content.outputTranscription.text
    if (this.#transcript.length > 32768) throw new Error('Gemini transcript allowance exhausted')
    for (const part of content?.modelTurn?.parts ?? []) {
      if (!part.inlineData) continue
      const data = part.inlineData
      if (data.mimeType !== 'audio/pcm;rate=24000' || !data.data) throw new Error('Unsupported Gemini audio format')
      validateBase64(data.data, 'gemini.audio')
      const pcm = Buffer.from(data.data, 'base64')
      if (!pcm.length || pcm.length % 2) throw new Error('Invalid Gemini PCM bytes')
      this.#samples += pcm.length / 2
      if (this.#samples > this.#descriptor.output_audio!.max_samples) throw new Error('Gemini retained speech allowance exhausted')
      this.#pcm.push(pcm)
      if (!this.#live?.interrupted) this.#stream?.write(Int16Array.from({length: pcm.length / 2}, (_, i) => pcm.readInt16LE(i * 2)))
    }
  }
  #functions(functions: NonNullable<LiveServerMessage['toolCall']>['functionCalls']): GenerationResult['calls'] {
      if (!functions?.length || functions.length > 16 || this.#tools.length) throw new Error('Invalid Gemini function boundary')
      const calls = functions.map(fn => {
        if (!fn.id || fn.id.length > 256 || !fn.name || !this.#prepared.tools.some(tool => tool.name === fn.name)
          || this.#seenTools.has(fn.id)) throw new Error('Unexpected or repeated Gemini function call')
        this.#seenTools.add(fn.id)
        return {id: fn.id, name: fn.name, args: (fn.args ?? {}) as Json}
      })
      if (this.#seenTools.size > 256) throw new Error('Gemini function allowance exhausted')
      return calls
  }
  async #liveEvent(event: LiveServerMessage): Promise<void> {
    const live = this.#live!, content = event.serverContent
    if (event.goAway) {
      if (!this.#descriptor.session.continuation || this.#continuations >= 4) throw new Error('Provider requested replacement outside the admitted continuation allowance')
      if (!this.#goAway) {
        const duration = /^(\d+(?:\.\d+)?)s$/.exec(event.goAway.timeLeft ?? '')
        if (!duration || Number(duration[1]) <= 0) throw new Error('Provider replacement deadline is unavailable')
        const deadline = this.#goAway = new AbortController()
        void this.#clock.wait(Math.min(30000, Number(duration[1]) * 1000), deadline.signal)
          .then(() => this.#fail('No safe provider checkpoint continuation completed before its deadline'), () => {})
      }
    }
    if (content?.modelTurn || event.toolCall) this.#checkpoint = undefined
    if (event.toolCallCancellation) {
      const ids = event.toolCallCancellation.ids ?? []
      if (!ids.length || ids.length > 16 || new Set(ids).size !== ids.length || ids.some(id => !this.#seenTools.has(id)))
        throw new Error('Unknown Gemini function cancellation')
      for (const id of ids) this.#cancelledTools.add(id)
      this.#tools = this.#tools.filter(tool => !this.#cancelledTools.has(tool.id))
      await live.exchange.emit({type: 'tool_call_cancelled', ids, observation: {local_effects: 'not-undone', provider: 'cancelled'}})
    }
    if (!content && !event.toolCall && !event.usageMetadata) return
    if (!this.#activeTurn && (content?.modelTurn || content?.turnComplete || content?.interrupted || content?.outputTranscription || event.toolCall || event.usageMetadata)) {
      if (this.#turn >= this.#descriptor.session.max_responses) throw new Error('Live response allowance exhausted')
      this.#activeTurn = true; this.#turn++; this.#usage = []; live.interrupted = false
    }
    if (event.usageMetadata) this.#usage.push(event.usageMetadata)
    if (content?.interrupted) {
      live.interrupted = true
      const observation = await this.#stream!.interrupt()
      await live.exchange.emit({type: 'interrupted', turn: this.#turn, observation})
    }
    this.#appendContent(content)
    const functions = event.toolCall?.functionCalls
    if (functions?.length) {
      if (content?.turnComplete) throw new Error('Invalid live function boundary')
      this.#tools = this.#functions(functions)
      await this.#publishLive(this.#tools, false)
    } else if (content?.turnComplete) {
      this.#stream!.flush()
      await this.#publishLive([], true, content.turnCompleteReason)
      this.#activeTurn = false
      // Cloud owns its durable allowance and sends the original terminal after
      // the final report. Its next unexpected response still fails above.
      if (this.#connection.kind !== 'cloud' && this.#turn >= this.#descriptor.session.max_responses) live.done.resolve('response-allowance-ended')
    }
  }
  async #publishLive(calls: GenerationResult['calls'], complete: boolean, reason?: string): Promise<void> {
    if (++this.#batches > (this.#descriptor.session.continuation ? 1024 : 64)) throw new Error('Live semantic response allowance exhausted')
    const retained = await this.#retain()
    const refused = reason !== undefined && reason !== 'TURN_COMPLETE_REASON_UNSPECIFIED'
    const result: ToolResult = {isError: false, content: readGeneration({status: calls.length ? 'tool_calls' : refused ? 'refused' : this.#live!.interrupted ? 'incomplete' : 'completed',
      text: this.#transcript, calls, continuation: null, usage: complete ? turnUsage(this.#usage, this.#descriptor.session.budget === 'conservative', this.#descriptor.funding === 'account-quota') : null,
      metadata: {turn: this.#turn, batch: this.#batches, turn_complete: complete, interrupted: this.#live!.interrupted,
        retained, usage_observations: JSON.parse(JSON.stringify(this.#usage)), text_source: 'output_transcription', remote_playback: 'unobserved'}})}
    this.#transcript = ''
    if (!await this.#live!.exchange.emit({type: 'response', turn: this.#turn, complete, result})) this.#live!.done.resolve('spending-threshold')
  }
  #continue(): void {
    const live = this.#live, checkpoint = this.#checkpoint
    if (!live || !this.#goAway || this.#continuing || !checkpoint || this.#activeTurn || this.#tools.length
      || this.#closing || live.stop.signal.aborted) return
    this.#continuing = true; this.#checkpoint = undefined
    const continuation = ++this.#continuations, before = this.#omittedFrames
    this.#resumeTask = (async () => {
      // Stop new submissions before awaiting authorization or provider setup.
      // Capture stays open, retaining the explicitly omitted transition range.
      await this.#drainSubmissions()
      const allowed = await live.exchange.emit({type: 'connection', phase: 'continuing', continuation,
        observation: {submitted_at_checkpoint_observation: checkpoint.submitted, submitted_before_transition: this.#framesSubmitted,
          checkpoint_input_coverage: 'unconfirmed', replay: false}})
      if (!allowed) {live.done.resolve('spending-threshold'); return}
      await live.exchange.authorize()
      live.stop.signal.throwIfAborted(); this.#signal.throwIfAborted()
      const cut = await this.#stream!.interrupt()
      this.#resumed = Promise.withResolvers<void>()
      void this.#resumed.promise.catch(() => {})
      this.#connection.send({kind: 'resume', ...(checkpoint.handle ? {handle: checkpoint.handle} : {})})
      await this.#bounded(this.#resumed.promise, 15000)
      this.#goAway?.abort(); this.#goAway = undefined
      await live.exchange.emit({type: 'connection', phase: 'continued', continuation,
        observation: {frames_omitted: this.#omittedFrames - before, checkpoint_input_coverage: 'unconfirmed', replay: false, cut}})
      this.#continuing = false
    })().catch(() => {
      if (!this.#closing && !live.stop.signal.aborted) this.#fail('Provider checkpoint continuation failed; original input and tool effects were not replayed')
    })
  }
  async #retain(): Promise<Json> {
    await this.#inputRetention.catch(() => {})
    const memory = new Memory()
    const observed = this.#events, pcm = this.#pcm, samples = this.#samples, input = this.#input, segments = this.#inputSegments
    this.#events = []; this.#pcm = []; this.#samples = 0; this.#input = []; this.#inputSegments = []
    // Encode opaque provider JSON as bytes: a provider's {"$ref":...} argument
    // must never become an unsolicited edge into the machine's Content graph.
    const events = reference(memory.put(encode(observed)))
    const audio = samples ? {format: {encoding: 'pcm_s16le', sample_rate: 24000, channels: 1}, samples,
      data: reference(memory.put(Buffer.concat(pcm).toString('base64')))} : null
    const value = {events, audio, ...(input.length ? {input: reference(memory.put(encode(input)))} : {}),
      ...(this.#inputObservation ? {input_observation: this.#inputObservation} : {})}
    let root = memory.put(value)
    try {
      await this.#bounded(this.#content.admit(exportBundle(memory, root)), 2000)
      if (segments.length) root = await this.#bounded(this.#content.retain!({...value, input_segments: segments}), 2000)
    }
    catch (error) {
      this.#events.unshift(...observed); this.#pcm.unshift(...pcm); this.#samples += samples; this.#input.unshift(...input)
      this.#inputSegments.unshift(...segments)
      throw error
    }
    return reference(root)
  }
  async #settle(calls: GenerationResult['calls'], complete: boolean, reason?: string): Promise<void> {
    const pending = this.#pending!
    await this.#inputTask
    if (this.#failure) throw this.#failure
    // Delivery consumes a copy after accounting settles. The original provider
    // bytes remain in Content even when the downstream transport refuses them.
    if (this.#descriptor.input_audio && !this.#stream && this.#samples) {
      const bytes = Buffer.concat(this.#pcm)
      this.#delivery = Int16Array.from({length: this.#samples}, (_, i) => bytes.readInt16LE(i * 2))
    }
    const retained = await this.#retain()
    const usage = complete ? turnUsage(this.#usage) : null
    const refused = reason !== undefined && reason !== 'TURN_COMPLETE_REASON_UNSPECIFIED'
    const result = readGeneration({status: calls.length ? 'tool_calls' : refused ? 'refused' : 'completed', text: this.#transcript, calls,
      continuation: null, usage,
      metadata: {turn: this.#turn, batch: ++this.#batches, turn_complete: complete, retained,
        usage_observations: JSON.parse(JSON.stringify(this.#usage)),
        usage_status: !complete ? 'pending-provider-turn' : usage === null ? 'unknown-incomplete-or-ambiguous-counters' : 'complete-modality-counters',
        text_source: 'output_transcription',
        ...(this.#stream ? {audio_delivery: 'stream', remote_playback: 'unobserved'} : {audio_played: false})}})
    this.#transcript = ''; this.#pending = undefined
    pending.resolve({isError: false, content: result})
  }
  #fail(message: string): void {
    if (this.#failure) return
    this.#failure = new Error(message)
    this.#goAway?.abort(); this.#checkpoint = undefined
    this.#resumed?.reject(this.#failure)
    this.#live?.done.reject(this.#failure)
    this.#live?.stop.abort(this.#failure)
    this.#mediaStop.abort(this.#failure)
    for (const item of this.#submitted.values()) item.receipt.reject(this.#failure)
    this.#ready.reject(this.#failure); this.#pending?.reject(this.#failure)
    if (!this.#exited) void this.#connection.close()
  }
  async #bounded<T>(operation: Promise<T>, milliseconds: number): Promise<T> {
    const stop = new AbortController()
    const timer = this.#clock.wait(milliseconds, stop.signal).then(() => {
      this.#fail('Gemini observation deadline exceeded; no automatic replay')
      throw this.#failure
    })
    try {return await Promise.race([operation, timer])}
    finally {stop.abort(); await timer.catch(() => {})}
  }
  close(): Promise<Json> {
    return this.#closing ??= Promise.resolve().then(async () => {
      this.#signal.removeEventListener('abort', this.#abort)
      this.#goAway?.abort(); this.#checkpoint = undefined
      this.#resumed?.reject(new Error('Model use closed during checkpoint continuation'))
      this.#mediaStop.abort(new Error('Gemini input closed'))
      for (const item of this.#submitted.values()) item.receipt.reject(new Error('Gemini input closed before SDK submission acknowledgment'))
      this.#pending?.reject(new Error('Gemini session closed before response completion'))
      await this.#connection.close()
      await this.#closed.promise
      await this.#inputTask
      await this.#tail
      await this.#resumeTask
      await this.#inputRetention.catch(() => {})
      this.#delivery = undefined
      const partial = this.#events.length || this.#input.length || this.#inputSegments.length ? await this.#retain() : null
      return {...(this.#connection.kind === 'sdk-worker' ? {worker_joined: true} : {transport_joined: true, connection: this.#connection.observation ?? null}),
        turns: this.#turn, batches: this.#batches, events: this.#totalEvents,
        input_submission_peak: this.#submissionPeak, input_acknowledged: this.#framesSubmitted, input_pending: this.#submitted.size,
        ...(this.#descriptor.session.continuation ? {continuations: Math.max(0, this.#setupGeneration),
          continuation_attempts: this.#continuations, frames_omitted: this.#omittedFrames,
          input_retention_peak_segments: this.#inputPendingPeak, input_retention_max_ms: this.#inputRetentionMs,
          input_retention: inputRetention,
          checkpoint_input_coverage: 'unconfirmed'} : {}),
        bytes: this.#totalBytes, incomplete_turn: this.#activeTurn, failed: this.#failure !== undefined, partial}
    }).finally(() => this.#useClosed.resolve())
  }
}

function retainFrame(frame: AudioFrame): Json {
  return {track: frame.track, sequence: frame.sequence, epoch: frame.epoch, position: frame.position,
    receivedAt: frame.receivedAt, format: frame.format, samples: frame.samples.length, data: pcmBytes(frame.samples).toString('base64')}
}

function pcmBytes(samples: Int16Array): Buffer {
  const bytes = Buffer.alloc(samples.length * 2)
  for (let i = 0; i < samples.length; i++) bytes.writeInt16LE(samples[i]!, i * 2)
  return bytes
}

// No microphone input is admitted, but provider context can contain earlier
// generated audio. Ambiguous/multiple snapshots remain unpriced, with every raw snapshot
// retained. No subtraction of cumulative counts or estimated audio duration.
function turnUsage(observations: readonly UsageMetadata[], conservative = false, accountFunded = false): Json {
  if (observations.length !== 1) return conservative && observations.length > 1 ? {invalid: true} : null
  const usage = observations[0]!
  const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  const input = usage.promptTokenCount, response = usage.responseTokenCount, thoughts = usage.thoughtsTokenCount ?? 0
  if (!count(input) || !count(response) || !count(thoughts)) return conservative ? {invalid: true} : null
  if (accountFunded) {
    // Live's aggregate is prompt + response. Its auxiliary thought/tool counts
    // are retained in the original provider event, never charged a second time.
    const total = usage.totalTokenCount, tools = usage.toolUsePromptTokenCount ?? 0
    if (!count(total) || !count(tools) || !Number.isSafeInteger(input + response) || total !== input + response) return null
    return {prompt_tokens: input, completion_tokens: response}
  }
  if (!conservative && ((usage.cachedContentTokenCount ?? 0) !== 0 || (usage.toolUsePromptTokenCount ?? 0) !== 0)) return null
  const details = (rows: UsageMetadata['responseTokensDetails']) => {
    const found = new Map<string, number>()
    for (const row of rows ?? []) {
      if (!row.modality || !['TEXT', 'AUDIO'].includes(row.modality) || !count(row.tokenCount) || found.has(row.modality)) return undefined
      found.set(row.modality, row.tokenCount)
    }
    return found
  }
  const prompt = details(usage.promptTokensDetails), output = details(usage.responseTokensDetails)
  if (conservative) {
    if (!prompt || !output || !Number.isSafeInteger(response + thoughts)) return {invalid: true}
    const cached = usage.cachedContentTokenCount ?? 0, tools = usage.toolUsePromptTokenCount ?? 0
    if (!count(cached) || cached > input || !count(tools) || !Number.isSafeInteger(input + tools)) return {invalid: true}
    const missingInput = input - (prompt.get('TEXT') ?? 0) - (prompt.get('AUDIO') ?? 0)
    const missingOutput = response - (output.get('TEXT') ?? 0) - (output.get('AUDIO') ?? 0)
    if (missingInput < 0 || missingOutput < 0) return {invalid: true}
    return {prompt_tokens: input + tools, completion_tokens: response + thoughts,
      prompt_tokens_details: {cached_tokens: 0, audio_tokens: cached || tools ? 0 : prompt.get('AUDIO') ?? 0,
        unclassified_tokens: cached || tools ? input + tools : missingInput},
      completion_tokens_details: {audio_tokens: output.get('AUDIO') ?? 0, unclassified_tokens: missingOutput + thoughts}}
  }
  if (!prompt || !output || (prompt.get('TEXT') ?? 0) + (prompt.get('AUDIO') ?? 0) !== input
    || !output.has('AUDIO') || (output.get('TEXT') ?? 0) + output.get('AUDIO')! !== response
    || !Number.isSafeInteger(response + thoughts)) return null
  return {prompt_tokens: input, completion_tokens: response + thoughts, prompt_tokens_details: {cached_tokens: 0, audio_tokens: prompt.get('AUDIO') ?? 0},
    completion_tokens_details: {audio_tokens: output.get('AUDIO')!}}
}
