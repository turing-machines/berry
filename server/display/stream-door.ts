import type { IncomingMessage } from "node:http"
import type { Duplex } from "node:stream"
import type { StreamRegister } from "../../machine/display/stream.ts"
import { acceptWebSocket } from "../ws.ts"

/**
 * The stream door (docs/LIVE.md) — pure transport over the
 * StreamRegister, one WebSocket at `/stream/<token>`. The wire
 * carries only what the record cannot: bytes and time.
 *
 *  - client → machine: binary frames are input-stream bytes,
 *    verbatim; text frames are ignored whole (a total reader — no
 *    application verb rides this wire).
 *  - machine → client: binary frames are output chunks,
 *    `[1 byte item length][item utf8][bytes]`; text frames are the
 *    owner's lifecycle JSON — `{"type":"ready",...}`,
 *    `{"type":"cut","item"}`, `{"type":"end"}`.
 *
 * Bytes never touch the record; nothing here commits. An unknown
 * token closes the socket whole — a capability opens its side or
 * nothing.
 */

/** One input message is small; a runaway peer is not. */
const STREAM_MESSAGE_BYTES = 1024 * 1024

/** The one entry for every /stream/ upgrade. Returns true when the
 * socket was taken; false leaves it to the caller. */
export const handleStreamUpgrade = (streams: StreamRegister, req: IncomingMessage, socket: Duplex, url: URL): boolean => {
  const token = url.pathname.slice("/stream/".length)
  if (token.includes("/")) return false
  const session = streams.clientSession(token)
  if (session === undefined) {
    socket.destroy()
    return true
  }
  const ws = acceptWebSocket(req, socket, STREAM_MESSAGE_BYTES)
  if (ws === undefined) return true
  const detach = session.attachClient({
    chunk: (bytes) => ws.send(bytes, true),
    control: (event, data) => ws.send(Buffer.from(JSON.stringify({ type: event, ...(typeof data === "object" && data !== null && !Array.isArray(data) ? data : {}) })), false),
    close: (code, reason) => ws.close(code, reason),
  })
  if (detach === undefined) return true // the session already ended, closed stating it
  ws.onMessage((message) => {
    if (message.binary) session.fromClient(message.data)
  })
  ws.onClose(detach)
  return true
}
