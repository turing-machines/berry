import type { IncomingMessage, ServerResponse } from "node:http"
import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import type { CastRegister, CastSession } from "../../machine/display/cast.ts"
import { castPage } from "./cast-page.ts"
import { json, readJson, sse } from "../door-util.ts"

/**
 * The cast door (§12) — pure transport over the CastRegister. Two
 * audiences, told apart by which capability their token opens: the
 * VIEW token (held by the live registry, embedded by the client)
 * reaches the viewer page, the frame stream and the human's
 * input/focus/ack/geometry; the FEED token (declared by the program,
 * redacted from the record) reaches frame intake, the event stream
 * and the guard verdicts. Frames and input cross here and never touch
 * the record.
 */

// A frame is one encoded image as base64 — bounded generously; the
// register discards what geometry refuses either way.
const FRAME_BODY_BYTES = 8 * 1024 * 1024
const SMALL_BODY_BYTES = 64 * 1024

const viewRoutes = async (session: CastSession, route: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
  if (req.method === "GET" && route === "") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
    res.end(castPage(session.title))
    return
  }
  if (req.method === "GET" && route === "stream") {
    sse(req, res, (sink) => session.attachViewer(sink))
    return
  }
  if (req.method !== "POST") {
    json(res, 405, { fault: { code: "method_not_allowed", detail: { expected: "POST" } } })
    return
  }
  const body = await readJson(req, SMALL_BODY_BYTES)
  if (body === undefined) {
    json(res, 400, { fault: { code: "body_invalid", detail: { expected: "well-formed JSON" } } })
    return
  }
  if (route === "input") {
    const answer = session.input(body)
    json(res, answer.status, answer.body)
    return
  }
  if (route === "focus") {
    // §12.11: this route carries PRESENCE only — a focused page's
    // heartbeat renews a claim real input created (POST input claims);
    // it can never create one.
    json(res, 200, session.userFocus(isJsonObject(body) && body["present"] === true ? "present" : "release"))
    return
  }
  if (route === "ack") {
    session.ack(isJsonObject(body) ? Number(body["seq"]) : Number.NaN)
    json(res, 200, {})
    return
  }
  if (route === "geometry") {
    const ok = isJsonObject(body) && session.setGeometry(Math.floor(Number(body["width"])), Math.floor(Number(body["height"])))
    if (ok) json(res, 200, {})
    else json(res, 400, { fault: { code: "geometry_invalid", detail: { expected: "integers within 1..4096" } } })
    return
  }
  json(res, 404, { fault: { code: "route_unknown", detail: { expected: "a declared cast route" } } })
}

const feedRoutes = async (session: CastSession, route: string, req: IncomingMessage, res: ServerResponse): Promise<void> => {
  if (req.method === "GET" && route === "events") {
    sse(req, res, (sink) => session.attachFeeder(sink))
    return
  }
  if (req.method !== "POST") {
    json(res, 405, { fault: { code: "method_not_allowed", detail: { expected: "POST" } } })
    return
  }
  if (route === "frame") {
    const body = await readJson(req, FRAME_BODY_BYTES)
    if (!isJsonObject(body) || typeof body["data"] !== "string" || !Number.isSafeInteger(body["width"]) || !Number.isSafeInteger(body["height"])) {
      json(res, 400, { fault: { code: "frame_invalid", detail: { expected: "{ data: base64 string, width, height, mediaType? (image/*, default image/jpeg) }" } } })
      return
    }
    // Encoding is the feeder's: any image/* renders as itself.
    const mediaType = typeof body["mediaType"] === "string" && /^image\/[a-z0-9.+-]{1,32}$/i.test(body["mediaType"]) ? body["mediaType"] : undefined
    json(res, 200, session.pushFrame(body["data"], body["width"] as number, body["height"] as number, mediaType) as unknown as JsonValue)
    return
  }
  if (route === "guard") {
    const body = await readJson(req, SMALL_BODY_BYTES)
    if (body === undefined) {
      json(res, 400, { fault: { code: "body_invalid", detail: { expected: "well-formed JSON" } } })
      return
    }
    json(res, 200, await session.guard(isJsonObject(body) ? (body["phase"] as JsonValue) : null))
    return
  }
  json(res, 404, { fault: { code: "route_unknown", detail: { expected: "a declared cast route" } } })
}

/** The one entry the composed door delegates to for every /cast/
 * path. Unknown tokens answer 404 whole — a capability either opens
 * its side or nothing. */
export const handleCast = async (casts: CastRegister, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
  const rest = url.pathname.slice("/cast/".length)
  const slash = rest.indexOf("/")
  const token = slash < 0 ? rest : rest.slice(0, slash)
  const route = slash < 0 ? "" : rest.slice(slash + 1)
  const view = casts.viewSession(token)
  if (view !== undefined) {
    await viewRoutes(view, route, req, res)
    return
  }
  const feed = casts.feedSession(token)
  if (feed !== undefined) {
    await feedRoutes(feed, route, req, res)
    return
  }
  json(res, 404, { fault: { code: "cast_unknown", detail: { expected: "a live cast token" } } })
}
