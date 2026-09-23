import { createRequire } from "node:module"
import { monitorEventLoopDelay } from "node:perf_hooks"
import type OpusScript from "opusscript"
import type { MediaStreamTrack, RTCPeerConnection, RTCIceCandidateInit, RTCRtpSender } from "werift"
import { isJsonObject, type Json } from "../../utils/json.ts"
import type { AudioRates, AudioSource, IceServer, MediaPeer, MediaPeerOptions } from "../../world/media.ts"
import { PcmPacer } from "./pcm-pacer.ts"
import { ConnectionGrace } from "../../utils/connection-grace.ts"

const require = createRequire(import.meta.url)

export type WebRtcOptions = Readonly<{ iceServers?: readonly IceServer[]; setupMs?: number; portRange?: readonly [number, number] }>

const rate = (value: number): 8000 | 12000 | 16000 | 24000 | 48000 => {
  if (value !== 8000 && value !== 12000 && value !== 16000 && value !== 24000 && value !== 48000) throw new Error("unsupported Opus sample rate")
  return value
}

/** Werift owns ICE/DTLS/SRTP. Libopus owns encoding and sample-rate conversion. The road runs on a worker thread of
 * its own (see webrtc-worker.ts), so a pause of the machine's loop, a hash, a GC, a model frame, never reaches the
 * playout clock: on the desktop (2026-09-15) such pauses of 85-167 ms sent speech in bursts the browser's jitter
 * buffer had to stretch and, past its depth, conceal. */
export class WebRtcRoad implements MediaPeer {
  readonly #rtc: typeof import("werift") = require("werift")
  readonly ready: Promise<void>
  readonly #peer: RTCPeerConnection
  readonly #events: MediaPeerOptions
  readonly #resolve: () => void
  readonly #reject: (error: Error) => void
  readonly #setup: ReturnType<typeof setTimeout>
  readonly #connection: ConnectionGrace
  #tick: ReturnType<typeof setInterval> | undefined
  #encoder: OpusScript | undefined
  /** One decoder and one packet order per inbound lane: the offer's first audio line is the microphone (duplex), a
   * second one, sent only, is what the client's computer plays. */
  readonly #decoders = new Map<AudioSource, OpusScript>()
  readonly #sequences = new Map<AudioSource, number>()
  #lanes: readonly AudioSource[] = ["microphone"]
  #pacer: PcmPacer | undefined
  #sender: RTCRtpSender | undefined
  #track: MediaStreamTrack | undefined
  #offered = false
  #remote = false
  #candidates: RTCIceCandidateInit[] = []
  #candidateCount = 0
  // The road's counters: what went out and in what bursts, what came in and what was refused, and how late the
  // loop that paces it ran; together with the pacer's and the browser's, the call's log says where speech broke.
  readonly #loop = monitorEventLoopDelay({ resolution: 10 })
  #sent = 0
  #bursts = 0
  #maxBurst = 0
  #received = 0
  #receivedSystem = 0
  #refused = 0
  #undecodable = 0
  #tickMax = 0
  #stopped = false
  #closed = false
  #closing: Promise<void> | undefined

