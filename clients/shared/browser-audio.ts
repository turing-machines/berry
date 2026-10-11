import type {Api} from './api.ts'
import type {AudioSource, AudioState} from './audio.ts'
import {gatherIce} from '../../adapters/webrtc/gathering.ts'
import {snapshot} from './state.ts'

// One explicitly opened local use. No global inventory or reconnect policy.
// Signaling stays ephemeral; semantic commands use the original admitted Port.
export class BrowserAudio {
  readonly #api: Api
  readonly #source: AudioSource
  readonly #changed: (state: AudioState) => void
  readonly #lifetime = new AbortController()
  readonly #id = crypto.randomUUID()
  #state: AudioState = snapshot({phase: 'starting', muted: false, message: 'Checking audio invitation…', remote: 'not-requested'})
  #started = false
  #peer: RTCPeerConnection | undefined
  #stream: MediaStream | undefined
  #output: HTMLAudioElement | undefined
  #execution: string | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  #lossTimer: ReturnType<typeof setTimeout> | undefined
  #lossDeadline = 0
  #closing: Promise<void> | undefined
  constructor(api: Api, source: AudioSource, changed: (state: AudioState) => void) {
    this.#api = api; this.#source = snapshot(source); this.#changed = changed
  }
  get state(): AudioState {return this.#state}
  #publish(change: Partial<AudioState>) {this.#state = snapshot({...this.#state, ...change}); this.#changed(this.#state)}
  async start(): Promise<void> {
    if (this.#started || this.#lifetime.signal.aborted) throw new Error('This audio use cannot be reopened')
    this.#started = true
    const setup = AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(30000)])
    // getUserMedia has no abort parameter. The handler fences even a stream
    // supplied after the permission dialog outlives this view or its allowance.
    try {
      const use = await this.#api.resource('realtime-audio', setup, {action: 'claim', source: this.#source, participant: this.#id}) as {executionId: string; call: string; deadline: number; ice: RTCConfiguration & {expiresAt?: number}}
      setup.throwIfAborted()
      if (typeof use.executionId !== 'string' || typeof use.call !== 'string' || !Number.isFinite(use.deadline)) throw new Error('Invalid audio invitation receipt')
      this.#execution = use.executionId
      const ice = use.ice
      if (!ice || !Array.isArray(ice.iceServers) || ice.iceServers.length > 8 || !['all', 'relay'].includes(ice.iceTransportPolicy ?? '')
        || ice.expiresAt !== undefined && (!Number.isFinite(ice.expiresAt) || ice.expiresAt <= Date.now())) throw new Error('Invalid or expired client ICE configuration')
      const deadline = Math.min(use.deadline, ice.expiresAt ?? use.deadline)
      this.#timer = setTimeout(() => {void this.close('Audio time allowance ended.')}, Math.max(0, Math.min(1860000, deadline - Date.now())))
      window.addEventListener('pagehide', this.#hide)
      void this.#observe(use.call)
      this.#publish({message: 'Allow microphone access to connect audio.'})
      const capture = navigator.mediaDevices.getUserMedia({audio: {channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true}, video: false})
        .then(stream => {
          if (setup.aborted) {for (const track of stream.getTracks()) track.stop(); setup.throwIfAborted()}
          this.#stream = stream
          return stream
        })
      const stream = this.#stream = await this.#wait(capture, setup)
      setup.throwIfAborted()
      if (stream.getAudioTracks().length !== 1) throw new Error('Audio requires one microphone track')
      const peer = this.#peer = new RTCPeerConnection({iceServers: ice.iceServers, iceTransportPolicy: ice.iceTransportPolicy!})
      const output = this.#output = new Audio()
      output.autoplay = true
      peer.ontrack = event => {
        if (event.track.kind !== 'audio' || output.srcObject) {void this.close('Unexpected remote media track.'); return}
        output.srcObject = new MediaStream([event.track])
        void output.play().catch(() => this.close('Audio playback was blocked. Audio has ended.'))
      }
      for (const track of stream.getTracks()) {
        track.addEventListener('ended', () => {void this.close('Microphone became unavailable.')}, {once: true})
        peer.addTrack(track, stream)
      }
      peer.addEventListener('connectionstatechange', () => {
        if (this.#lifetime.signal.aborted) return
        if (['failed', 'closed'].includes(peer.connectionState)) void this.close('Audio connection ended. Start a new session when connectivity is available.')
        else if (peer.connectionState === 'disconnected' && this.#lossTimer === undefined) {
          // ICE disconnected is transient. Keep only this admitted peer for a
          // finite grace period; repeated events cannot extend it or reopen IO.
          this.#publish({message: 'Audio connection interrupted. Waiting up to five seconds for the existing connection.'})
          this.#lossDeadline = performance.now() + 5000
          this.#lossTimer = setTimeout(() => {void this.close('Audio connection did not recover within five seconds. Audio has ended.')}, 5000)
        } else if (peer.connectionState === 'connected' && this.#lossTimer !== undefined) {
          if (performance.now() >= this.#lossDeadline) {void this.close('Audio connection recovery arrived after its five-second allowance.'); return}
          clearTimeout(this.#lossTimer); this.#lossTimer = undefined
          this.#publish({message: this.#state.phase === 'connected' ? 'Audio connected.' : 'Connecting audio…'})
        }
      })
      this.#publish({message: 'Connecting audio…'})
      const offer = await this.#api.resource('realtime-audio', setup, {action: 'offer', source: this.#source, participant: this.#id}) as RTCSessionDescriptionInit
      setup.throwIfAborted()
      if (offer.type !== 'offer' || typeof offer.sdp !== 'string') throw new Error('Invalid audio offer')
      await this.#wait(peer.setRemoteDescription({type: 'offer', sdp: offer.sdp}), setup)
      if (peer.getTransceivers().length !== 1) throw new Error('Audio requires one duplex track')
      await this.#wait(peer.setLocalDescription(await this.#wait(peer.createAnswer(), setup)), setup)
      const gathered = await gatherIce(peer, setup, AbortSignal.timeout(7000))
      const sdp = gathered.sdp
      await this.#api.resource('realtime-audio', setup, {action: 'answer', source: this.#source, participant: this.#id, sdp})
      await this.#event(peer, 'connectionstatechange', () => peer.connectionState === 'connected', setup)
      setup.throwIfAborted()
      await this.#api.send(use.executionId, {id: this.#id + ':connected', content: {type: 'connected'}}, setup)
      setup.throwIfAborted()
      this.#publish({phase: 'connected', message: 'Audio connected.'})
    } catch {
      if (!this.#lifetime.signal.aborted) await this.close('Audio could not connect. Check microphone permission and connectivity before starting a new session.')
    }
  }
  mute(muted: boolean): void {
    if (this.#state.phase !== 'connected') return
    for (const track of this.#stream?.getAudioTracks() ?? []) track.enabled = !muted
    this.#publish({muted})
  }
  #hide = () => {void this.close('This window closed its audio use.')}
  close(message = 'Audio ended.', completed = false): Promise<void> {
    if (this.#closing) return this.#closing
    const closed = Promise.withResolvers<void>()
    this.#closing = closed.promise
    // Release local capture synchronously, before attempting any network IO.
    this.#lifetime.abort()
    clearTimeout(this.#timer)
    clearTimeout(this.#lossTimer); this.#lossTimer = undefined
    window.removeEventListener('pagehide', this.#hide)
    for (const track of this.#stream?.getTracks() ?? []) track.stop()
    this.#stream = undefined
    this.#peer?.close(); this.#peer = undefined
    if (this.#output) {this.#output.pause(); this.#output.srcObject = null; this.#output = undefined}
    this.#publish({phase: 'ended', message, remote: completed ? 'completed' : this.#execution ? 'pending' : 'not-requested'})
    void (async () => {
      if (completed || !this.#execution) return
      try {
        await this.#api.send(this.#execution, {id: this.#id + ':close', content: {type: 'close'}}, AbortSignal.timeout(5000))
        this.#publish({remote: 'admitted'})
      } catch {this.#publish({remote: 'unconfirmed'})}
    })().finally(() => closed.resolve())
    return this.#closing
  }
  async #observe(call: string) {
    try {
      for await (const page of this.#api.subscribe(call, 0, this.#lifetime.signal)) {
        if (page.outcome) {await this.close('The remote audio use ended.', true); return}
      }
      if (!this.#lifetime.signal.aborted) await this.close('Audio observation ended before remote completion.')
    } catch {if (!this.#lifetime.signal.aborted) await this.close('Connection to the machine was lost. Local audio has stopped.')}
  }
  async #wait<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {void work.catch(() => {}); signal.throwIfAborted()}
    let abort: () => void = () => {}
    try {return await Promise.race([work, new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason); signal.addEventListener('abort', abort, {once: true})
    })])} finally {signal.removeEventListener('abort', abort)}
  }
  async #event(peer: RTCPeerConnection, event: string, ready: () => boolean, signal: AbortSignal) {
    if (ready()) {signal.throwIfAborted(); return}
    let listener = () => {}
    try {await this.#wait(new Promise<void>(resolve => {
      listener = () => {if (ready()) resolve()}; peer.addEventListener(event, listener); listener()
    }), signal)} finally {peer.removeEventListener(event, listener)}
  }
}
