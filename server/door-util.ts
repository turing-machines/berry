import type { IncomingMessage, ServerResponse } from "node:http"
import type { JsonValue } from "../core/json.ts"

/**
 * The door idioms — one home (§23.3: every server module is
 * transport). Three doors had grown three private copies of the same
 * three gestures; a restated idiom is a truth on a drift timer.
 *
 *  - `json`: the one JSON answer.
 *  - `readJson`: a bounded, charitable body read — over-cap or
 *    malformed resolves undefined; the DOOR decides the refusal (the
 *    fault-shaped reader with caps-and-hints in http.ts is a
 *    DIFFERENT law and lawfully stays there).
 *  - `sse`: an event stream that BREATHES — idle-body timeouts
 *    (undici's default killed a live composition mid-session) and
 *    middleboxes reap silent connections, so a comment heartbeat
 *    rides every stream; a stalled consumer is skipped, never
 *    buffered unbounded.
 */

/** The ONE JSON answerer — every door imports it (http.ts re-exports
 * for the outward listener). Two copies once stood and their headers
 * had already diverged: one stated the charset, one left the reader
 * to guess. UTF-8 is the machine's byte plane throughout (§2). */
export const json = (res: ServerResponse, status: number, body: JsonValue): void => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" })
  res.end(JSON.stringify(body))
}

export const readJson = (req: IncomingMessage, limit: number): Promise<JsonValue | undefined> =>
  new Promise((resolve) => {
    let text = ""
    let bytes = 0
    req.on("data", (chunk: Buffer) => {
      bytes += chunk.byteLength
      if (bytes > limit) {
        resolve(undefined)
        req.destroy()
        return
      }
      text += chunk.toString("utf8")
    })
    req.once("end", () => {
      try {
        resolve(JSON.parse(text === "" ? "{}" : text) as JsonValue)
      } catch {
        resolve(undefined)
      }
    })
    req.once("error", () => resolve(undefined))
  })

export const SSE_HEARTBEAT_MS = 15_000

export type SseSink = (event: string, data: JsonValue) => void

export const sse = (req: IncomingMessage, res: ServerResponse, attach: (sink: SseSink) => () => void): void => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" })
  const sink: SseSink = (event, data) => {
    if (event === "end") {
      // §12.16: the end is STATED before the stream closes — a close
      // without the event is indistinguishable from a network drop, so
      // the viewer would show "disconnected" where the law says the
      // audience learns the end.
      if (!res.writableEnded) res.end(`event: end\ndata: ${JSON.stringify(data)}\n\n`)
      return
    }
    // Droppable-by-nature streams skip a stalled consumer instead of
    // growing the write buffer without bound (latest-wins).
    if (!res.writableNeedDrain) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }
  const heartbeat = setInterval(() => {
    if (!res.writableEnded && !res.writableNeedDrain) res.write(`: hb\n\n`)
  }, SSE_HEARTBEAT_MS)
  heartbeat.unref()
  const detach = attach(sink)
  req.once("close", () => {
    clearInterval(heartbeat)
    detach()
  })
}
