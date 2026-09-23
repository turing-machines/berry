import type { CallMedia, CallSignal } from "./call-media-port.ts"
import { ConnectionGrace } from "../../../utils/connection-grace.ts"

/** The WebRTC lifecycle is common; platforms supply capture, peer and playback. */
export class RtcCallMedia implements CallMedia {
  readonly #peer: RTCPeerConnection
  readonly #stream: MediaStream
  readonly #played: MediaStream | undefined
  readonly echoCancelled: boolean
  readonly #send: (signal: CallSignal) => void
  readonly #play: (stream: MediaStream) => () => void
  readonly #fail: (error: Error) => void
  #playback: (() => void) | undefined
  #candidates: RTCIceCandidateInit[] = []
  #closed = false
  readonly #connection: ConnectionGrace

  /** `played`, where given, is what the computer plays: a second audio line, sent only, after the microphone's. */
  constructor(peer: RTCPeerConnection, stream: MediaStream, send: (signal: CallSignal) => void, play: (stream: MediaStream) => () => void, fail: (error: Error) => void, played?: MediaStream, echoCancelled = false) {
    this.#peer = peer; this.#stream = stream; this.#played = played; this.#send = send; this.#play = play; this.#fail = fail; this.echoCancelled = echoCancelled
    this.#connection = new ConnectionGrace(() => fail(new Error("The call connection was lost. Please call again.")))
    for (const track of stream.getAudioTracks()) peer.addTrack(track, stream)
    const system = played?.getAudioTracks()[0]
    if (system !== undefined) peer.addTransceiver(system, { direction: "sendonly", streams: [played!] })
    peer.addEventListener("icecandidate", event => { if (event.candidate && !this.#closed) send({ type: "candidate", candidate: event.candidate.toJSON() }) })
    peer.addEventListener("track", event => {
      if (this.#closed || !event.streams[0]) return
      this.#playback?.()
      this.#playback = this.#play(event.streams[0])
    })
    peer.addEventListener("connectionstatechange", () => {
      if (this.#closed) return
      this.#connection.observe(peer.connectionState)
    })
    for (const track of stream.getAudioTracks()) track.addEventListener("ended", () => { if (!this.#closed) this.#fail(new Error("Microphone access ended.")) })
  }
  async offer(): Promise<void> {
    const offer = await this.#peer.createOffer()
    if (this.#closed) return
    await this.#peer.setLocalDescription(offer)
    if (!this.#closed) this.#send({ type: "offer", sdp: offer.sdp! })
  }
  async signal(value: CallSignal): Promise<void> {
    if (this.#closed) return
    if (value.type === "answer") {
      await this.#peer.setRemoteDescription(value)
      for (const candidate of this.#candidates) await this.#peer.addIceCandidate(candidate)
      this.#candidates = []
    } else if (value.type === "candidate") {
      if (this.#peer.remoteDescription) await this.#peer.addIceCandidate(value.candidate)
      else {
        if (this.#candidates.length >= 64) throw new Error("Too many call connection candidates")
        this.#candidates.push(value.candidate)
      }
    } else throw new Error("Invalid call response")
  }
  /** Muted, nothing is heard: the microphone and the computer's sound alike. */
  mute(muted: boolean): void { for (const track of [...this.#stream.getAudioTracks(), ...this.#played?.getAudioTracks() ?? []]) track.enabled = !muted }
  /** The inbound audio as WebRTC accounts for it: loss, jitter, what the jitter buffer concealed or stretched, and the
   * round trip; the machine logs it beside its own pacing so a call that sounded wrong can say where it broke. */
  async stats(): Promise<Readonly<Record<string, number>>> {
    const out: Record<string, number> = {}
    const take = (prefix: string, report: Record<string, unknown>, keys: readonly string[]): void => {
      for (const key of keys) { const value = report[key]; if (typeof value === "number" && Number.isFinite(value)) out[`${prefix}${key}`] = value }
    }
    const reports = await this.#peer.getStats()
    reports.forEach((entry: unknown) => {
      const report = entry as Record<string, unknown>
      if (report["type"] === "inbound-rtp" && report["kind"] === "audio") {
        take("in.", report, ["packetsReceived", "packetsLost", "packetsDiscarded", "concealmentEvents", "concealedSamples", "silentConcealedSamples", "totalSamplesReceived",
          "insertedSamplesForDeceleration", "removedSamplesForAcceleration", "jitterBufferEmittedCount", "jitterBufferFlushes"])
        if (typeof report["jitter"] === "number") out["in.jitterMs"] = Math.round(report["jitter"] * 1000)
        if (typeof report["jitterBufferDelay"] === "number" && typeof report["jitterBufferEmittedCount"] === "number" && report["jitterBufferEmittedCount"] > 0) out["in.jitterBufferMs"] = Math.round(report["jitterBufferDelay"] / report["jitterBufferEmittedCount"] * 1000)
        if (typeof report["jitterBufferTargetDelay"] === "number" && typeof report["jitterBufferEmittedCount"] === "number" && report["jitterBufferEmittedCount"] > 0) out["in.jitterBufferTargetMs"] = Math.round(report["jitterBufferTargetDelay"] / report["jitterBufferEmittedCount"] * 1000)
      } else if (report["type"] === "outbound-rtp" && report["kind"] === "audio") take("out.", report, ["packetsSent"])
      else if (report["type"] === "remote-inbound-rtp" && report["kind"] === "audio") {
        take("out.", report, ["packetsLost"])
        if (typeof report["roundTripTime"] === "number") out["rttMs"] = Math.round(report["roundTripTime"] * 1000)
      }
    })
    return out
  }
  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#connection.close()
    for (const track of [...this.#stream.getTracks(), ...this.#played?.getTracks() ?? []]) track.stop()
    this.#playback?.()
    this.#peer.close()
    this.#candidates = []
  }
}
