import * as werift from "werift"
import OpusScript from "opusscript"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import type { Log } from "../../ports/log.ts"
import { SILENT } from "../../ports/log.ts"
import type { StreamSession } from "../../machine/display/stream.ts"
import { unframeOf } from "../../machine/display/stream.ts"
// The control vocabulary is the wire's ONE statement (StreamControlFrame)
// — this bridge and the glass client read the same spellings.
import { DEFAULT_STUN_URL, STREAM_SIGNAL_ANSWER, STREAM_SIGNAL_ICE, STREAM_SIGNAL_OFFER } from "../wire.ts"
import { Pacer } from "./pace.ts"
import { resamplePcm16 } from "./resample.ts"

/**
 * The WebRTC transport of the STREAM DOOR (docs/LIVE.md) — an
 * AGNOSTIC media bridge, not a call: it moves the door's items over a
 * real-time peer exactly as the WS transport moves them over a socket.
 * Whatever the shell builds on the door (a call, a listener, an
 * application's own audio) rides unchanged; a later video/data lane
 * extends THIS seam, never a second door.
 *
 * Distilled from two battle-tested renderings (berry-old-2 WeriftPeer,
 * ratchet-machine media-werift) — the laws they agree on:
 *  - SIGNALING IS TRANSPORT-OPAQUE: {method,params} relayed BLIND both
 *    ways over the door's own WebSocket; SDP/ICE/DTLS live wholly
 *    here, nothing above parses a byte of them.
 *  - ORDER MATTERS: the remote OFFER first (werift builds the
 *    transceiver from the peer's sendrecv m-line), THEN our outbound
 *    track — reversed, the answer is send-only and the input stream
 *    never arrives. A renegotiation offer reuses the track.
 *  - The FULL RTCIceCandidateInit rides out — a bare string is
 *    rejected by a browser's addIceCandidate.
 *  - 48 kHz PCM16 mono at this seam (WebRTC-native); Opus at payload
 *    type 111 (what browsers offer — outbound must match or the peer
 *    ignores it); the door's own rates bridge by resampling.
 *  - THE PACER owns the outbound timeline (pace.ts): a standing line
 *    is a continuous stream — silence is data, the far end's jitter
 *    buffer never re-acquires; `cut` drops an item's unplayed tail.
 *  - A malformed inbound RTP frame is dropped, never a throw into the
 *    receive loop.
 */

// Structural shapes over the vendor lib — werift's exact types cannot
// drift this transport.
type RtpPacket = { payload: Buffer }
type Track = { kind: string; onReceiveRtp: { subscribe(cb: (rtp: RtpPacket) => void): void }; writeRtp(pkt: unknown): void }
type Pc = {
  onTrack: { subscribe(cb: (track: Track) => void): void }
  onIceCandidate: { subscribe(cb: (c: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null }) => void): void }
  iceConnectionStateChange: { subscribe(cb: (s: string) => void): void }
  setRemoteDescription(d: { type: string; sdp: string }): Promise<void>
  setLocalDescription(d?: unknown): Promise<void>
  createAnswer(): Promise<{ sdp: string }>
  addIceCandidate(c: unknown): Promise<void>
  addTrack(track: Track): unknown
  close(): void
}
type Codec = { encode(pcm: Buffer, frameSize: number): Buffer; decode(opus: Buffer): Buffer }
type Werift = {
  RTCPeerConnection: new (cfg: { iceServers: unknown }) => Pc
  MediaStreamTrack: new (cfg: { kind: string }) => Track
  RtpPacket: new (header: unknown, payload: Buffer) => unknown
  RtpHeader: new (fields: Record<string, unknown>) => unknown
}
const W = werift as unknown as Werift

const PEER_RATE = 48000 // WebRTC-native, both directions at this seam
const FRAME_MS = 20
// The Opus frame DERIVES from the pace and the rate — a FRAME_MS
// change must move the encode size with it, or Opus frames desync
// from pacer frames.
const FRAME = (PEER_RATE * FRAME_MS) / 1000
const PAYLOAD_TYPE = 111

