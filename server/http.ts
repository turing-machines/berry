import { createServer } from "node:http"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { asFault, fault, isFault, jsonOf } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import { readBlockId as readBlockIdOf, utf8Strict } from "../core/codec.ts"
import { documentFace, escapeHtml, EXECUTABLE_WALL, executableType, htmlDocumentOf, injectPrelude, messageParts, provenanceName, recordFace, shortId, wordsOf } from "./display/face.ts"
import { decodeBlobRecord } from "../core/blob.ts"
import { decodeBundle, encodeBundle, measureBundle } from "../core/bundle.ts"
import type { Block } from "../core/block.ts"
import { BLOB_TYPE, blockEnvelope, MESSAGE_TYPE } from "../core/block.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import type { HeadName } from "../core/names.ts"
import { headNameFrom, ROOT_HEAD } from "../core/names.ts"
import { classifyKey, decodeToolDescriptor, foldMap, inCanonicalKeyOrder, readStoredJson } from "../core/store.ts"
import { decodeTree } from "../core/tree.ts"
import { foldRecordUsage, foldTrajectoryUsage } from "../core/usage.ts"
import { foldWindow, windowBoundaryOf } from "../core/window.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { Meter } from "../ports/meter.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Log } from "../ports/log.ts"
import { SILENT } from "../ports/log.ts"
import type { Machine } from "../machine/machine.ts"
import type { CastRegister } from "../machine/display/cast.ts"
import type { StreamRegister } from "../machine/display/stream.ts"
import type { AttachRegister } from "../machine/display/attach.ts"
import { handleCast } from "./display/cast-door.ts"
import { handleAttach, handleAttachUpgrade } from "./display/attach-door.ts"
import { handleStreamUpgrade } from "./display/stream-door.ts"
import { acceptWebSocket } from "./ws.ts"
import { json } from "./door-util.ts"
import { EVENTS_KINDS_PARAM, NOTICE_BEAT_MS, textualMediaType } from "./wire.ts"
import type { Activity, AnnounceInput, BlockView, CloseAnswer, ClosureAnswer, ClosureMeasure, GraphBlockView, GraphPage, HeadEntry, HeadsPage, InterruptAnswer, ModelCardView, ModelSelectAnswer, ModelsPage, Notice, ProcessesPage, RecordPage, RunAnswer, SendAnswer, StandingPage, StandingRole, MapPage, UploadAnswer, UsagePage } from "./wire.ts"

/**
 * The HTTP surface — transport only (§11.14): parse bytes and JSON, call
 * Machine's ingress and reads, map faults to statuses. External ingress
 * enqueues through Machine and synthesizes no call for a send (§7.2 —
 * the deterministic door gestures leave their own machine-authored
 * footprints); no store
 * commit happens here — machine/ingress.ts owns the landing. Reads serve
 * committed records and the observation channel; byte egress is
 * Machine's one read-only outward door (§10.6) — addressed blocks, blob
 * bytes and closure bundles, no writes, no authority.
 */
export type HttpDeps = Readonly<{
  records: RecordStore
  blobs: BlobStore
  machine: Machine
  port: number
  /** §10.20: the composition meter behind GET /usage; absent, the door
   * serves the record folds alone with `meter: null`. */
  meter?: Meter
  /** Browser origins granted beside the loopback ones; the door refuses
   * every other cross-origin page whole — reads and writes alike. */
  allowedOrigins?: readonly string[]
  /** §18.3: the `server.http` channel — method, path, status, ms;
   * unwired says nothing. */
  log?: Log
  /** §12.2: the document reading behind the markdown face — vendor
   * wire stops at adapters (§17.1), so composition hands it in; a door
   * composed without one still faces text readable. */
  markdown?: (text: string) => string
  /** §12: the cast register behind /cast/ — unwired, the door
   * answers 501 (the transport does not exist here, terminally) and
   * cast-road declarations refuse at admission. */
  casts?: CastRegister
  /** §12: the attach register behind /attach/ — the byte relay's
   * wires arrive as WebSocket upgrades, the guard as POST; unwired,
   * attach-road declarations refuse at admission. */
  attaches?: AttachRegister
  /** docs/LIVE.md: the stream register behind /stream/ — one
   * WebSocket per live head's client wire; unwired, the door refuses
   * whole. */
  streams?: StreamRegister
}>

/** §10.D3: the server binds loopback-only, and a browser page speaks
 * here only from a loopback origin or one composition granted — any
 * other page reads nothing and injects nothing. A request without an
 * Origin header is not a browser cross-origin context. The desktop
 * shell's own scheme (`berry://app`, clients/desktop) is granted
 * structurally: no WEB page can ever bear that origin — browsers
 * mint Origin themselves and nothing on the web serves from berry://
 * — so the grant admits exactly the shell's renderer and widens the
 * browser threat model by nothing. */
export const originAllowed = (origin: string | undefined, granted: readonly string[]): boolean => {
  if (origin === undefined) return true
  if (origin === "berry://app") return true
  try {
    const host = new URL(origin).hostname
    if (host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]") return true
  } catch {
    return false
  }
  return granted.includes(origin)
}

/** §5.9/§11.14: attachment byte ingress refuses an upload larger than
 * this rather than half-holds it — the cap is stated in the refusal. */
const BLOB_CAP = 128 * 1024 * 1024

/** §3.7: a download wears its name — RFC 5987 `filename*` carries the
 * UTF-8 name percent-encoded, an ASCII-only `filename` rides as the
 * fallback. writeHead throws on any non-Latin-1 header char and the
 * name is immutable provenance, so a raw header would leave the blob
 * unservable forever. */
