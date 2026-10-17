import {fork, type ChildProcess} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {ServiceRefusal, ServiceUncertain} from '../../machine/services.ts'
import type {AudioWriteReceipt, RealtimeAudioConnection, RealtimeAudioFrame, PeerConfiguration} from '../../machine/realtime-audio.ts'
import {immutable, type Json} from '../../machine/memory/value.ts'
import {AudioAttachment, type AudioAttachmentScope} from '../../machine/audio-attachment.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {limits, monotonic, type IceServer, type Observation, type WorkerInput, type WorkerOutput} from './protocol.ts'
import {nativeImplementation, verifyWebRTCNative} from './native.ts'
import {modulePreloads} from '../../utils/node-arguments.ts'

type Reply = Extract<WorkerOutput, {op: 'reply'}>
export class WebRTCAudioConnection implements RealtimeAudioConnection {
  readonly #child: ChildProcess
  readonly #ready = Promise.withResolvers<void>()
  readonly #completion = Promise.withResolvers<void>()
  readonly #exit = Promise.withResolvers<void>()
  readonly done = this.#completion.promise
  readonly #queue: RealtimeAudioFrame[] = []
  readonly #pending = new Map<number, {resolve(value: Reply): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout>}>()
  #reader: {resolve(frame: RealtimeAudioFrame | undefined): void; reject(error: unknown): void; cleanup(): void} | undefined
  #observation: Observation | undefined
  #terminal: Extract<WorkerOutput, {op: 'terminal'}> | undefined
  #closing: Promise<void> | undefined
  #cutting: Promise<Readonly<{generation: number}>> | undefined
  #heartbeat: ReturnType<typeof setInterval>
  #pulse = false
  #lastPulse = monotonic()
  #sequence = 0
  #generation = 0
  #writes = 0
  #outputReady = Promise.withResolvers<void>()
  #accepted = 0
  #full = 0
  #delivered = 0
  #discardedOnClose = 0
  #expiredInput = 0
  #closed = false
  #exited = false
  #forced = false
  #abort: (() => void) | undefined
  #attached = false
  readonly #provision: (signal: AbortSignal) => Promise<PeerConfiguration>
  readonly #relay: Json | undefined
  readonly #native: string