  constructor(config: WebRtcOptions, events: MediaPeerOptions) {
    this.#events = events
    this.#connection = new ConnectionGrace(() => this.#fail(new Error("WebRTC connection lost")))
    let resolve!: () => void, reject!: (error: Error) => void
    this.ready = new Promise((accept, refuse) => { resolve = accept; reject = refuse })
    void this.ready.catch(() => undefined)
    this.#resolve = resolve
    this.#reject = reject
    this.#peer = new this.#rtc.RTCPeerConnection({
      codecs: { audio: [new this.#rtc.RTCRtpCodecParameters({ mimeType: "audio/opus", clockRate: 48000, channels: 2, payloadType: 111 })], video: [] },
      iceServers: [...config.iceServers ?? []],
      ...(config.portRange === undefined ? {} : { icePortRange: [...config.portRange] as [number, number] }),
    })
    this.#setup = setTimeout(() => this.#fail(new Error("WebRTC connection timed out")), config.setupMs)
    this.#setup.unref()
    this.#peer.onIceCandidate.subscribe(candidate => {
      if (!candidate || this.#stopped) return
      try { events.onSignal({ type: "candidate", candidate: { candidate: candidate.candidate, sdpMid: candidate.sdpMid ?? null, sdpMLineIndex: candidate.sdpMLineIndex ?? null } }) }
      catch (error) { this.#fail(error) }
    })
    this.#peer.connectionStateChange.subscribe(state => {
      if (this.#stopped) return
      this.#connection.observe(state)
      if (state === "connected") { clearTimeout(this.#setup); this.#resolve(); this.#start() }
    })
    this.#peer.onTrack.subscribe(track => {
      if (track.kind !== "audio") return
      // The lane is the audio line the track arrived on, in the offer's order.
      const source = this.#lanes[this.#peer.getTransceivers().findIndex(transceiver => transceiver.receiver.tracks.includes(track))]
      if (source === undefined) return
      track.onReceiveRtp.subscribe(packet => {
        const decoder = this.#decoders.get(source)
        if (this.#stopped || !decoder) return
        const last = this.#sequences.get(source)
        const difference = last === undefined ? 1 : (packet.header.sequenceNumber - last + 65536) % 65536
        if (!difference || difference >= 32768 || packet.payload.byteLength > 3828) { this.#refused += 1; return }
        this.#sequences.set(source, packet.header.sequenceNumber)
        this.#received += 1
        if (source === "system") this.#receivedSystem += 1
        let pcm: Buffer
        try { pcm = decoder.decode(packet.payload) }
        catch { this.#undecodable += 1; return } // Corrupt network packets are loss, not application calls.
        try { events.onAudio(pcm, source) } catch (error) { this.#fail(error) }
      })
    })
  }

  async signal(message: Json): Promise<void> {
    if (this.#stopped) throw new Error("media peer is closed")
    if (!isJsonObject(message)) throw new Error("invalid WebRTC signal")
    if (message["type"] === "candidate") {
      const candidate = message["candidate"]
      if (!isJsonObject(candidate) || typeof candidate["candidate"] !== "string" || candidate["candidate"].length > 4096
        || (candidate["sdpMid"] !== undefined && candidate["sdpMid"] !== null && typeof candidate["sdpMid"] !== "string")
        || (candidate["sdpMLineIndex"] !== undefined && candidate["sdpMLineIndex"] !== null && candidate["sdpMLineIndex"] !== 0 && candidate["sdpMLineIndex"] !== 1)) throw new Error("invalid ICE candidate")
      if (++this.#candidateCount > 64) throw new Error("ICE candidate bound exceeded")
      const value: RTCIceCandidateInit = { candidate: candidate["candidate"], sdpMid: candidate["sdpMid"] as string | null ?? null, sdpMLineIndex: candidate["sdpMLineIndex"] as number | null ?? null }
      if (this.#remote) await this.#peer.addIceCandidate(value)
      else this.#candidates.push(value)
      return
    }
    if (message["type"] !== "offer" || typeof message["sdp"] !== "string" || message["sdp"].length > 65_536 || this.#offered) throw new Error("expected one bounded WebRTC offer")
    this.#offered = true
    const description = this.#rtc.SessionDescription.parse(message["sdp"])
    const opus = (media: (typeof description.media)[number] | undefined) => media?.kind === "audio" && media.rtcpMux
      && media.rtp.codecs.some(codec => codec.mimeType.toLowerCase() === "audio/opus" && codec.clockRate === 48000)
    const [microphone, system] = description.media
    if (description.media.length > 2 || !opus(microphone) || microphone!.direction !== "sendrecv"
      || (system !== undefined && (!opus(system) || system.direction !== "sendonly"))) throw new Error("call requires one duplex Opus audio track, and at most one sent-only track of the computer's sound beside it")
    this.#lanes = system === undefined ? ["microphone"] : ["microphone", "system"]
    await this.#peer.setRemoteDescription({ type: "offer", sdp: message["sdp"] })
    if (this.#stopped) return
    this.#remote = true
    for (const candidate of this.#candidates.splice(0)) await this.#peer.addIceCandidate(candidate)
    if (this.#stopped) return
    // Remote offer first: Werift must create the duplex transceiver before addTrack.
    this.#track = new this.#rtc.MediaStreamTrack({ kind: "audio" })
    this.#sender = this.#peer.addTrack(this.#track)
    await this.#peer.setLocalDescription(await this.#peer.createAnswer())
    if (!this.#stopped) this.#events.onSignal({ type: "answer", sdp: this.#peer.localDescription!.sdp })
  }

  configure(rates: AudioRates): void {
    if (this.#stopped || this.#pacer) throw new Error("media rates can be configured once on an open peer")
    const input = rate(rates.input), output = rate(rates.output)
    const OpusScript: typeof import("opusscript") = require("opusscript")
    for (const source of this.#lanes) this.#decoders.set(source, new OpusScript(input, 1, OpusScript.Application.VOIP))
    this.#encoder = new OpusScript(output, 1, OpusScript.Application.VOIP)
    this.#encoder.setBitrate(32_000)
    this.#pacer = new PcmPacer(output)
    this.#start()
  }

  write(pcm16: Uint8Array): void {
    if (this.#stopped || !this.#pacer) throw new Error("media peer is not ready for audio")
    this.#pacer.push(pcm16, performance.now())
  }
  cut(): void { this.#pacer?.cut() }

  #start(): void {
    if (this.#tick || !this.#pacer || this.#peer.connectionState !== "connected" || this.#stopped) return
    this.#loop.enable()
    // A tick sends every frame that fell due since the last one: a late tick is a small burst the receiver's buffer
    // absorbs, never a hole in the stream it would have to conceal.
    this.#tick = setInterval(() => {
      if (this.#closed) return
      const now = performance.now()
      let sent = 0
      try {
        for (let frame = this.#pacer!.next(now); frame !== undefined; frame = this.#pacer!.next(now)) {
          const payload = this.#encoder!.encode(Buffer.from(frame.data), this.#pacer!.frameSamples)
          const payloadType = this.#sender?.codec?.payloadType
          if (payloadType === undefined) throw new Error("Opus payload type was not negotiated")
          this.#track!.writeRtp(new this.#rtc.RtpPacket(new this.#rtc.RtpHeader({ payloadType, sequenceNumber: frame.sequence, timestamp: frame.timestamp, ssrc: this.#sender!.ssrc }), payload))
          sent += 1
        }
      } catch (error) { this.#fail(error) }
      this.#sent += sent
      if (sent > 1) { this.#bursts += 1; this.#maxBurst = Math.max(this.#maxBurst, sent) }
      this.#tickMax = Math.max(this.#tickMax, performance.now() - now)
    }, 10)
    this.#tick.unref()
  }

  stats(): Readonly<Record<string, number>> {
    const ms = (nanoseconds: number): number => Number.isFinite(nanoseconds) ? Math.round(nanoseconds / 100_000) / 10 : 0
    const value = { ...(this.#pacer?.stats() ?? {}), sent: this.#sent, bursts: this.#bursts, maxBurst: this.#maxBurst,
      received: this.#received, ...(this.#lanes.length > 1 ? { receivedSystem: this.#receivedSystem } : {}), refused: this.#refused, undecodable: this.#undecodable, tickMaxMs: Math.round(this.#tickMax * 10) / 10,
      loopP50Ms: ms(this.#loop.percentile(50)), loopP99Ms: ms(this.#loop.percentile(99)), loopMaxMs: ms(this.#loop.max) }
    this.#loop.reset()
    return value
  }

  #fail(cause: unknown): void {
    if (this.#stopped) return
    const error = cause instanceof Error ? cause : new Error("media transport failed")
    this.#reject(error)
    void this.close().catch(() => undefined)
    try { this.#events.onClose(error) } catch { /* Failure cannot retain network resources. */ }
  }

  close(drain = false): Promise<void> {
    if (this.#closing) return this.#closing
    this.#stopped = true
    this.#connection.close()
    clearTimeout(this.#setup)
    this.#reject(new Error("media peer is closed"))
    this.#closing = Promise.resolve().then(async () => {
      const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
      const deadline = performance.now() + 3000
      if (drain && this.#tick && this.#pacer?.held) {
        while (this.#pacer.held && performance.now() < deadline) await wait(20)
        await wait(150)
      }
      this.#closed = true
      clearInterval(this.#tick)
      this.#loop.disable()
      this.#pacer?.cut()
      this.#candidates = []
      this.#track?.stop()
      try { await this.#peer.close() }
      finally { this.#encoder?.delete(); for (const decoder of this.#decoders.values()) decoder.delete() }
    })
    return this.#closing
  }
}
