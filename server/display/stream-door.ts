import type { IncomingMessage } from "node:http"
import type { Duplex } from "node:stream"
import type { StreamRegister } from "../../machine/display/stream.ts"
import { acceptWebSocket } from "../ws.ts"
import { rtcBridge } from "./rtc.ts"

/**
 * The stream door (docs/LIVE.md) — one WebSocket at `/stream/<token>`,
 * carrying CONTROL alone: the owner's lifecycle JSON out
 * (`{"type":"ready",...}`, `{"type":"cut"}`, `{"type":"end"}`) and
 * blind WebRTC signaling both ways (`{"type":"signal",...}`). THE
 * MEDIA RIDES THE PEER — native Opus, the far end's own echo
 * canceller (which KNOWS the played audio, so open speakers stop
 * echoing into the machine), jitter-buffered playout. Bytes never
 * touch the record; nothing here commits. An unknown token closes the
 * socket whole — a capability opens its side or nothing.
 */

/** One control message is small; a runaway peer is not. */
const STREAM_MESSAGE_BYTES = 64 * 1024

/** The one entry for every /stream/ upgrade — the socket is TAKEN
 * whatever the path: accepted, refused, or destroyed; nothing is left
 * to a caller to hang. */
export const handleStreamUpgrade = (streams: StreamRegister, req: IncomingMessage, socket: Duplex, url: URL): void => {
  const token = url.pathname.slice("/stream/".length)
  const session = token.includes("/") ? undefined : streams.clientSession(token)
  if (session === undefined) {
    socket.destroy()
    return
  }
  const ws = acceptWebSocket(req, socket, STREAM_MESSAGE_BYTES)
  if (ws === undefined) return
  const bridge = rtcBridge(session, { send: (message) => ws.send(Buffer.from(JSON.stringify(message)), false) })
  // The door's death closes BOTH legs: the peer AND the socket — a
  // close that stopped at the peer once left the far client waiting on
  // a socket nobody would ever finish. The bridge DIES EMPTY: its
  // close resolves once the paced tail has left, so the socket falls
  // only after the record's last words were actually heard.
  const detach = session.attachClient({
    ...bridge.sink,
    close: (code, reason) => {
      void bridge.close().then(() => ws.close(code, reason))
    },
  })
  if (detach === undefined) {
    void bridge.close()
    return // the session already ended, closed stating it
  }
  ws.onMessage((message) => {
    if (message.binary) return // media rides the peer; a stray binary frame is inert
    try {
      const held = JSON.parse(Buffer.from(message.data).toString("utf8")) as { type?: string; method?: string; params?: unknown }
      if (held.type === "signal" && typeof held.method === "string") bridge.signal(held.method, (held.params ?? null) as never)
    } catch {
      /* a malformed control frame is nobody's */
    }
  })
  ws.onClose(() => {
    detach()
    void bridge.close() // the client left — the tail drains to a bound and the peer folds
  })
}
