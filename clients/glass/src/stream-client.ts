/**
 * The stream door's CLIENT ENGINE (docs/LIVE.md). The WebSocket
 * carries CONTROL alone — the owner's lifecycle JSON (`ready`, `cut`,
 * `end`) and blind WebRTC signaling — while THE MEDIA RIDES THE PEER:
 * the microphone as a native track up, the head's voice as a remote
 * track down, Opus end to end, the browser's own echo canceller
 * (which KNOWS the played audio, so open speakers stop echoing into
 * the machine) and its jitter buffer doing what a hand-rolled PCM
 * pump never matched.
 *
 * No application verb lives here: attach opens the media path, detach
 * closes it. What the shell builds on top (a call strip, a listener
 * tile) is the application's own vocabulary, in its own module.
 *
 * The proven signaling gotcha rides along: server ICE routinely beats
 * the answer — addIceCandidate before setRemoteDescription throws, so
 * candidates buffer and flush.
 */

import type { JsonValue, StreamControlFrame } from "../../../server/wire"
import { DEFAULT_STUN_URL, STREAM_SIGNAL_ANSWER, STREAM_SIGNAL_ICE, STREAM_SIGNAL_OFFER } from "../../../server/wire"

export type StreamClientView = Readonly<{
  status: "connecting" | "live" | "closed"
  muted: boolean
  /** The capture path carries — false when the microphone was denied
   * or absent. NO CAPTURE IS A FACT, NOT AN ENDING: the peer still
   * plays the head's output, and the shell states the dead mic. */
  mic: boolean
  /** When the media path started carrying (epoch ms) — null before. */
  since: number | null
  /** How the wire ended — null while it lives. */
  cause: string | null
}>

export type StreamClientHandle = Readonly<{
  view(): StreamClientView
  /** Flip the input track. The track keeps flowing silence, so a
   * server-side activity detector never reads mute as a dead line (scar). */
  mute(next?: boolean): void
  /** Close the wire. Departure is a fact, never an ending: the head
   * streams on and a fresh attach resumes. */
  detach(): void
}>

export const streamSupported = (): boolean =>
  typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof WebSocket !== "undefined" && typeof RTCPeerConnection !== "undefined"

/** Attach the media path to a head's stream door. `url` is the door's
 * absolutized http address — upgraded to ws here. */