  private constructor(iceServers: readonly IceServer[], relay: boolean, seconds: number, signal: AbortSignal,
    provision: (signal: AbortSignal) => Promise<PeerConfiguration>, relayEvidence?: Json) {
    signal.throwIfAborted()
    this.#provision = provision
    this.#relay = relayEvidence
    verifyWebRTCNative()
    this.#native = nativeImplementation()
    this.#child = fork(fileURLToPath(new URL('./worker.ts', import.meta.url)), [this.#native], {
      execArgv: modulePreloads(process.execArgv), serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
      // Native media has no ambient provider credentials or authoring workspace.
      env: Object.fromEntries(['SystemRoot', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : [])),
    })
    void this.done.catch(() => {})
    this.#child.on('message', value => this.#message(value as WorkerOutput))
    this.#child.once('error', () => {
      this.#ready.reject(new Error('Native WebRTC process could not start'))
      if (!this.#child.pid) this.#ended()
      else this.#fail()
    })
    this.#child.once('exit', () => this.#ended())
    this.#heartbeat = setInterval(() => {
      if (monotonic() - this.#lastPulse > limits.hostTimeoutMs) {this.#fail(); return}
      if (!this.#pulse && !this.#closed) {this.#pulse = true; this.#send({op: 'pulse'})}
    }, limits.heartbeatMs)
    const abort = () => {void this.close().catch(() => {})}
    signal.addEventListener('abort', abort, {once: true})
    this.#abort = () => signal.removeEventListener('abort', abort)
    this.#send({op: 'init', iceServers, relay, seconds})
    if (signal.aborted) abort()
  }
  static async open(iceServers: readonly IceServer[], relay: boolean, seconds: number, signal: AbortSignal,
    provision: (signal: AbortSignal) => Promise<PeerConfiguration> = async () => ({iceServers: [], iceTransportPolicy: 'all'}), relayEvidence?: Json): Promise<WebRTCAudioConnection> {
    const connection = new WebRTCAudioConnection(iceServers, relay, seconds, signal, provision, relayEvidence)
    const timer = setTimeout(() => connection.#ready.reject(new Error('Native WebRTC initialization timed out')), limits.operationMs)
    try {await connection.#ready.promise; signal.throwIfAborted(); return connection}
    catch (error) {await connection.close(); throw error}
    finally {clearTimeout(timer)}
  }
  get generation() {return this.#generation}
  #peerClaim: string | undefined
  get peerClaim() {return this.#peerClaim}
  async claimPeer(participant: string, signal: AbortSignal): Promise<PeerConfiguration> {
    signal.throwIfAborted()
    if (this.#closed || this.#peerClaim !== undefined) throw new ServiceRefusal('The audio peer is already claimed or closed')
    this.#peerClaim = participant
    try {
      const configuration = await this.#provision(signal)
      signal.throwIfAborted()
      if (this.#closed) throw new ServiceRefusal('Audio ended during peer authorization')
      return configuration
    } catch {
      await this.close()
      throw new ServiceRefusal('Client ICE authorization failed; inspect the original configuration before opening a new use')
    }
  }
  read(): Json {
    return immutable({profile: 'webrtc-audio-v1', backend: '@roamhq/wrtc@0.10.0', native: this.#native, track: 'audio', state: this.#closed ? 'closed' : 'open',
      generation: this.#generation, queuedReceive: this.#queue.length, pendingOutput: this.#writes,
      ...(this.#relay ? {relay: this.#relay} : {}),
      local: {acceptedOutput: this.#accepted, refusedFull: this.#full, deliveredInput: this.#delivered, expiredInput: this.#expiredInput, discardedInputOnClose: this.#discardedOnClose},
      observation: this.#observation ?? null, release: this.#exited ? 'confirmed' : 'unconfirmed', forced: this.#forced,
      terminal: this.#terminal ? {reason: this.#terminal.reason, observation: this.#terminal.value} : null})
  }
  result(): Json {return this.read()}
  async offer() {
    const reply = await this.#request({op: 'offer'})
    if (typeof reply.sdp !== 'string' || typeof reply.mid !== 'string') {this.#fail(); throw new Error('Native offer is unavailable')}
    return {type: 'offer' as const, sdp: reply.sdp, track: 'audio' as const, mid: reply.mid}
  }
  async answer(sdp: string) {
    if (typeof sdp !== 'string' || !sdp || Buffer.byteLength(sdp) > limits.sdpBytes) throw new ServiceRefusal('Answer requires bounded SDP from the peer accepting this connection\'s original offer')
    await this.#request({op: 'answer', sdp})
  }
  receive(signal: AbortSignal): Promise<RealtimeAudioFrame | undefined> {
    if (this.#attached) return Promise.reject(new ServiceRefusal('Audio input has an exclusive attachment'))
    return this.#receive(signal)
  }
  #receive(signal: AbortSignal): Promise<RealtimeAudioFrame | undefined> {
    signal.throwIfAborted()
    if (this.#reader) return Promise.reject(new ServiceRefusal('This connection already has an active audio reader'))
    while (this.#queue.length && monotonic() - this.#queue[0]!.receivedAt > limits.frameAgeMs) {
      this.#queue.shift(); this.#expiredInput++; this.#send({op: 'credit'})
    }
    const frame = this.#queue.shift()
    if (frame) {this.#delivered++; this.#send({op: 'credit'}); return Promise.resolve(frame)}
    if (this.#closed) return Promise.resolve(undefined)
    return new Promise((resolve, reject) => {
      const abort = () => {this.#reader = undefined; reject(signal.reason)}
      signal.addEventListener('abort', abort, {once: true})
      this.#reader = {resolve, reject, cleanup: () => signal.removeEventListener('abort', abort)}
    })
  }
  write(samples: Int16Array, generation: number): AudioWriteReceipt {
    if (this.#attached) throw new ServiceRefusal('Audio output has an exclusive attachment')
    return this.#write(samples, generation)
  }
  #write(samples: Int16Array, generation: number): AudioWriteReceipt {
    if (!(samples instanceof Int16Array) || samples.length !== 480 || samples.buffer instanceof SharedArrayBuffer
      || !Number.isSafeInteger(generation) || generation < 0) throw new ServiceRefusal('Write requires 480 owned PCM16 samples and the current output generation')
    if (this.#closed) return {status: 'closed', generation: this.#generation}
    if (generation !== this.#generation) return {status: 'stale', generation: this.#generation}
    if (this.#writes >= limits.sendFrames) {this.#full++; return {status: 'full', generation}}
    this.#writes++; this.#accepted++
    this.#send({op: 'write', generation, queuedAt: monotonic(), samples: samples.slice()})
    return {status: 'accepted', generation}
  }
  writable(generation: number, signal: AbortSignal): Promise<void> {
    return this.#waitOutput(limits.sendFrames - 1, generation, signal)
  }
  async drain(generation: number, signal: AbortSignal): Promise<void> {
    await this.#waitOutput(0, generation, signal)
    if (this.#closed || generation !== this.#generation) throw new ServiceRefusal('Audio output ended before its original queue was released')
  }
  async #waitOutput(maximum: number, generation: number, signal: AbortSignal): Promise<void> {
    const waiting = AbortSignal.any([signal, AbortSignal.timeout(limits.operationMs)])
    waiting.throwIfAborted()
    while (this.#writes > maximum && !this.#closed && generation === this.#generation) {
      const wake = this.#outputReady
      const cancelled = Promise.withResolvers<void>()
      const stop = () => cancelled.reject(waiting.reason)
      waiting.addEventListener('abort', stop, {once: true})
      try {await Promise.race([wake.promise, cancelled.promise])} finally {waiting.removeEventListener('abort', stop)}
      waiting.throwIfAborted()
    }
  }
  #wakeOutput(): void {
    const ready = this.#outputReady
    this.#outputReady = Promise.withResolvers<void>()
    ready.resolve()
  }
  attach(scope: AudioAttachmentScope, signal: AbortSignal): AudioAttachment {
    signal.throwIfAborted()
    if (this.#closed || this.#attached || this.#reader || this.#writes || this.#cutting)
      throw new ServiceRefusal('Audio use is closed or already has an active consumer or output')
    const attachment = new AudioAttachment(scope, {done: this.done, generation: this.#generation,
      receive: signal => this.#receive(signal), write: (samples, generation) => this.#write(samples, generation),
      writable: (generation, signal) => this.#waitOutput(limits.playoutFrames - 1, generation, signal),
      drain: (generation, signal) => this.drain(generation, signal), cut: () => this.cut()},
    new SystemClock(), signal, () => {this.#attached = false})
    this.#attached = true
    return attachment
  }
  cut(): Promise<Readonly<{generation: number}>> {
    if (this.#cutting) return this.#cutting
    if (this.#closed) return Promise.reject(new ServiceRefusal('Connection is closed'))
    const generation = ++this.#generation
    this.#wakeOutput()
    this.#cutting = this.#request({op: 'cut', generation}).then(() => ({generation})).finally(() => {this.#cutting = undefined})
    return this.#cutting
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      this.#fence()
      if (this.#exited) return
      this.#send({op: 'close'})
      const kill = setTimeout(() => {this.#forced = true; this.#child.kill('SIGKILL')}, limits.closeMs)
      let deadline: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([this.#exit.promise, new Promise<never>((_, reject) => {
          deadline = setTimeout(() => reject(new ServiceUncertain('Native WebRTC process termination is unconfirmed')), limits.closeMs * 2)
        })])
      } finally {clearTimeout(kill); clearTimeout(deadline)}
    })()
  }
  #send(message: WorkerInput) {
    if (this.#exited || !this.#child.connected) return
    this.#child.send(message, error => {if (error && !this.#closed) this.#fail()})
  }
  #request(message: {op: 'offer'} | {op: 'answer'; sdp: string} | {op: 'cut'; generation: number}): Promise<Reply> {
    if (this.#closed || this.#pending.size >= 2) return Promise.reject(new ServiceRefusal('Connection is closed or control capacity is reached'))
    const request = ++this.#sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(request); reject(new ServiceUncertain('Native WebRTC operation timed out; it will not be retried')); this.#fail()
      }, limits.operationMs)
      this.#pending.set(request, {resolve, reject, timer})
      this.#send({...message, request})
    })
  }
  #message(message: WorkerOutput) {
    switch (message.op) {
      case 'ready': this.#ready.resolve(); break
      case 'reply': {
        const pending = this.#pending.get(message.request)
        if (!pending) return
        clearTimeout(pending.timer); this.#pending.delete(message.request)
        message.error ? pending.reject(new Error(message.error)) : pending.resolve(message)
        break
      }
      case 'pulse': this.#pulse = false; this.#lastPulse = monotonic(); break
      case 'stats': this.#observation = message.value; this.#send({op: 'stats-ack'}); break
      case 'terminal': this.#terminal = message; this.#observation = message.value; this.#fence(); break
      case 'released': this.#writes = Math.max(0, this.#writes - message.count); this.#wakeOutput(); break
      case 'frame':
        if (this.#closed) {this.#discardedOnClose++; break}
        if (monotonic() - message.frame.receivedAt > limits.frameAgeMs) {this.#expiredInput++; this.#send({op: 'credit'}); break}
        if (this.#reader) {
          const reader = this.#reader; this.#reader = undefined; reader.cleanup(); this.#delivered++
          reader.resolve(message.frame); this.#send({op: 'credit'})
        } else if (this.#queue.length < limits.receiveFrames) this.#queue.push(message.frame)
        else this.#fail()
        break
    }
  }
  #fence() {
    if (this.#closed) return
    this.#closed = true; clearInterval(this.#heartbeat); this.#abort?.(); this.#abort = undefined
    this.#wakeOutput()
    this.#discardedOnClose += this.#queue.length; this.#queue.length = 0
    this.#reader?.cleanup(); this.#reader?.resolve(undefined); this.#reader = undefined
    for (const pending of this.#pending.values()) {clearTimeout(pending.timer); pending.reject(new ServiceUncertain('Connection closed before control acknowledgement'))}
    this.#pending.clear()
  }
  #fail() {this.#forced = true; this.#fence(); this.#child.kill('SIGKILL')}
  #ended() {
    if (this.#exited) return
    this.#exited = true; this.#fence(); this.#exit.resolve()
    this.#ready.reject(new Error('Native WebRTC process exited before readiness'))
    if (!this.#terminal) this.#completion.reject(new ServiceUncertain('Native WebRTC process exited without a final media report; no reconnection was attempted'))
    else if (!['requested', 'duration-limit'].includes(this.#terminal.reason)) this.#completion.reject(new Error('WebRTC ended: ' + this.#terminal.reason))
    else this.#completion.resolve()
  }
}