export type RtcBridgeParts = Readonly<{
  /** One JSON text frame to the far peer over the door's own
   * WebSocket — lifecycle (`{"type":"ready"...}`) and blind signaling
   * (`{"type":"signal","method","params"}`) alike. */
  send: (message: JsonValue) => void
  iceServers?: readonly { urls: string; username?: string; credential?: string }[]
  log?: Log
}>

export type RtcBridge = Readonly<{
  /** Blind signaling IN from the far peer (offer/ice). */
  signal: (method: string, params: JsonValue) => void
  /** The door-facing sink half: chunk/control/close — hand to
   * `session.attachClient`. Rates learn from the owner's own `ready`. */
  sink: Parameters<StreamSession["attachClient"]>[0]
  /** THE DOOR DIES EMPTY: closing stops intake and resolves once
   * every accepted frame has left on RTP (bounded), plus the far
   * end's playout linger — so the record's last words are HEARD, not
   * amputated by the head's own close racing the speaker. */
  close: () => Promise<void>
}>

// The dying door's bounds: the drain wall caps how long a tail may
// keep the peer alive; the linger covers the far jitter buffer's
// playout after the last frame leaves.
const DRAIN_WALL_MS = 10_000
const LINGER_MS = 250

/** The outbound track's RTP source id. One bridge is one RTP session
 * (its own peer connection), so a constant serves every bridge and
 * RFC 3550 uniqueness holds within each session by construction — the
 * module-level mint that once stood here was shared mutable state
 * outside every §20 owner, invisible to the ownership witness, bought
 * for a cross-session uniqueness no law required. */
const OUTBOUND_SSRC = 1001

/** One peer bridging one door session. The door stays the SSOT: this
 * transport only carries its items — [len][item][bytes] frames unpack
 * here, input audio pours into `fromClient` at the owner's stated
 * input rate. */
