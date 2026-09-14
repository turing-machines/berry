import { createRequire } from "node:module"
import type OpusScript from "opusscript"
import type { MediaStreamTrack, RTCPeerConnection, RTCIceCandidateInit, RTCRtpSender } from "werift"
import { isJsonObject, type Json } from "../../utils/json.ts"
import type { AudioRates, IceServer, MediaPeer, MediaPeerOptions, MediaPeers } from "../../world/media.ts"
import { PcmPacer } from "./pcm-pacer.ts"
import { ConnectionGrace } from "../../utils/connection-grace.ts"

const require = createRequire(import.meta.url)

export type WebRtcOptions = Readonly<{ iceServers?: readonly IceServer[]; setupMs?: number; portRange?: readonly [number, number] }>

const rate = (value: number): 8000 | 12000 | 16000 | 24000 | 48000 => {
  if (value !== 8000 && value !== 12000 && value !== 16000 && value !== 24000 && value !== 48000) throw new Error("unsupported Opus sample rate")
  return value
}

export class WebRtcPeers implements MediaPeers {
  readonly #ice: () => readonly IceServer[]
  readonly #options: WebRtcOptions
  constructor(options: WebRtcOptions = {}, ice?: () => readonly IceServer[]) {
    const setupMs = options.setupMs ?? 20_000
    if (!Number.isSafeInteger(setupMs) || setupMs < 1 || setupMs > 60_000) throw new Error("WebRTC setup must be bounded to at most 60 seconds")
    if (options.portRange && (!options.portRange.every(value => Number.isInteger(value) && value >= 1024 && value <= 65535) || options.portRange[0] >= options.portRange[1])) throw new Error("invalid WebRTC UDP port range")
    this.#ice = ice ?? (() => options.iceServers ?? [])
    this.#options = { ...options, setupMs }
    this.iceServers
  }
  get iceServers(): readonly IceServer[] {
    return Object.freeze(this.#ice().map(server => {
      if (!/^(stun|turn|turns):\S+$/.test(server.urls)) throw new Error("invalid ICE server URL")
      return Object.freeze({ ...server })
    }))
  }
  create(options: MediaPeerOptions): MediaPeer { return new WebRtcPeer({ ...this.#options, iceServers: this.iceServers }, options) }
}

/** Werift owns ICE/DTLS/SRTP. Libopus owns encoding and sample-rate conversion. */
class WebRtcPeer implements MediaPeer {
  // Idle machines share the media interface without loading a voice stack.
  // Node's module cache owns reuse after the first actual peer on this executor.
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
  #decoder: OpusScript | undefined
  #pacer: PcmPacer | undefined
  #sender: RTCRtpSender | undefined
  #track: MediaStreamTrack | undefined
  #offered = false
  #remote = false
  #candidates: RTCIceCandidateInit[] = []
  #candidateCount = 0
  #sequence: number | undefined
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
      track.onReceiveRtp.subscribe(packet => {
        if (this.#stopped || !this.#decoder) return
        const difference = this.#sequence === undefined ? 1 : (packet.header.sequenceNumber - this.#sequence + 65536) % 65536
        if (!difference || difference >= 32768 || packet.payload.byteLength > 3828) return
        this.#sequence = packet.header.sequenceNumber
        let pcm: Buffer
        try { pcm = this.#decoder.decode(packet.payload) }
        catch { return } // Corrupt network packets are loss, not application calls.
        try { events.onAudio(pcm) } catch (error) { this.#fail(error) }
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
        || (candidate["sdpMLineIndex"] !== undefined && candidate["sdpMLineIndex"] !== null && candidate["sdpMLineIndex"] !== 0)) throw new Error("invalid ICE candidate")
      if (++this.#candidateCount > 64) throw new Error("ICE candidate bound exceeded")
      const value: RTCIceCandidateInit = { candidate: candidate["candidate"], sdpMid: candidate["sdpMid"] as string | null ?? null, sdpMLineIndex: candidate["sdpMLineIndex"] as number | null ?? null }
      if (this.#remote) await this.#peer.addIceCandidate(value)
      else this.#candidates.push(value)
      return
    }
    if (message["type"] !== "offer" || typeof message["sdp"] !== "string" || message["sdp"].length > 65_536 || this.#offered) throw new Error("expected one bounded WebRTC offer")
    this.#offered = true
    const description = this.#rtc.SessionDescription.parse(message["sdp"])
    const media = description.media[0]
    if (description.media.length !== 1 || media?.kind !== "audio" || media.direction !== "sendrecv" || !media.rtcpMux
      || !media.rtp.codecs.some(codec => codec.mimeType.toLowerCase() === "audio/opus" && codec.clockRate === 48000)) throw new Error("call requires one duplex Opus audio track")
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
    this.#decoder = new OpusScript(input, 1, OpusScript.Application.VOIP)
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
    this.#tick = setInterval(() => {
      if (this.#closed) return
      const frame = this.#pacer!.next(performance.now())
      if (!frame) return
      try {
        const payload = this.#encoder!.encode(Buffer.from(frame.data), this.#pacer!.frameSamples)
        const payloadType = this.#sender?.codec?.payloadType
        if (payloadType === undefined) throw new Error("Opus payload type was not negotiated")
        this.#track!.writeRtp(new this.#rtc.RtpPacket(new this.#rtc.RtpHeader({ payloadType, sequenceNumber: frame.sequence, timestamp: frame.timestamp, ssrc: this.#sender!.ssrc }), payload))
      } catch (error) { this.#fail(error) }
    }, 10)
    this.#tick.unref()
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
      this.#pacer?.cut()
      this.#candidates = []
      this.#track?.stop()
      try { await this.#peer.close() }
      finally { this.#encoder?.delete(); this.#decoder?.delete() }
    })
    return this.#closing
  }
}
