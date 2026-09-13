import type { CallMedia, CallSignal } from "./call-media-port.ts"

/** The WebRTC lifecycle is common; platforms supply capture, peer and playback. */
export class RtcCallMedia implements CallMedia {
  readonly #peer: RTCPeerConnection
  readonly #stream: MediaStream
  readonly #send: (signal: CallSignal) => void
  readonly #play: (stream: MediaStream) => () => void
  readonly #fail: (error: Error) => void
  #playback: (() => void) | undefined
  #candidates: RTCIceCandidateInit[] = []
  #closed = false
  #disconnected: ReturnType<typeof setTimeout> | undefined

  constructor(peer: RTCPeerConnection, stream: MediaStream, send: (signal: CallSignal) => void, play: (stream: MediaStream) => () => void, fail: (error: Error) => void) {
    this.#peer = peer; this.#stream = stream; this.#send = send; this.#play = play; this.#fail = fail
    for (const track of stream.getAudioTracks()) peer.addTrack(track, stream)
    peer.addEventListener("icecandidate", event => { if (event.candidate && !this.#closed) send({ type: "candidate", candidate: event.candidate.toJSON() }) })
    peer.addEventListener("track", event => {
      if (this.#closed || !event.streams[0]) return
      this.#playback?.()
      this.#playback = this.#play(event.streams[0])
    })
    peer.addEventListener("connectionstatechange", () => {
      clearTimeout(this.#disconnected)
      if (this.#closed) return
      if (peer.connectionState === "failed" || peer.connectionState === "closed") fail(new Error("The call connection was lost. Please call again."))
      if (peer.connectionState === "disconnected") this.#disconnected = setTimeout(() => fail(new Error("The call connection was lost. Please call again.")), 10_000)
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
  mute(muted: boolean): void { for (const track of this.#stream.getAudioTracks()) track.enabled = !muted }
  close(): void {
    if (this.#closed) return
    this.#closed = true
    clearTimeout(this.#disconnected)
    for (const track of this.#stream.getTracks()) track.stop()
    this.#playback?.()
    this.#peer.close()
    this.#candidates = []
  }
}