const contentDisposition = (name: string): string => {
  const fallback = name.replace(/["\\\r\n]/g, "").replace(/[^\x20-\x7e]/g, "_")
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `inline; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

/** One answerer for every door — the home is door-util.ts; re-exported
 * so the outward listener (federation.ts) reads it from the surface it
 * mirrors. */
export { json } from "./door-util.ts"

/** §10.6: the ONE decider of a served content-type — a stored media
 * type leaves the door with its charset STATED when the type is
 * textual and carries none. The machine's byte plane is UTF-8
 * throughout (§2: canonical JSON, UTF-8 text), but a bare `text/plain`
 * makes the reader guess, and a live browser guessed latin-1 over a
 * UTF-8 prompt and rendered mojibake. A descriptor that declares its
 * own charset keeps its word — the door adds the missing fact, never
 * rewrites a stated one; binary types pass untouched. */

const servedContentType = (mediaType: string): string => {
  if (/;[^;]*charset=/i.test(mediaType)) return mediaType
  const bare = (mediaType.split(";")[0] ?? "").trim().toLowerCase()
  return textualMediaType(bare) ? `${mediaType}; charset=utf-8` : mediaType
}


/** §10.D4: every ingress door buffers under a stated cap — an uncapped
 * body is an out-of-memory lever; overflow answers 413 naming the cap. */
const JSON_BODY_CAP = 1024 * 1024


export type BodyCap = Readonly<{ bytes: number; code: string; hint: string }>

const BLOB_BODY: BodyCap = { bytes: BLOB_CAP, code: "blob_too_large", hint: "split the content, or move it as a closure of smaller blobs" }
export const BUNDLE_BODY: BodyCap = { bytes: BLOB_CAP, code: "bundle_too_large", hint: "the bundle exceeds the door's cap; export fewer roots per closure" }
const JSON_BODY: BodyCap = { bytes: JSON_BODY_CAP, code: "body_too_large", hint: "the JSON body exceeds the door's cap; move large content through POST /blob" }

export const readBytes = async (req: IncomingMessage, cap: BodyCap): Promise<Uint8Array> => {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    total += (chunk as Buffer).byteLength
    if (total > cap.bytes) throw fault(cap.code, { cap: cap.bytes, hint: cap.hint })
    chunks.push(chunk as Buffer)
  }
  return new Uint8Array(Buffer.concat(chunks))
}

const readBody = async (req: IncomingMessage): Promise<JsonValue> => {
  const text = Buffer.from(await readBytes(req, JSON_BODY)).toString("utf8")
  if (text.length === 0) return {}
  try {
    return JSON.parse(text) as JsonValue
  } catch {
    // the caller's defect, answered 400 through FAULT_STATUS — never a
    // thrown 500
    throw fault("body_invalid", { expected: "well-formed JSON", hint: "the body did not parse as JSON" })
  }
}

/** A fault the door can name answers its own status — the blanket 500
 * stays reserved for the machine's genuine defects. */
const FAULT_STATUS: Readonly<{ [code: string]: number }> = {
  body_invalid: 400,
  body_too_large: 413,
  [HEAD_UNKNOWN]: 404,
  [HEAD_CLOSED]: 409,
}

/** §10.D4: ONE status decider for every door's caught ingress fault —
 * an unknown head is 404 from every door it surfaces at, a closed
 * head 409, an unnamed code the caller's defect at 400; the blanket
 * 500 stays reserved for faults no door caught. Hardcoded per-door
 * statuses drifted: /close answered 400 for a ghost head while
 * /interrupt answered 404, and the witness pinned the lie. */
const answerFault = (res: ServerResponse, failure: Fault): void => {
  json(res, FAULT_STATUS[failure.code] ?? 400, { fault: jsonOf(failure) })
}

/** The one lenient digest reading (§2.5) widened to the web's nullable
 * query parameter — the codec's reader decides, this only spells null. */
const readBlockId = (text: string | null): BlockId | undefined => (text === null ? undefined : readBlockIdOf(text))

/** A malformed head name is the caller's defect, answered 400 with the
 * name grammar's own fault — never a thrown 500. */
/** §17 Priors at the door: an absent OR EMPTY `head` parameter reads
 * as the root head — the web's own prior spells "unset" as an empty
 * value, and a live page templated `?head=` from the taught
 * `?head=<name>` shape and watched every section die 400. */
const readHeadParam = (url: URL): Readonly<{ head: HeadName }> | Readonly<{ fault: JsonValue }> => {
  const raw = url.searchParams.get("head")
  return readHeadName(raw === null || raw === "" ? (ROOT_HEAD as string) : raw)
}

const readHeadName = (text: string): Readonly<{ head: HeadName }> | Readonly<{ fault: JsonValue }> => {
  try {
    return { head: headNameFrom(text) }
  } catch (error) {
    return { fault: jsonOf(asFault(error, "head_name_invalid")) }
  }
}

export const startHttp = async (deps: HttpDeps): Promise<Readonly<{ port: number; close: () => Promise<void> }>> => {
  const log = deps.log ?? SILENT
  const server: Server = createServer((req, res) => {
    const startedAt = Date.now()
    res.on("finish", () => {
      // Notice-driven clients re-read the doors on every notice —
      // read traffic is the diagnostic plane's debug, or a healthy
      // machine's log is an unreadable wall; writes and failures
      // stay info.
      const level = (req.method ?? "GET") === "GET" && res.statusCode < 400 ? "debug" : "info"
      log[level]("request", { method: req.method ?? "", path: (req.url ?? "/").split("?")[0], status: res.statusCode, ms: Date.now() - startedAt })
    })
    // The surface is cross-origin by construction (the app dev server
    // owns its own port), but only for pages of this host: the door
    // reflects an allowed origin and refuses the rest whole — CORS `*`
    // on an ingress door let any web page drive the machine.
    const origin = req.headers.origin
    const allowed = originAllowed(origin, deps.allowedOrigins ?? [])
    if (origin !== undefined && allowed) {
      res.setHeader("access-control-allow-origin", origin)
      res.setHeader("vary", "origin")
    }
    if (req.method === "OPTIONS") {
      res.writeHead(allowed ? 204 : 403, { "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type" })
      res.end()
      return
    }
    if (!allowed) {
      json(res, 403, {
        fault: {
          code: "origin_forbidden",
          detail: { origin: (origin ?? "").slice(0, 120), hint: "serve the page from this host, or grant the origin at composition" },
        },
      })
      return
    }
    void handle(deps, req, res).catch((error) => {
      const failure = asFault(error, "server_failed")
      // A fault after the headers left can only end the stream — a
      // second writeHead would throw inside this catch and take the
      // process with it instead of one response.
      if (res.headersSent) {
        res.end()
        return
      }
      json(res, FAULT_STATUS[failure.code] ?? 500, { fault: jsonOf(failure) })
    })
  })
  // §12: the attach wires are WebSocket upgrades — the same origin
  // wall as every door (a foreign page must not open a live wire),
  // then the attach door routes by capability; any other upgrade ask
  // is refused whole. Upgraded sockets are tracked HERE: node's http
  // server keeps counting a claimed upgrade as a live connection and
  // `close()` waits on it forever — shutdown destroys them itself.
  const upgraded = new Set<import("node:stream").Duplex>()
  server.on("upgrade", (req, socket) => {
    socket.on("error", () => socket.destroy())
    upgraded.add(socket)
    socket.once("close", () => upgraded.delete(socket))
    if (!originAllowed(req.headers.origin, deps.allowedOrigins ?? [])) {
      socket.destroy()
      return
    }
    const url = new URL(req.url ?? "/", "http://localhost")
    if (deps.attaches !== undefined && url.pathname.startsWith("/attach/")) {
      handleAttachUpgrade(deps.attaches, req, socket, url)
      return
    }
    // docs/LIVE.md: a live head's byte wire — chunks cross and die.
    if (deps.streams !== undefined && url.pathname.startsWith("/stream/")) {
      handleStreamUpgrade(deps.streams, req, socket, url)
      return
    }
    // §10.6 THE ONE EVENT WIRE: /events serves every subscriber — the
    // glass, the recall indexer, the attach bridge, any future
    // subsystem — one JSON text frame per notice, ONLY when state
    // changed, plus the unconditional beat for liveness. A laggard is
    // severed by the ws layer's own backpressure law, and reconnect
    // re-reads the doors (§10.7: a state notice restates the register
    // whole), so nothing is ever queued for an absent reader.
    if (url.pathname === "/events") {
      const ws = acceptWebSocket(req, socket, 4 * 1024)
      if (ws === undefined) return
      // `?kinds=processes,graph` narrows the wire to the kinds this
      // subscriber's cursor actually moves on — filtered AT THE DOOR,
      // so an irrelevant notice never even leaves the machine (during
      // one streaming pass the delta/state torrent once woke every
      // subscriber into a read per second). Absent means all; unknown
      // names are inert; the beat always rides (liveness).
      const asked = (url.searchParams.get(EVENTS_KINDS_PARAM) ?? "").split(",").map((kind) => kind.trim()).filter((kind) => kind !== "")
      const kinds = asked.length === 0 ? undefined : new Set(asked)
      const push = (notice: Notice): void => {
        if (kinds !== undefined && notice.kind !== "beat" && !kinds.has(notice.kind)) return
        ws.send(Buffer.from(JSON.stringify(notice)), false)
      }
      const unsubscribe = deps.machine.observation.subscribe(push)
      const beat = setInterval(() => push({ kind: "beat" }), NOTICE_BEAT_MS)
      ;(beat as unknown as { unref?: () => void }).unref?.()
      ws.onClose(() => {
        clearInterval(beat)
        unsubscribe()
      })
      return
    }
    socket.destroy()
  })
  await new Promise<void>((resolve) => server.listen(deps.port, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : deps.port
  return {
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        // §18.3: shutdown never waits on an open observation stream —
        // the door stops listening, then every live connection severs;
        // a close that hangs on an SSE subscriber turns SIGTERM into
        // the SIGKILL that tears the log. Upgraded wires sever the
        // same way — the server's own accounting never releases them.
        server.close((e) => (e ? reject(e) : resolve()))
        server.closeAllConnections()
        for (const socket of upgraded) socket.destroy()
      }),
  }
}


const handle = async (deps: HttpDeps, req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const url = new URL(req.url ?? "/", "http://localhost")
  const route = `${req.method} ${url.pathname}`

  // §12: the cast door — frames, input, guard verdicts; nothing
  // here commits, and unknown tokens answer 404 whole.
  if (url.pathname.startsWith("/cast/")) {
    // §12: ONE status, one meaning — 501 says the transport does not
    // EXIST here, terminally; 404 stays "this feed is not admitted
    // (yet)". A shared 404 once made a browser adapter poll a
    // nonexistent relay for its full 15s deadline on a live call.
    if (deps.casts === undefined) {
      return json(res, 501, { fault: { code: "cast_unavailable", detail: { expected: "the cast transport is not wired in this composition (BERRY_CAST=on enables it)" } } })
    }
    return handleCast(deps.casts, req, res, url)
  }

  // §12: the attach door's HTTP side — guard verdicts; the wires
  // themselves arrive as upgrades. Nothing here commits.
  if (url.pathname.startsWith("/attach/")) {
    if (deps.attaches === undefined) return json(res, 404, { fault: { code: "attach_unavailable", detail: { expected: "a composition with the attach register wired" } } })
    return handleAttach(deps.attaches, req, res, url)
  }

  if (route === "POST /send") {
    const body = await readBody(req)
    const named = readHeadName(isJsonObject(body) && typeof body["head"] === "string" && body["head"] !== "" ? body["head"] : (ROOT_HEAD as string))
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    let landed
    try {
      landed = await deps.machine.ingressSend(named.head, body)
    } catch (error) {
      if (!isFault(error)) throw error
      return answerFault(res, error.fault)
    }
    if (landed.delivery !== undefined) {
      // The message and its content landed; only the delivery failed —
      // the answer separates the two facts instead of undoing the first.
      return json(res, 409, { block: landed.block, head: named.head, fault: jsonOf(landed.delivery) })
    }
    const answer: SendAnswer = { block: landed.block, head: named.head }
    return json(res, 202, answer as unknown as JsonValue)
  }

  // §7.2's run gesture from a door (docs/LIVE.md): deterministic —
  // the same branch machinery sys_run rides, no model pass spent; the
  // caller's chain never moves and the closure will deliver to it.
  if (route === "POST /run") {
    const body = await readBody(req)
    const named = readHeadName(isJsonObject(body) && typeof body["head"] === "string" && body["head"] !== "" ? body["head"] : (ROOT_HEAD as string))
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    try {
      const born = await deps.machine.ingressRun(named.head, body)
      const answer: RunAnswer = { head: born.head as string }
      return json(res, 202, answer as unknown as JsonValue)
    } catch (error) {
      if (!isFault(error)) throw error
      return answerFault(res, error.fault)
    }
  }

  // §10.22: the machine's model catalog — the union the mounted
  // adapters curate; the picker's one source.
  if (route === "GET /models") {
    const models = await deps.machine.models()
    // §23.3: the assignment below is UNCAST on purpose — typing the
    // port's ModelCard against the wire's ModelCardView is what ties
    // the two shapes; a drifted field fails tsc here, never at a
    // client.
    const page: ModelsPage = {
      models: models.map((entry) => {
        const card: ModelCardView | undefined = entry.card
        return { provider: entry.ref.provider, model: entry.ref.model, ...(card === undefined ? {} : { card }) }
      }),
    }
    return json(res, 200, page as unknown as JsonValue)
  }

  // §7.2/§10.22: the client's model selection on a standing head —
  // the one store mechanism and fence, the door's provenance, no
  // model pass; `config: null` clears back to the default.
  if (route === "POST /model") {
    const body = await readBody(req)
    if (!isJsonObject(body) || typeof body["head"] !== "string") {
      return json(res, 400, { fault: { code: "model_select_invalid", detail: { expected: "{ head, config: { model: { provider, model }, params? } | null }" } } })
    }
    const named = readHeadName(body["head"])
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    try {
      const selected = await deps.machine.ingressModel(named.head, body["config"] ?? null)
      const answer: ModelSelectAnswer = { head: selected.head as string, model: selected.model }
      return json(res, 202, answer as unknown as JsonValue)
    } catch (error) {
      if (!isFault(error)) throw error
      return answerFault(res, error.fault)
    }
  }

  // §6.7's one close mechanism from a door (docs/LIVE.md):
  // deterministic — terminals, the advance-close and the closure
  // delivery in one commit, no model pass spent. Idempotent.
  if (route === "POST /close") {
    const body = await readBody(req)
    // §19.1: a door addressed without a head name defaults to main —
    // the same reading as /send and /run, never a per-door refusal.
    const named = readHeadName(isJsonObject(body) && typeof body["head"] === "string" && body["head"] !== "" ? body["head"] : (ROOT_HEAD as string))
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    try {
      const closed = await deps.machine.ingressClose(named.head)
      const answer: CloseAnswer = { head: closed.head as string, status: closed.status }
      return json(res, 202, answer as unknown as JsonValue)
    } catch (error) {
      if (!isFault(error)) throw error
      return answerFault(res, error.fault)
    }
  }

  // §5.9/§11.14: attachment byte ingress — transport reads the bytes and
  // the declared type; the machine lands them blob-first.
  if (route === "POST /blob") {
    let bytes: Uint8Array
    try {
      bytes = await readBytes(req, BLOB_BODY)
    } catch (error) {
      return json(res, 413, { fault: jsonOf(asFault(error, "blob_too_large")) })
    }
    const declared = (req.headers["content-type"] ?? "").split(";")[0]?.trim() ?? ""
    const mediaType = declared.length === 0 ? "application/octet-stream" : declared
    let held
    try {
      held = await deps.machine.ingressBlob(bytes, mediaType)
    } catch (error) {
      if (!isFault(error)) throw error
      return answerFault(res, error.fault)
    }
    const answer: UploadAnswer = held
    return json(res, 200, answer as unknown as JsonValue)
  }

  // §10.6: byte egress — one addressed block as its stored envelope.
  if (route === "GET /block") {
    const id = readBlockId(url.searchParams.get("block"))
    if (id === undefined) return json(res, 400, { fault: { code: "address_invalid", detail: { expected: "?block=sha256:<hex>" } } })
    const at = await deps.records.snapshot()
    const block = at.block(id)
    if (block === undefined) return json(res, 404, { fault: { code: "block_unknown", detail: { block: id } } })
    return json(res, 200, blockEnvelope(block))
  }

  // §10.6: the record surface — the WHOLE committed graph, paged
  // newest-first by the stable commit index (append-only, §5.11: an
  // index never moves, so a cursor never tears across pages).
  if (route === "GET /graph") {
    const at = await deps.records.snapshot()
    const ids = [...at.blockIds()]
    const beforeRaw = url.searchParams.get("before")
    const before = beforeRaw === null ? ids.length : Number(beforeRaw)
    if (!Number.isInteger(before) || before < 0 || before > ids.length) {
      return json(res, 400, { fault: { code: "address_invalid", detail: { expected: `?before=<0..${ids.length}>` } } })
    }
    const limitRaw = url.searchParams.get("limit")
    const limit = limitRaw === null ? 120 : Number(limitRaw)
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      return json(res, 400, { fault: { code: "address_invalid", detail: { expected: "?limit=<1..500>" } } })
    }
    const blocks: GraphBlockView[] = []
    for (let i = before - 1; i >= Math.max(0, before - limit); i -= 1) {
      const id = ids[i]
      const held = id === undefined ? undefined : at.block(id)
      if (held !== undefined) blocks.push({ ...(blockEnvelope(held) as unknown as Omit<GraphBlockView, "at">), at: i })
    }
    const page: GraphPage = { total: ids.length, blocks }
    return json(res, 200, page as unknown as JsonValue)
  }

  // §10.6/§12.1: byte egress — a blob descriptor serves its bytes under
  // its own declared media type; absolute blob addresses resolve here.
  if (route === "GET /bytes") {
    const id = readBlockId(url.searchParams.get("block"))
    if (id === undefined) return json(res, 400, { fault: { code: "address_invalid", detail: { expected: "?block=<blob descriptor id>" } } })
    const at = await deps.records.snapshot()
    const block = at.block(id)
    if (block === undefined) return json(res, 404, { fault: { code: "block_unknown", detail: { block: id } } })
    if (block.type !== BLOB_TYPE) {
      // §17 Priors at the byte door: a model addresses the LETTER
      // meaning the enclosure — twice on live records (a surface slot named
      // the delivery's message; then a page's <video> addressed the
      // same id here and played nothing while the model narrated a
      // loop). ONE enclosure is unambiguous and redirects to the
      // descriptor; anything else refuses LISTING the enclosures, so
      // the refusal hands the model the exact addresses it needs.
      if (block.type === MESSAGE_TYPE) {
        const enclosed: JsonValue[] = []
        for (const part of messageParts(block.payload)) {
          if (!isJsonObject(part) || part["kind"] !== "block" || typeof part["block"] !== "string") continue
          const partLink = readBlockId(part["block"])
          if (partLink === undefined) continue
          const target = at.block(partLink)
          if (target === undefined || target.type !== BLOB_TYPE) continue
          try {
            const carried = decodeBlobRecord(target.payload)
            const worn = provenanceName(target)
            enclosed.push({ block: part["block"], mediaType: carried.mediaType, size: carried.size, ...(worn === undefined ? {} : { name: worn }) })
          } catch {
            continue
          }
        }
        if (enclosed.length === 1) {
          const one = enclosed[0] as { [k: string]: JsonValue }
          res.writeHead(302, { location: `/bytes?block=${encodeURIComponent(one["block"] as string)}`, "cache-control": "public, max-age=31536000, immutable" })
          res.end()
          return
        }
        return json(res, 400, {
          fault: {
            code: "bytes_not_blob",
            detail: {
              block: id,
              observed: block.type,
              ...(enclosed.length === 0 ? {} : { enclosed }),
              hint:
                enclosed.length === 0
                  ? "a message has no bytes — its face serves at /page?block=<this id>"
                  : "the message carries several enclosures — address one descriptor id from `enclosed`",
            },
          },
        })
      }
      return json(res, 400, { fault: { code: "bytes_not_blob", detail: { block: id, observed: block.type, hint: "address the blob descriptor block" } } })
    }
    const record = decodeBlobRecord(block.payload)
    const bytes = await deps.blobs.get(record.blob)
    if (bytes === undefined) return json(res, 404, { fault: { code: "blob_bytes_missing", detail: { blob: record.blob } } })
    // §3.7: the name the bytes wore at their door rides as descriptor
    // provenance — a download keeps it, presentation only.
    const data = block.provenance.data
    const name = isJsonObject(data) && typeof data["name"] === "string" ? data["name"] : undefined
    // The address is the content hash, so the bytes are immutable and
    // cacheable forever; Range answers the slice so media surfaces can
    // seek without refetching the whole blob.
    const headers = {
      "content-type": servedContentType(record.mediaType),
      // §11.7 at the browser boundary: the declared type, never sniffed.
      "x-content-type-options": "nosniff",
      // §12.7: executable bytes wear the opaque-origin wall here too —
      // the byte door navigated directly is the same executable surface.
      ...(executableType(record.mediaType) ? { "content-security-policy": EXECUTABLE_WALL } : {}),
      "cache-control": "public, max-age=31536000, immutable",
      "accept-ranges": "bytes",
      ...(name === undefined || name.length === 0 ? {} : { "content-disposition": contentDisposition(name) }),
    }
    const range = typeof req.headers.range === "string" ? /^bytes=(\d*)-(\d*)$/.exec(req.headers.range) : null
    if (range !== null && (range[1] !== "" || range[2] !== "")) {
      const total = bytes.byteLength
      const start = range[1] === "" ? Math.max(0, total - Number(range[2])) : Number(range[1])
      const end = range[1] !== "" && range[2] !== "" ? Math.min(Number(range[2]), total - 1) : total - 1
      if (start > end || start >= total) {
        res.writeHead(416, { "content-range": `bytes */${total}` })
        res.end()
        return
      }
      const slice = bytes.subarray(start, end + 1)
      res.writeHead(206, { ...headers, "content-length": slice.byteLength, "content-range": `bytes ${start}-${end}/${total}` })
      res.end(Buffer.from(slice))
      return
    }
    res.writeHead(200, { ...headers, "content-length": bytes.byteLength })
    res.end(Buffer.from(bytes))
    return
  }

  // §12.2: the frame door — ONE address opens ANY existing block, and
  // its face is TOTAL: the naming act (`surface/<name>`) already acked
  // ok, so a face that refuses after the lawful act would be the §14.5
  // write-then-brick class surfacing at the glass (a live model named
  // a markdown document and read a 400 off its own pane). The DOOR
  // decides the road from the declared media type and the block's own
  // shape — never from a name, never by sniffing (§11.7): html
  // projects LIVE with the report prelude riding; markdown and a
  // message's words project as a rendered DOCUMENT that executes
  // nothing (a reading is not a runtime — a model that wants a live
  // page stores text/html); other text faces as the readable page it
  // is; types the substrate itself draws — image, video, audio, pdf —
  // redirect to byte egress, the raster the browser already owns; any
  // other bytes wear the ARTIFACT face with the byte road one tap
  // away; any other block faces as its own record. No surface
  // re-decides the road (a dock once did, from a guessed manifest
  // shape). /bytes stays verbatim byte egress; the address pins the
  // bytes, not the projection, so the answer revalidates.
  if (route === "GET /page") {
    // §12.7: every html this door serves executes on an opaque origin.
    const note = (status: number, text: string): void => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "content-security-policy": EXECUTABLE_WALL, "cache-control": "no-cache" })
      res.end(`<!doctype html><meta charset="utf-8"><body style="font:13px system-ui;color:#5b6270;padding:16px">${escapeHtml(text)}</body>`)
    }
    const face = (html: string): void => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "content-security-policy": EXECUTABLE_WALL, "cache-control": "no-cache" })
      res.end(injectPrelude(html))
    }
    // §12.2/§17.1: the document reading is composition's gift; without
    // one the face stays total — readable text, never a refusal.
    const renderDocument = deps.markdown ?? ((body: string) => `<pre>${escapeHtml(body)}</pre>`)
    // §12.2: the SOURCE face — the same one decider serves the block's
    // text (a message's words, a blob's decoded bytes, any other
    // block's payload) for the reader's Raw gesture; only bytes that
    // are not text refuse, naming the byte road.
    const source = url.searchParams.get("face") === "source"
    const text = (body: string): void => {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-cache" })
      res.end(body)
    }
    const id = readBlockId(url.searchParams.get("block"))
    if (id === undefined) return note(400, "the frame door expects ?block=<id> — every stored block has a face here")
    const at = await deps.records.snapshot()
    const block = at.block(id)
    if (block === undefined) return note(404, `block ${id} is not on this machine`)
    if (block.type === MESSAGE_TYPE) {
      let entries
      try {
        entries = decodeTree(block.payload)
      } catch {
        entries = undefined
      }
      if (entries !== undefined) {
        if (source) return text(JSON.stringify(block.payload, null, 1) ?? "")
        if (entries.some((entry) => entry.path === "index.html")) {
          res.writeHead(302, { location: `/tree/${encodeURIComponent(id)}/index.html`, "cache-control": "no-cache" })
          res.end()
          return
        }
        // §11.10: a tree without an index still faces — its listing,
        // each path at its own tree address.
        const rows = entries
          .map((entry) => {
            const href = `/tree/${encodeURIComponent(id)}/${entry.path.split("/").map(encodeURIComponent).join("/")}`
            return `<li><a href="${href}">${escapeHtml(entry.path)}</a></li>`
          })
          .join("")
        return face(documentFace(`tree ${shortId(id)}`, `<p class="meta">${entries.length} files</p><ul>${rows}</ul>`))
      }
      const words = wordsOf(block.payload)
      if (source) return text(words !== "" ? words : (JSON.stringify(block.payload, null, 1) ?? ""))
      // §12.2: the IMMEDIATE road — words that ARE an html document are
      // the page; any other words are the document they already are.
      const html = htmlDocumentOf(words)
      if (html !== undefined) return face(html)
      // §3.6 at the face: a message's attachments are part of its face —
      // each block part resolving to a blob descriptor embeds by its
      // declared type, so naming the LETTER shows the ENCLOSURE (a live
      // model named an attachment's message under surface/<name> and the
      // face showed the record while the model narrated a player).
      const embeds: string[] = []
      for (const part of messageParts(block.payload)) {
        if (!isJsonObject(part) || part["kind"] !== "block" || typeof part["block"] !== "string") continue
        const linked = readBlockId(part["block"])
        if (linked === undefined) continue
        const target = at.block(linked)
        if (target === undefined || target.type !== BLOB_TYPE) continue
        let carried
        try {
          carried = decodeBlobRecord(target.payload)
        } catch {
          continue
        }
        const carriedBare = (carried.mediaType.split(";")[0] ?? "").trim().toLowerCase()
        const href = `/bytes?block=${encodeURIComponent(linked as string)}`
        const worn = provenanceName(target)
        if (carriedBare.startsWith("image/")) embeds.push(`<p><img src="${href}" alt="${escapeHtml(worn ?? "")}"></p>`)
        else if (carriedBare.startsWith("video/")) embeds.push(`<p><video controls playsinline src="${href}"></video></p>`)
        else if (carriedBare.startsWith("audio/")) embeds.push(`<p><audio controls src="${href}"></audio></p>`)
        else
          embeds.push(
            `<p class="meta"><a href="/page?block=${encodeURIComponent(linked as string)}">${escapeHtml(worn ?? shortId(linked))} · ${escapeHtml(carried.mediaType)} · ${carried.size} bytes</a></p>`,
          )
      }
      if (words.trim() !== "" || embeds.length > 0) {
        return face(documentFace(`message ${shortId(id)}`, renderDocument(words) + embeds.join("")))
      }
      return face(recordFace(block))
    }
    if (block.type === BLOB_TYPE) {
      const record = decodeBlobRecord(block.payload)
      const bare = (record.mediaType.split(";")[0] ?? "").trim().toLowerCase()
      const bytesRoad = `/bytes?block=${encodeURIComponent(id)}`
      if (textualMediaType(bare)) {
        const bytes = await deps.blobs.get(record.blob)
        if (bytes === undefined) return note(404, `the bytes behind ${record.blob} are missing from this machine`)
        const decoded = Buffer.from(bytes).toString("utf8")
        if (source) return text(decoded)
        if (bare === "text/html") return face(decoded)
        const title = provenanceName(block) ?? `document ${shortId(id)}`
        if (bare === "text/markdown" || bare === "text/x-markdown") return face(documentFace(title, renderDocument(decoded)))
        return face(documentFace(title, `<pre>${escapeHtml(decoded)}</pre>`))
      }
      if (source) {
        // §12.2: source is the READER's gesture — a blob whose bytes
        // ARE strict UTF-8 holds text whatever its declared type says
        // (the glass charitably reads a code file uploaded typeless);
        // the strict decode is a property of the bytes, never a sniff
        // of meaning. Only bytes that hold no text refuse.
        const bytes = await deps.blobs.get(record.blob)
        if (bytes === undefined) return note(404, `the bytes behind ${record.blob} are missing from this machine`)
        try {
          return text(utf8Strict.decode(bytes))
        } catch {
          return note(400, `these bytes are ${record.mediaType} and hold no text — /bytes serves them raw`)
        }
      }
      if (bare.startsWith("image/") || bare.startsWith("video/") || bare.startsWith("audio/") || bare === "application/pdf") {
        res.writeHead(302, { location: bytesRoad, "cache-control": "no-cache" })
        res.end()
        return
      }
      const name = provenanceName(block)
      return face(
        documentFace(
          name ?? `blob ${shortId(id)}`,
          `<p class="meta">${escapeHtml(record.mediaType)} · ${record.size} bytes${name === undefined ? "" : ` · ${escapeHtml(name)}`}</p>` +
            `<p><a href="${bytesRoad}">open the raw bytes</a></p>`,
        ),
      )
    }
    if (source) return text(JSON.stringify(block.payload, null, 1) ?? "")
    return face(recordFace(block))
  }

  // §11.10/§12: a tree manifest served as ONE ORIGIN — relative paths
  // inside a page resolve against the manifest id, so a multi-file
  // page holds together without a server. The one tree reader
  // decodes; html rides the §12.2 prelude (the frame's projection),
  // every other file serves verbatim — a manifest is immutable, so a
  // path's bytes never change under one address.
  if (req.method === "GET" && url.pathname.startsWith("/tree/")) {
    const rest = url.pathname.slice("/tree/".length)
    const cut = rest.indexOf("/")
    let id: ReturnType<typeof readBlockId>
    let path: string
    try {
      // decodeURIComponent throws on malformed escapes — the caller's
      // 400, never the machine's 500.
      id = readBlockId(decodeURIComponent(cut === -1 ? rest : rest.slice(0, cut)))
      path = cut === -1 ? "" : decodeURIComponent(rest.slice(cut + 1))
    } catch {
      return json(res, 400, { fault: { code: "address_invalid", detail: { expected: "/tree/<manifest id>/<path>" } } })
    }
    if (id === undefined || path.length === 0) {
      return json(res, 400, { fault: { code: "address_invalid", detail: { expected: "/tree/<manifest id>/<path>" } } })
    }
    const at = await deps.records.snapshot()
    const manifest = at.block(id)
    if (manifest === undefined) return json(res, 404, { fault: { code: "block_unknown", detail: { block: id } } })
    let entries
    try {
      entries = decodeTree(manifest.payload)
    } catch (error) {
      if (!isFault(error)) throw error
      return answerFault(res, error.fault)
    }
    const entry = entries.find((candidate) => candidate.path === path)
    if (entry === undefined) {
      return json(res, 404, { fault: { code: "tree_path_unknown", detail: { path, paths: entries.slice(0, 24).map((e) => e.path) } } })
    }
    const file = at.block(entry.block)
    if (file === undefined || file.type !== BLOB_TYPE) {
      return json(res, 400, { fault: { code: "bytes_not_blob", detail: { block: entry.block, observed: file?.type ?? "missing", hint: "a tree serves blob files only" } } })
    }
    const record = decodeBlobRecord(file.payload)
    const bytes = await deps.blobs.get(record.blob)
    if (bytes === undefined) return json(res, 404, { fault: { code: "blob_bytes_missing", detail: { blob: record.blob } } })
    if (record.mediaType === "text/html" || record.mediaType.startsWith("text/html;")) {
      res.writeHead(200, { "content-type": servedContentType(record.mediaType), "x-content-type-options": "nosniff", "content-security-policy": EXECUTABLE_WALL, "cache-control": "no-cache" })
      res.end(injectPrelude(Buffer.from(bytes).toString("utf8")))
      return
    }
    res.writeHead(200, {
      "content-type": servedContentType(record.mediaType),
      "x-content-type-options": "nosniff",
      // §12.7: an svg (or other executable file) in a tree is the same
      // executable surface — one law, every door.
      ...(executableType(record.mediaType) ? { "content-security-policy": EXECUTABLE_WALL } : {}),
      "cache-control": "public, max-age=31536000, immutable",
      "content-length": bytes.byteLength,
    })
    res.end(Buffer.from(bytes))
    return
  }

  // §10.9/§10.6: the head's LIVE processes — the registry's one lookup
  // served read-only, because a live page drawing the machine hunted
  // the HOST's process table when this door did not exist: the host's
  // processes are not the machine's.
  if (route === "GET /processes") {
    const named = readHeadParam(url)
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    const at = await deps.records.snapshot()
    if (at.head(named.head) === undefined) return json(res, 404, { fault: { code: HEAD_UNKNOWN, detail: { head: named.head } } })
    // §11.17: a published live view rides beside its process — the ONE
    // place the raw address serves, for exactly the process's lifetime.
    const views = new Map(deps.machine.liveViews(named.head).map((view) => [view.process as string, view]))
    // docs/LIVE.md: the head's stream door rides beside its processes
    // — the ONE place the client token's path serves, absolutized like
    // every view address; facts stay the register's own snapshot.
    const streamSession = deps.streams?.sessionOf(named.head)
    const page: ProcessesPage = {
      head: named.head,
      ...(streamSession === undefined
        ? {}
        : {
            stream: {
              url: `http://${req.headers.host ?? `127.0.0.1:${deps.port}`}/stream/${streamSession.token}`,
              label: streamSession.facts().label,
              connected: streamSession.facts().connected,
            },
          }),
      processes: deps.machine.liveProcesses(named.head).map((live) => {
        const view = views.get(live.process as string)
        // §12: a cast view registers a RELATIVE viewer path (the
        // machine does not know its door's address) — the door
        // absolutizes against its own origin when serving.
        const address = view === undefined ? undefined : view.url.startsWith("/") ? `http://${req.headers.host ?? `127.0.0.1:${deps.port}`}${view.url}` : view.url
        // §12.12: the evidence rides the registry's ONE snapshot —
        // this door absolutizes the address and adds NOTHING: a
        // door-only host lookup once knew more than the MMI region
        // and the glass dropped what it did serve, so a fallback
        // window and an in-dock pane read as the same fact.
        return {
          process: live.process as string,
          face: live.face,
          // §12.8: the road is STATED — the glass frames embed/cast
          // pages and CONNECTS attach wires; it never infers from the
          // address's shape.
          ...(view === undefined || address === undefined
            ? {}
            : {
                view: {
                  url: address,
                  title: view.title,
                  raise: view.raise,
                  transport: view.transport,
                  ...(view.attach === undefined ? {} : { attach: view.attach }),
                  ...(view.cast === undefined ? {} : { cast: view.cast }),
                },
              }),
        }
      }),
    }
    return json(res, 200, page as unknown as JsonValue)
  }

  // §8.4/§10.6: the head's folded MapView served whole. Inline values
  // use core's ONE stored-value reader — a surface never re-folds the
  // chain or grows a competing message decoder for image settings.
  if (route === "GET /map") {
    const named = readHeadParam(url)
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    const at = await deps.records.snapshot()
    const state = at.head(named.head)
    if (state === undefined) return json(res, 404, { fault: { code: HEAD_UNKNOWN, detail: { head: named.head } } })
    const view = foldMap((id: BlockId) => at.block(id), state.tip)
    const entries = inCanonicalKeyOrder(view).map((entry) => {
      const block = at.block(entry.block)
      const value = block === undefined ? undefined : readStoredJson(block)
      return { key: entry.key as string, block: entry.block as string, ...(value === undefined ? {} : { value }) }
    })
    const page: MapPage = { head: named.head, entries }
    return json(res, 200, page as unknown as JsonValue)
  }

  // §10.6/§8.4: a block's STANDING — every store entry that names it and
  // every standing tool whose descriptor's body it is, across heads.
  // The fact an exporter needs at the moment of choosing a root (§5.6:
  // a descriptor's closure carries the whole tool): a live export once
  // gathered the BODIES — the prompt and the code — and the contracts
  // stayed home, so the receiving model reconstructed the schema by
  // guessing and half the skill was never adopted. Derived per request
  // from the machine's one fold; nothing is stored.
  if (route === "GET /standing") {
    const id = readBlockId(url.searchParams.get("block"))
    if (id === undefined) {
      return json(res, 400, { fault: { code: "address_invalid", detail: { expected: "?block=sha256:<hex>" } } })
    }
    const at = await deps.records.snapshot()
    if (at.block(id) === undefined) return json(res, 404, { fault: { code: "block_unknown", detail: { block: id } } })
    const roles: StandingRole[] = []
    for (const head of at.headsInNameOrder()) {
      const view = foldMap((b: BlockId) => at.block(b), head.tip)
      for (const entry of inCanonicalKeyOrder(view)) {
        if ((entry.block as string) === (id as string)) {
          roles.push({ head: head.name as string, key: entry.key as string, role: "named" })
        } else if (classifyKey(entry.key).kind === "tool") {
          const held = at.block(entry.block)
          if (held === undefined) continue
          try {
            if ((decodeToolDescriptor(held).body as string) === (id as string)) {
              roles.push({ head: head.name as string, key: entry.key as string, role: "body", descriptor: entry.block as string })
            }
          } catch {
            // a dial or an imported malformation — not a descriptor, no role
          }
        }
      }
    }
    const page: StandingPage = { block: id as string, roles }
    return json(res, 200, page as unknown as JsonValue)
  }

  // §10.6/§5.6: byte egress — an addressed closure as its bundle bytes.
  // The same read-only door: no writes, no authority, no Head involved.
  if (route === "GET /closure") {
    const raws = url.searchParams.getAll("root")
    const roots: BlockId[] = []
    for (const raw of raws) {
      const id = readBlockId(raw)
      if (id === undefined) {
        return json(res, 400, { fault: { code: "address_invalid", detail: { expected: "?root=sha256:<hex>", observed: raw.slice(0, 80) } } })
      }
      roots.push(id)
    }
    if (roots.length === 0) {
      return json(res, 400, { fault: { code: "address_invalid", detail: { expected: "at least one ?root=sha256:<hex>" } } })
    }
    const at = await deps.records.snapshot()
    // §10.6: the export's gauge — `?measure` (presence is the ask: the
    // flag names no thing, so the head door's empty-value prior does not
    // apply) answers what the bundle would weigh instead of the bytes,
    // from the same plan the encoder walks, so the measure and the
    // download can never disagree. The gauge exists so the cost of a
    // root stands stated BEFORE anything leaves: a root on a trajectory
    // line measures the whole line, and the number says so.
    if (url.searchParams.has("measure")) {
      try {
        const measured = measureBundle((id) => at.block(id), roots)
        const answer: ClosureMeasure = { roots: roots.map((root) => root as string), ...measured }
        return json(res, 200, answer as unknown as JsonValue)
      } catch (error) {
        const failure = asFault(error, "server_failed")
        if (failure.code !== "block_unknown") throw error
        return json(res, 404, { fault: jsonOf(failure) })
      }
    }
    let bytes: Uint8Array
    try {
      bytes = await encodeBundle(
        (id) => at.block(id),
        (id) => deps.blobs.get(id),
        roots,
      )
    } catch (error) {
      const failure = asFault(error, "server_failed")
      if (failure.code !== "block_unknown" && failure.code !== "blob_bytes_missing") throw error
      return json(res, 404, { fault: jsonOf(failure) })
    }
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": bytes.byteLength,
      // a download, named by its first root — the name is the address
      "content-disposition": `attachment; filename="${roots[0]!.slice("sha256:".length, "sha256:".length + 12)}.bundle"`,
    })
    res.end(Buffer.from(bytes))
    return
  }

  // §5.6/§5.9: bundle ingress — transport decodes the bytes; the machine
  // lands the closure and, when `?head=` asks, delivers the arrival as
  // its own evidence block through the one ingress path (§7.1).
  if (route === "POST /closure") {
    // The read doors default an unset head to root because they require
    // one; here the head is an OPTIONAL delivery ask, so BOTH spellings
    // of unset — absent and empty (§17 Priors: the web's empty-value
    // prior) — mean "land only": a templated `?head=` must never buy a
    // surprise delivery.
    const requested = url.searchParams.get("head")
    const named = requested === null || requested === "" ? undefined : readHeadName(requested)
    if (named !== undefined && "fault" in named) return json(res, 400, { fault: named.fault })
    let body: Uint8Array
    try {
      body = await readBytes(req, BUNDLE_BODY)
    } catch (error) {
      return json(res, 413, { fault: jsonOf(asFault(error, "bundle_too_large")) })
    }
    let bundle: ReturnType<typeof decodeBundle>
    try {
      bundle = decodeBundle(body)
    } catch (error) {
      return json(res, 400, { fault: jsonOf(asFault(error, "bundle_undecodable")) })
    }
    let landed
    try {
      landed = await deps.machine.ingressClosure(bundle, named?.head)
    } catch (error) {
      return json(res, 400, { fault: jsonOf(asFault(error, "bundle_refused")) })
    }
    if (landed.delivery !== undefined) {
      // The closure landed; only the delivery failed — the response
      // separates the two facts instead of undoing the first.
      return json(res, 409, { roots: [...landed.roots], fault: jsonOf(landed.delivery) })
    }
    const answer: ClosureAnswer = { roots: landed.roots, ...(landed.delivered === undefined ? {} : { delivered: landed.delivered }) }
    return json(res, 200, answer as unknown as JsonValue)
  }

  // §10.8: a client ANNOUNCES what it is and can render — an ephemeral
  // fact keyed by client name, forgotten on restart, re-announced.
  // §12.13: structural attach offers ride the same fact — opaque
  // strings, validated for shape here and interpreted nowhere.
  if (route === "POST /announce") {
    const body = await readBody(req)
    if (!isJsonObject(body) || typeof body["client"] !== "string" || typeof body["statement"] !== "string" || body["client"].length === 0) {
      return json(res, 400, { fault: { code: "announce_invalid", detail: { expected: "{ client, statement, attach?: [{ offer, wire, presentation }] }" } } })
    }
    const declaredOffers = body["attach"]
    let offers: Readonly<{ offer: string; wire: string; presentation: string }>[] | undefined
    if (declaredOffers !== undefined) {
      if (
        !Array.isArray(declaredOffers) ||
        declaredOffers.some((held) => !isJsonObject(held) || typeof held["offer"] !== "string" || held["offer"] === "" || typeof held["wire"] !== "string" || typeof held["presentation"] !== "string")
      ) {
        return json(res, 400, { fault: { code: "announce_invalid", detail: { expected: "attach: [{ offer: string, wire: string, presentation: string }]" } } })
      }
      offers = declaredOffers.map((held) => ({ offer: held["offer"] as string, wire: held["wire"] as string, presentation: held["presentation"] as string }))
    }
    // §23.3: the validated body IS the wire's AnnounceInput — the tie
    // that keeps the door's reader and the contract one shape.
    const input: AnnounceInput = { client: body["client"], statement: body["statement"], ...(offers === undefined ? {} : { attach: offers }) }
    deps.machine.announce(input.client, input.statement, input.attach === undefined ? undefined : [...input.attach])
    return json(res, 202, { client: body["client"] })
  }

  if (route === "POST /interrupt") {
    const body = await readBody(req)
    // §19.1: a door addressed without a head name defaults to main —
    // the same reading as /send and /run, never a per-door refusal.
    const named = readHeadName(isJsonObject(body) && typeof body["head"] === "string" && body["head"] !== "" ? body["head"] : (ROOT_HEAD as string))
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    await deps.machine.interrupt(named.head)
    const answer: InterruptAnswer = { head: named.head as string }
    return json(res, 202, answer as unknown as JsonValue)
  }

  if (route === "GET /heads") {
    const at = await deps.records.snapshot()
    // §10.22: each head's resolved chat model rides its row — the one
    // resolution the pass composes, over the SAME snapshot as the
    // rows, so one door serves one revision.
    const models = await deps.machine.headModels(at)
    const heads: HeadEntry[] = at.headsInNameOrder().map((head) => {
      const model = models.get(head.name)
      return {
        name: head.name,
        tip: head.tip,
        epoch: head.epoch,
        status: head.status,
        queued: head.inputQueue.length,
        busy: deps.machine.observation.activityOf(head.name).busy,
        ...(model === undefined ? {} : { model }),
      }
    })
    // §5.13: the record line rides the one index door — the identity a
    // surface scopes its glass-local memory to. docs/LIVE.md: the
    // admitted streaming model rides beside it — the same fact the
    // brief states, so a client's deterministic dial never guesses.
    const live = deps.machine.liveModel()
    const page: HeadsPage = { line: deps.records.line, heads, ...(live === undefined ? {} : { live }) }
    return json(res, 200, page as unknown as JsonValue)
  }

  if (route === "GET /record") {
    const named = readHeadParam(url)
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    const name = named.head
    const at = await deps.records.snapshot()
    const state = at.head(name)
    if (state === undefined) return json(res, 404, { fault: { code: HEAD_UNKNOWN, detail: { head: name } } })
    const chain: BlockView[] = []
    const referenced: { [id: string]: BlockView } = {}
    // References resolve transitively through message block parts, depth
    // bounded: a delivery wraps the sent message, whose parts pin the
    // attachment descriptors and closure roots — the surface renders the
    // whole reference without a second round trip.
    const REFERENCE_DEPTH = 3
    const addPartReferences = (linked: Block, depth: number): void => {
      if (linked.type !== MESSAGE_TYPE || !isJsonObject(linked.payload)) return
      const parts = linked.payload["parts"]
      if (!Array.isArray(parts)) return
      for (const part of parts) {
        if (isJsonObject(part) && part["kind"] === "block" && typeof part["block"] === "string") {
          addReference(part["block"], depth + 1)
        }
      }
    }
    const addReference = (id: string, depth: number): void => {
      if (depth > REFERENCE_DEPTH || referenced[id] !== undefined) return
      const read = readBlockId(id)
      const linked = read === undefined ? undefined : at.block(read)
      if (linked === undefined) return
      referenced[id] = { id: linked.id, type: linked.type, payload: linked.payload, provenance: linked.provenance }
      addPartReferences(linked, depth)
    }
    // §9.4: the page is the head's VISIBLE trajectory — the first-parent
    // history back to its exclusive `window/after` boundary, the same
    // one derivation and fold composition uses. A spawned head's chain
    // runs through the caller's whole past by construction (§13.3);
    // a door that walked to the root served main's record as the
    // child's own on a live glass.
    const reader = (id: BlockId) => at.block(id)
    const boundary = windowBoundaryOf(foldMap(reader, state.tip))
    for (const block of foldWindow(reader, state.tip, boundary, undefined).blocks) {
      chain.push({ id: block.id, type: block.type, payload: block.payload, provenance: block.provenance })
      for (const parent of block.parents.slice(1)) addReference(parent, 1)
    }
    // §7.4: the queue is truth too — accepted blocks not yet landed
    // serve as views, their parts reference-resolved like the chain's,
    // so a pending send renders whole on any glass and dies with a
    // §7.7 flush instead of haunting a counter.
    const queue: BlockView[] = []
    for (const queued of state.inputQueue) {
      const block = at.block(queued)
      if (block === undefined) continue
      queue.push({ id: block.id, type: block.type, payload: block.payload, provenance: block.provenance })
      addPartReferences(block, 0)
    }
    const page: RecordPage = { head: name, status: state.status, tip: state.tip, epoch: state.epoch, record: chain, queue, referenced }
    return json(res, 200, page as unknown as JsonValue)
  }

  if (route === "GET /activity") {
    const named = readHeadParam(url)
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    // §10.D4: an unknown head is 404 at every head door. The register
    // is a mirror over ADMITTED heads, so the address resolves against
    // the record first — a 200 IDLE for a ghost once read as truth.
    const at = await deps.records.snapshot()
    if (at.head(named.head) === undefined) return json(res, 404, { fault: { code: HEAD_UNKNOWN, detail: { head: named.head } } })
    const activity: Activity = deps.machine.observation.activityOf(named.head)
    return json(res, 200, activity as unknown as JsonValue)
  }

  // §10.20/§10.10: the accounting door — every number a DERIVED fold
  // over the pass stamps (never stored state), plus the live meter
  // reading. `record` scans every block once (branches share history,
  // a per-head sum would double-count); `head` walks one trajectory's
  // first-parent path — a spawned worker's own bill.
  if (route === "GET /usage") {
    const at = await deps.records.snapshot()
    const record = foldRecordUsage(
      (function* () {
        for (const id of at.blockIds()) {
          const block = at.block(id)
          if (block !== undefined) yield block
        }
      })(),
    )
    const named = readHeadParam(url) // §19.1: an unaddressed door defaults to main
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    const state = at.head(named.head)
    if (state === undefined) return json(res, 404, { fault: { code: HEAD_UNKNOWN, detail: { head: named.head } } })
    // §23.3 UNCAST on purpose: typing the port's readings against the
    // wire's UsagePage is what ties the two shapes — a drifted field
    // fails tsc here, never at a client (the ModelsPage pattern).
    const meter: UsagePage["meter"] = deps.meter === undefined ? null : deps.meter.reading()
    const page: UsagePage = {
      line: deps.records.line,
      meter,
      record,
      head: { name: named.head as string, usage: foldTrajectoryUsage((id: BlockId) => at.block(id), state.tip) },
    }
    return json(res, 200, page as unknown as JsonValue)
  }

  if (route === "GET /events") {
    // §10.6: the event wire is a WebSocket UPGRADE — a plain GET here
    // is a client on a dead road; the answer teaches the living one.
    return json(res, 426, { fault: { code: "upgrade_required", detail: { hint: "GET /events is a WebSocket: connect ws(s)://<door>/events — every notice arrives as one JSON text frame" } } })
  }

  json(res, 404, { fault: { code: "route_unknown", detail: { route } } })
}
