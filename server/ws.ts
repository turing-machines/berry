import type { IncomingMessage } from "node:http"
import type { Duplex } from "node:stream"
import { WebSocketServer } from "ws"
import type { WebSocket } from "ws"

/**
 * The WebSocket SERVER seam for the machine doors that carry live
 * bidirectional wires (§12 attach, the /events notice wire) — ONE
 * narrow surface (`acceptWebSocket` → `WsConnection`) over the
 * battle-tested `ws` package. The protocol itself is BOUGHT at the
 * market's convergence seam, never hand-rolled: an earlier rendering
 * implemented RFC 6455 by hand, and the composition law is the other
 * way around — only core stays dependency-free; everything above it
 * prefers a vendor library proven in production. The laws this seam
 * still OWNS (the library has no opinion on them):
 *
 *  - one reassembled message is capped — overflow closes 1009,
 *    stated, never a silent truncation (`maxPayload`);
 *  - no extensions are negotiated (permessage-deflate off), so a
 *    relay frame crosses byte-for-byte;
 *  - a peer that stops reading is SEVERED, never buffered unbounded —
 *    the same law as every machine egress (the backpressure cap).
 */

/** A consumer this far behind is not reading — severed, not buffered. */
const BACKPRESSURE_CAP = 32 * 1024 * 1024

export type WsMessage = Readonly<{ binary: boolean; data: Uint8Array }>

export type WsConnection = Readonly<{
  send: (data: Uint8Array, binary: boolean) => void
  close: (code: number, reason: string) => void
  onMessage: (handler: (message: WsMessage) => void) => void
  onClose: (handler: () => void) => void
}>

/** True when the request asks for a WebSocket upgrade at all. */
export const isWebSocketRequest = (req: IncomingMessage): boolean => (req.headers.upgrade ?? "").toLowerCase() === "websocket"

/** One server per message cap — `ws` fixes maxPayload at construction;
 * the doors use a handful of caps, so the cache stays a handful. */
const servers = new Map<number, WebSocketServer>()

const serverFor = (maxMessageBytes: number): WebSocketServer => {
  const held = servers.get(maxMessageBytes)
  if (held !== undefined) return held
  const server = new WebSocketServer({ noServer: true, maxPayload: maxMessageBytes, perMessageDeflate: false })
  servers.set(maxMessageBytes, server)
  return server
}

const REASON_CAP_BYTES = 123

const truncateReason = (reason: string): string => {
  if (Buffer.byteLength(reason, "utf8") <= REASON_CAP_BYTES) return reason
  // The ellipsis itself is 3 UTF-8 bytes — budgeted, or the "trimmed"
  // frame runs 124-125 bytes and the peer tears the wire as a
  // protocol error (measured live: 1006 where 4404 was meant).
  const bytes = Buffer.from(reason, "utf8").subarray(0, REASON_CAP_BYTES - 3)
  return `${bytes.toString("utf8").replace(/�+$/, "")}…`
}

const wrap = (socket: WebSocket): WsConnection => ({
  send: (data, binary) => {
    if (socket.readyState !== socket.OPEN) return
    // The backpressure law is this seam's own: a peer that stops
    // reading is severed, never buffered unbounded.
    if (socket.bufferedAmount > BACKPRESSURE_CAP) {
      socket.terminate()
      return
    }
    socket.send(data, { binary })
  },
  close: (code, reason) => {
    try {
      // RFC 6455 caps a close reason at 123 bytes (control frame limit)
      // — the library enforces what the hand-rolled server silently
      // violated; the seam truncates on a UTF-8 boundary so a stated
      // refusal still states itself.
      socket.close(code, truncateReason(reason))
    } catch {
      socket.terminate()
    }
  },
  onMessage: (handler) => {
    socket.on("message", (payload: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      const bytes = Array.isArray(payload) ? Buffer.concat(payload) : Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
      handler({ binary: isBinary, data: bytes })
    })
  },
  onClose: (handler) => {
    socket.once("close", () => handler())
  },
})

/**
 * Completes the upgrade handshake and returns the live connection, or
 * refuses the socket whole when the request is not a well-formed
 * WebSocket ask. `maxMessageBytes` caps one reassembled message —
 * overflow closes 1009 (message too big), stated, never a silent
 * truncation.
 */
export const acceptWebSocket = (req: IncomingMessage, socket: Duplex, maxMessageBytes: number): WsConnection | undefined => {
  const key = req.headers["sec-websocket-key"]
  if (!isWebSocketRequest(req) || typeof key !== "string" || key === "") {
    socket.destroy()
    return undefined
  }
  let accepted: WsConnection | undefined
  try {
    // `ws` completes a valid handshake synchronously; an invalid ask is
    // answered and destroyed by the library, and the callback never
    // fires — the undefined return states the refusal to the door.
    serverFor(maxMessageBytes).handleUpgrade(req, socket as Parameters<WebSocketServer["handleUpgrade"]>[1], Buffer.alloc(0), (client) => {
      accepted = wrap(client)
    })
  } catch {
    socket.destroy()
    return undefined
  }
  return accepted
}