export const attachStream = (url: string, onChange: (view: StreamClientView) => void): StreamClientHandle => {
  let status: StreamClientView["status"] = "connecting"
  let muted = false
  let mic = false
  let since: number | null = null
  let cause: string | null = null
  const view = (): StreamClientView => ({ status, muted, mic, since, cause })
  const tell = (): void => onChange(view())

  let ws: WebSocket | null = null
  let media: MediaStream | null = null
  let pc: RTCPeerConnection | null = null
  let remoteSet = false
  const pendingIce: RTCIceCandidateInit[] = []
  let remoteAudio: HTMLAudioElement | null = null

  const teardown = (): void => {
    try {
      pc?.close()
    } catch {}
    pc = null
    if (remoteAudio !== null) {
      remoteAudio.srcObject = null
      remoteAudio.remove()
      remoteAudio = null
    }
    if (media !== null) {
      for (const track of media.getTracks()) track.stop()
      media = null
    }
  }
  const ended = (why: string | null): void => {
    if (status === "closed") return
    status = "closed"
    cause = why
    teardown()
    tell()
  }

  // The capture opens with the attach: permission and device spin-up
  // ride the same seconds the vendor leg takes (scar).
  let mediaHeld: Promise<MediaStream | null> | null = null
  const openCapture = (): Promise<MediaStream | null> => {
    mediaHeld ??= navigator.mediaDevices
      .getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
      .then((stream) => {
        if (status === "closed") {
          for (const track of stream.getTracks()) track.stop()
          return null
        }
        media = stream
        for (const track of stream.getAudioTracks()) track.enabled = !muted
        return stream
      })
    return mediaHeld
  }

  // The control vocabulary is the wire's ONE statement — both this
  // client and the server bridge read StreamControlFrame; a spelling
  // restated per side was silent drift waiting.
  const sendSignal = (method: string, params?: unknown): void => {
    const frame: StreamControlFrame = { type: "signal", method, ...(params === undefined ? {} : { params: params as JsonValue }) }
    if (ws !== null && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame))
  }
  const openPeer = async (stream: MediaStream | null): Promise<void> => {
    if (pc !== null) return
    pc = new RTCPeerConnection({ iceServers: [{ urls: DEFAULT_STUN_URL }] })
    if (stream !== null) for (const track of stream.getAudioTracks()) pc.addTrack(track, stream)
    pc.ontrack = (event) => {
      const doc = (globalThis as { document?: Document }).document
      if (doc === undefined) return
      remoteAudio ??= doc.createElement("audio")
      remoteAudio.autoplay = true
      remoteAudio.srcObject = event.streams[0] ?? new MediaStream([event.track])
      void remoteAudio.play().catch(() => undefined) // the attach gesture already unlocked audio
    }
    pc.onicecandidate = (event) => {
      if (event.candidate !== null) sendSignal(STREAM_SIGNAL_ICE, { candidate: event.candidate.toJSON() })
    }
    pc.onconnectionstatechange = () => {
      if (pc?.connectionState === "connected" && status === "connecting") {
        status = "live"
        since = Date.now()
        tell()
      } else if (pc?.connectionState === "failed" || pc?.connectionState === "closed") ended("peer-lost")
    }
    const offer = await pc.createOffer({ offerToReceiveAudio: true })
    await pc.setLocalDescription(offer)
    sendSignal(STREAM_SIGNAL_OFFER, { sdp: offer.sdp })
  }
  const onSignal = async (method: string, params?: { sdp?: string; candidate?: RTCIceCandidateInit }): Promise<void> => {
    if (pc === null) return
    // Server ICE routinely beats the answer — addIceCandidate before
    // setRemoteDescription throws, so buffer then flush (the proven
    // gotcha of the prior renderings).
    if (method === STREAM_SIGNAL_ANSWER && params?.sdp !== undefined) {
      // A refused answer ENDS the exchange — teardown nulls pc, so the
      // flush below must never run on the dead call (an inline .catch
      // without a return once let remoteSet lie and the flush throw).
      try {
        await pc.setRemoteDescription({ type: "answer", sdp: params.sdp })
      } catch {
        ended("peer-refused")
        return
      }
      remoteSet = true
      for (const held of pendingIce.splice(0)) await pc.addIceCandidate(held).catch(() => undefined)
      return
    }
    if (method === STREAM_SIGNAL_ICE && params?.candidate !== undefined) {
      if (remoteSet) await pc.addIceCandidate(params.candidate).catch(() => undefined)
      else pendingIce.push(params.candidate)
    }
  }

  const socket = new WebSocket(url.replace(/^http/, "ws"))
  ws = socket
  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string") return // media rides the peer; a stray binary frame is inert
    let msg: { type?: string; method?: string; params?: { sdp?: string; candidate?: RTCIceCandidateInit } }
    try {
      msg = JSON.parse(event.data)
    } catch {
      return
    }
    if (msg.type === "signal" && typeof msg.method === "string") {
      void onSignal(msg.method, msg.params)
      return
    }
    if (msg.type === "ready") {
      // The door stands; the peer leg opens — with the microphone when
      // granted, receive-only when denied (a dead mic is a stated
      // fact, never an ending).
      void openCapture()
        .then(async (stream) => {
          if (stream !== null) mic = true
          await openPeer(stream)
          tell()
        })
        .catch(() => {
          mic = false
          void openPeer(null)
            .then(tell)
            .catch(() => ended("no-peer"))
        })
      return
    }
    if (msg.type === "end") ended("ended")
    // `cut` needs no client act: the server's pacer already dropped
    // the item's unplayed tail before it could reach the track.
  })
  socket.addEventListener("close", () => ended(cause ?? "detached"))
  socket.addEventListener("error", () => ended(cause ?? "unreachable"))
  // The capture starts opening now, beside the socket and the vendor leg.
  void openCapture().catch(() => {})

  tell()
  return {
    view,
    mute(next?: boolean) {
      muted = next ?? !muted
      for (const track of media?.getAudioTracks() ?? []) track.enabled = !muted
      tell()
    },
    detach() {
      try {
        socket.close()
      } catch {}
      ended(cause ?? "detached")
    },
  }
}