export const rtcBridge = (session: StreamSession, parts: RtcBridgeParts): RtcBridge => {
  const log = parts.log ?? SILENT
  const codec = new OpusScript(PEER_RATE, 1, 2049) as unknown as Codec // 2049 = OPUS_APPLICATION_AUDIO, mono
  const pacer = new Pacer({ rate: PEER_RATE, frameMs: FRAME_MS })
  const ssrc = OUTBOUND_SSRC
  let closed = false // intake stopped — the accepted tail still drains
  let dead = false // the peer is down; nothing moves again
  let dying: Promise<void> | undefined
  let outbound: Track | undefined
  let tick: ReturnType<typeof setInterval> | undefined
  // The owner's stated physics — learned from its own `ready`; until
  // then the door's chunks pass through unresampled at peer rate.
  let inputRate = PEER_RATE
  let outputRate = PEER_RATE

  const signalOut = (method: string, params?: JsonValue): void => parts.send({ type: "signal", method, ...(params === undefined ? {} : { params }) })
  const pc = new W.RTCPeerConnection({ iceServers: [...(parts.iceServers ?? [{ urls: DEFAULT_STUN_URL }])] })
  pc.onIceCandidate.subscribe((c) => signalOut(STREAM_SIGNAL_ICE, { candidate: { candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex } }))
  pc.iceConnectionStateChange.subscribe((s) => {
    if (s === "connected" || s === "completed") {
      signalOut("connected")
      // THE LINE CARRIES THE MOMENT IT CONNECTS: the clock is the
      // connection's, not the first utterance's — the far end's jitter
      // buffer is warm before the first word.
      start()
    }
  })
  pc.onTrack.subscribe((track) => {
    if (track.kind !== "audio") return
    track.onReceiveRtp.subscribe((rtp) => {
      try {
        const pcm = new Uint8Array(codec.decode(rtp.payload))
        session.fromClient(resamplePcm16(pcm, PEER_RATE, inputRate))
      } catch {
        /* a malformed RTP frame is dropped, never a throw into the receive loop */
      }
    })
  })

  const acceptOffer = async (sdp: string): Promise<string> => {
    await pc.setRemoteDescription({ type: "offer", sdp })
    if (outbound === undefined) {
      outbound = new W.MediaStreamTrack({ kind: "audio" })
      pc.addTrack(outbound)
    }
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    return answer.sdp
  }

  const start = (): void => {
    if (tick !== undefined || dead) return
    tick = setInterval(drain, FRAME_MS / 2) // half a frame per tick: the kernel decides what is DUE by the wall clock
    tick.unref?.()
  }
  const drain = (): void => {
    if (outbound === undefined || dead) return
    for (const frame of pacer.frames(Date.now())) {
      let opus: Buffer
      try {
        opus = codec.encode(Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength), FRAME)
      } catch {
        continue // a bad frame is dropped; the RTP sequence tolerates the hole
      }
      const header = new W.RtpHeader({ sequenceNumber: frame.seq, timestamp: frame.ts, payloadType: PAYLOAD_TYPE, ssrc, marker: frame.marker })
      try {
        outbound.writeRtp(new W.RtpPacket(header, opus))
      } catch {
        /* a not-yet-connected wire drops the frame; the pacer's count stands honest */
      }
    }
  }

  const wait = (ms: number): Promise<void> =>
    new Promise((tickle) => {
      const timer = setTimeout(tickle, ms)
      timer.unref?.()
    })
  const close = (): Promise<void> => {
    dying ??= (async () => {
      closed = true // no new chunks; the pacer's accepted tail is the debt
      if (tick !== undefined && pacer.held > 0) {
        const deadline = Date.now() + DRAIN_WALL_MS
        while (pacer.held > 0 && Date.now() < deadline) await wait(FRAME_MS)
        await wait(LINGER_MS) // the far jitter buffer plays the last frames out
      }
      dead = true
      if (tick !== undefined) clearInterval(tick)
      try {
        pc.close()
      } catch {
        /* already down */
      }
    })()
    return dying
  }

  return {
    signal: (method, params) => {
      if (dead) return // a dying door still signals — ICE may finish carrying the tail
      if (method === STREAM_SIGNAL_OFFER && isJsonObject(params) && typeof params["sdp"] === "string") {
        void acceptOffer(params["sdp"])
          .then((answer) => signalOut(STREAM_SIGNAL_ANSWER, { sdp: answer }))
          .catch((error) => log.warn("rtc offer refused", { error: String(error) }))
        return
      }
      if (method === STREAM_SIGNAL_ICE && isJsonObject(params)) {
        void pc.addIceCandidate(params["candidate"]).catch(() => undefined) // a stale/duplicate candidate
        return
      }
      // unknown methods are ignored — forward-compatible signaling
    },
    sink: {
      chunk: (framed) => {
        if (closed) return // a dying door accepts nothing new
        // The door's frame decodes through the ONE codec beside its
        // encoder (machine/display/stream.ts) — a hand-decode here was
        // one spelling change away from silent desync.
        const { item, bytes: pcm } = unframeOf(framed)
        pacer.push(item, resamplePcm16(pcm, outputRate, PEER_RATE), Date.now())
        start()
      },
      control: (event, data) => {
        if (event === "ready" && isJsonObject(data) && isJsonObject(data["rate"])) {
          const rate = data["rate"]
          if (typeof rate["input"] === "number") inputRate = rate["input"]
          if (typeof rate["output"] === "number") outputRate = rate["output"]
        }
        if (event === "cut" && isJsonObject(data) && typeof data["item"] === "string") pacer.cut(data["item"])
        const held = isJsonObject(data) ? data : {}
        if (event === "end") {
          // The end is SAID only once it is TRUE: the client tears its
          // playback down on this word, so it follows the drained tail
          // — sys_close and a hang-up ride this same road.
          void close().then(() => parts.send({ type: "end", ...held }))
          return
        }
        // Lifecycle rides the wire verbatim; `ready` additionally
        // NAMES this transport, so the client opens its peer leg.
        parts.send({ type: event, ...held, ...(event === "ready" ? { transport: "webrtc" } : {}) })
      },
      close: (_code, _reason) => void close(),
    },
    close,
  }
}
