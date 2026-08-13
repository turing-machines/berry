import { createServer } from "node:http"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import { asFault, fault, isFault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import { blockIdFromText } from "../core/codec.ts"
import { decodeBlobRecord } from "../core/blob.ts"
import { decodeBundle, encodeBundle, measureBundle } from "../core/bundle.ts"
import type { Block } from "../core/block.ts"
import { BLOB_TYPE, blockEnvelope, MESSAGE_TYPE } from "../core/block.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import type { HeadName } from "../core/names.ts"
import { headNameFrom, ROOT_HEAD } from "../core/names.ts"
import { classifyKey, decodeToolDescriptor, foldStoreView, inCanonicalKeyOrder } from "../core/store.ts"
import { decodeTree } from "../core/tree.ts"
import { foldRecordUsage, foldTrajectoryUsage } from "../core/usage.ts"
import { foldWindow, windowBoundaryOf } from "../core/window.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { Meter } from "../ports/meter.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Log } from "../ports/log.ts"
import { SILENT } from "../ports/log.ts"
import type { Machine } from "../machine/machine.ts"
import type { Activity, BlockView, ClosureAnswer, ClosureMeasure, GraphBlockView, GraphPage, HeadEntry, HeadsPage, Notice, ProcessesPage, RecordPage, SendAnswer, StandingPage, StandingRole, StorePage, UploadAnswer } from "./wire.ts"
import { HOST_TOKEN_PREFIX } from "./wire.ts"

/**
 * The HTTP surface — transport only (§11.14): parse bytes and JSON, call
 * Machine's ingress and reads, map faults to statuses. External ingress
 * enqueues through Machine and synthesizes no call (§7.2); no store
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
}>

/** §12/§18.1: the server binds loopback-only, and a browser page speaks
 * here only from a loopback origin or one composition granted — any
 * other page reads nothing and injects nothing. A request without an
 * Origin header is not a browser cross-origin context. */
const originAllowed = (origin: string | undefined, granted: readonly string[]): boolean => {
  if (origin === undefined) return true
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

/** One answerer for every door — the loopback surface and the outward
 * listener speak the same JSON envelope. */
export const json = (res: ServerResponse, status: number, body: JsonValue): void => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" })
  res.end(JSON.stringify(body))
}

/** §10.6: the ONE decider of a served content-type — a stored media
 * type leaves the door with its charset STATED when the type is
 * textual and carries none. The machine's byte plane is UTF-8
 * throughout (§2: canonical JSON, UTF-8 text), but a bare `text/plain`
 * makes the reader guess, and a live browser guessed latin-1 over a
 * UTF-8 prompt and rendered mojibake. A descriptor that declares its
 * own charset keeps its word — the door adds the missing fact, never
 * rewrites a stated one; binary types pass untouched. */
const textualType = (bare: string): boolean =>
  bare.startsWith("text/") ||
  bare === "application/json" ||
  bare === "application/javascript" ||
  bare === "application/xml" ||
  bare.endsWith("+json") ||
  bare.endsWith("+xml")

const servedContentType = (mediaType: string): string => {
  if (/;[^;]*charset=/i.test(mediaType)) return mediaType
  const bare = (mediaType.split(";")[0] ?? "").trim().toLowerCase()
  return textualType(bare) ? `${mediaType}; charset=utf-8` : mediaType
}


/** §12.2: every ingress door buffers under a stated cap — an uncapped
 * body is an out-of-memory lever; overflow answers 413 naming the cap. */
const JSON_BODY_CAP = 1024 * 1024

/** §10.6: the egress twin of the body caps — notices queued for one
 * /events subscriber never hold more than this in process memory. */
const SSE_BUFFER_CAP = 1024 * 1024

export type BodyCap = Readonly<{ bytes: number; code: string; mend: string }>

const BLOB_BODY: BodyCap = { bytes: BLOB_CAP, code: "blob_too_large", mend: "split the content, or move it as a closure of smaller blobs" }
export const BUNDLE_BODY: BodyCap = { bytes: BLOB_CAP, code: "bundle_too_large", mend: "the bundle exceeds the door's cap; export fewer roots per closure" }
const JSON_BODY: BodyCap = { bytes: JSON_BODY_CAP, code: "body_too_large", mend: "the JSON body exceeds the door's cap; move large content through POST /blob" }

export const readBytes = async (req: IncomingMessage, cap: BodyCap): Promise<Uint8Array> => {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    total += (chunk as Buffer).byteLength
    if (total > cap.bytes) throw fault(cap.code, { cap: cap.bytes, mend: cap.mend })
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
    throw fault("body_invalid", { expected: "well-formed JSON", mend: "the body did not parse as JSON" })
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

const readBlockId = (text: string | null): BlockId | undefined => {
  if (text === null) return undefined
  try {
    return blockIdFromText(text)
  } catch {
    return undefined
  }
}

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
    return { fault: asFault(error, "head_name_invalid") as unknown as JsonValue }
  }
}

export const startHttp = async (deps: HttpDeps): Promise<Readonly<{ port: number; close: () => Promise<void> }>> => {
  const log = deps.log ?? SILENT
  const server: Server = createServer((req, res) => {
    const startedAt = Date.now()
    res.on("finish", () => {
      log.info("request", { method: req.method ?? "", path: (req.url ?? "/").split("?")[0], status: res.statusCode, ms: Date.now() - startedAt })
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
          detail: { origin: (origin ?? "").slice(0, 120), mend: "serve the page from this host, or grant the origin at composition" },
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
      json(res, FAULT_STATUS[failure.code] ?? 500, { fault: failure as unknown as JsonValue })
    })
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
        // the SIGKILL that tears the log.
        server.close((e) => (e ? reject(e) : resolve()))
        server.closeAllConnections()
      }),
  }
}

/** §12.2: the report prelude — a page's deaths return to the author.
 * Script errors, unhandled rejections, any policy refusal and failed
 * resource loads post `{fault}` to the hosting frame, which wraps the
 * `{screen, fault}` act; a cap bounds the storm. Without this, a page
 * dies in the user's console: a live model rewrote one white page
 * byte-for-byte because nothing told it what had failed.
 *
 * The prelude also carries the appearance ear (§12.5): a HostAppearance
 * message from the hosting surface lands as `--host-*` custom
 * properties and a `data-host-theme` attribute on the page's root —
 * the page opts in by referencing them; nothing is restyled unasked.
 * Names are gated to lowercase-kebab and values to short strings, so a
 * foreign message can never plant arbitrary style. */
const SCREEN_PRELUDE =
  '<script>(()=>{let left=8;const post=(fault)=>{if(left-->0)try{parent.postMessage({fault},"*")}catch{}};' +
  'addEventListener("error",(e)=>{if(e&&typeof e.message==="string"&&e.message!==""){post({code:"page_error",detail:{message:String(e.message),source:String(e.filename||""),line:e.lineno||0}})}else{const t=e&&e.target;const s=t&&(t.src||t.href);if(s)post({code:"page_resource",detail:{source:String(s)}})}},true);' +
  'addEventListener("unhandledrejection",(e)=>post({code:"page_rejection",detail:{message:String((e&&e.reason&&(e.reason.message||e.reason))||"")}}));' +
  'addEventListener("securitypolicyviolation",(e)=>post({code:"screen_wall",detail:{blocked:String((e&&e.blockedURI)||""),directive:String((e&&e.violatedDirective)||"")}}));' +
  'addEventListener("message",(e)=>{const h=e&&e.data&&e.data.host;if(!h||typeof h!=="object")return;const r=document.documentElement;if(!r)return;' +
  'if(h.theme==="light"||h.theme==="dark")r.setAttribute("data-host-theme",h.theme);const t=h.tokens;' +
  `if(t&&typeof t==="object")for(const k in t){if(/^[a-z][a-z-]*$/.test(k)&&typeof t[k]==="string"&&t[k].length<64)r.style.setProperty("${HOST_TOKEN_PREFIX}"+k,t[k])}})})()</script>`

/** The prelude lands after the doctype so standards mode holds; a page
 * without one takes it first. The bytes themselves are never touched —
 * this is the frame door's projection, not the blob. */
const injectPrelude = (page: string): string => {
  const doctype = /^\s*<!doctype[^>]*>/i.exec(page)
  if (doctype === null) return `${SCREEN_PRELUDE}${page}`
  const end = doctype.index + doctype[0].length
  return `${page.slice(0, end)}${SCREEN_PRELUDE}${page.slice(end)}`
}

/** The frame door's interpolations into html it mints itself. */
const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string)

const messageParts = (payload: JsonValue): readonly JsonValue[] =>
  isJsonObject(payload) && Array.isArray(payload["parts"]) ? payload["parts"] : []

/** §12.2 the immediate road's reading: a message's joined words. */
const wordsOf = (payload: JsonValue): string =>
  messageParts(payload)
    .flatMap((part) => (isJsonObject(part) && part["kind"] === "text" && typeof part["text"] === "string" ? [part["text"]] : []))
    .join("")

/** Words ARE the page when they read as an html document — one
 * wrapping markdown fence unwrapped (a model often fences what it
 * stores); anything else reads as nothing and takes the document face. */
const htmlDocumentOf = (text: string): string | undefined => {
  const fenced = /^\s*```[^\n]*\n([\s\S]*?)\n?\s*```\s*$/.exec(text)
  const words = (fenced?.[1] ?? text).trim()
  const head = words.slice(0, 16).toLowerCase()
  return head.startsWith("<!doctype") || head.startsWith("<html") ? words : undefined
}

/** §12.2: the one shell every DOCUMENT face wears — readable type, the
 * glass's appearance honored through the prelude's `--host-*` ear with
 * standalone fallbacks per sky; a face is a projection, never the bytes. */
const FACE_STYLE =
  ":root{--bg:#ffffff;--ink:#1c2128;--muted:#6a737d;--line:#e1e4e8;--panel:#f6f8fa}" +
  "@media (prefers-color-scheme:dark){:root{--bg:#0f1216;--ink:#e6e9ee;--muted:#8b949e;--line:#2b3138;--panel:#161b22}}" +
  "body{margin:0;background:var(--host-background,var(--bg));color:var(--host-ink,var(--ink));font:15px/1.6 system-ui,sans-serif}" +
  "main{max-width:760px;margin:0 auto;padding:24px 20px}h1,h2,h3,h4,h5,h6{line-height:1.3}" +
  "pre{background:var(--host-panel,var(--panel));border:1px solid var(--host-border,var(--line));border-radius:6px;padding:12px;overflow-x:auto}" +
  "code{font:13px/1.5 ui-monospace,monospace}p code,li code,td code{background:var(--host-panel,var(--panel));padding:1px 4px;border-radius:4px}" +
  "blockquote{margin:0;padding:0 0 0 12px;border-left:3px solid var(--host-border,var(--line));color:var(--host-ink-muted,var(--muted))}" +
  "table{border-collapse:collapse}th,td{border:1px solid var(--host-border,var(--line));padding:4px 10px;text-align:left}" +
  "img,video{max-width:100%;border-radius:6px}audio{width:100%;max-width:480px}hr{border:0;border-top:1px solid var(--host-border,var(--line))}a{color:var(--host-accent,#0969da)}" +
  ".meta{color:var(--host-ink-muted,var(--muted));font-size:13px}"

const documentFace = (title: string, body: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>${escapeHtml(title)}</title><style>${FACE_STYLE}</style></head><body><main>${body}</main></body></html>`

const shortId = (id: BlockId): string => `${(id as string).slice(0, 19)}…`

/** §3.7: the name the bytes wore at their door — presentation only. */
const provenanceName = (block: Block): string | undefined => {
  const data = block.provenance.data
  return isJsonObject(data) && typeof data["name"] === "string" && data["name"] !== "" ? data["name"] : undefined
}

/** §12.2: the face of last resort — any block shows as its own record. */
const recordFace = (block: Block): string =>
  documentFace(
    `${block.type} ${shortId(block.id)}`,
    `<p class="meta">${escapeHtml(block.type)} · ${escapeHtml(block.provenance.kind)}</p>` +
      `<pre>${escapeHtml(JSON.stringify(block.payload, null, 1) ?? "")}</pre>`,
  )

const handle = async (deps: HttpDeps, req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const url = new URL(req.url ?? "/", "http://localhost")
  const route = `${req.method} ${url.pathname}`

  if (route === "POST /send") {
    const body = await readBody(req)
    const named = readHeadName(isJsonObject(body) && typeof body["head"] === "string" && body["head"] !== "" ? body["head"] : (ROOT_HEAD as string))
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    let landed
    try {
      landed = await deps.machine.ingressSend(named.head, body)
    } catch (error) {
      if (!isFault(error)) throw error
      return json(res, 400, { fault: error.fault as unknown as JsonValue })
    }
    if (landed.delivery !== undefined) {
      // The message and its content landed; only the delivery failed —
      // the answer separates the two facts instead of undoing the first.
      return json(res, 409, { block: landed.block, head: named.head, fault: landed.delivery as unknown as JsonValue })
    }
    const answer: SendAnswer = { block: landed.block, head: named.head }
    return json(res, 202, answer as unknown as JsonValue)
  }

  // §5.9/§11.14: attachment byte ingress — transport reads the bytes and
  // the declared type; the machine lands them blob-first.
  if (route === "POST /blob") {
    let bytes: Uint8Array
    try {
      bytes = await readBytes(req, BLOB_BODY)
    } catch (error) {
      return json(res, 413, { fault: asFault(error, "blob_too_large") as unknown as JsonValue })
    }
    const declared = (req.headers["content-type"] ?? "").split(";")[0]?.trim() ?? ""
    const mediaType = declared.length === 0 ? "application/octet-stream" : declared
    let held
    try {
      held = await deps.machine.ingressBlob(bytes, mediaType)
    } catch (error) {
      if (!isFault(error)) throw error
      return json(res, 400, { fault: error.fault as unknown as JsonValue })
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
      const held = at.block(ids[i] as BlockId)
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
      // meaning the enclosure — twice on live records (a screen named
      // the delivery's message; then a page's <video> addressed the
      // same id here and played nothing while the model narrated a
      // loop). ONE enclosure is unambiguous and redirects to the
      // descriptor; anything else refuses LISTING the enclosures, so
      // the refusal hands the model the exact addresses it needs.
      if (block.type === MESSAGE_TYPE) {
        const enclosed: JsonValue[] = []
        for (const part of messageParts(block.payload)) {
          if (!isJsonObject(part) || part["kind"] !== "block" || typeof part["block"] !== "string") continue
          const target = at.block(part["block"] as BlockId)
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
              mend:
                enclosed.length === 0
                  ? "a message has no bytes — its face serves at /screen?block=<this id>"
                  : "the message carries several enclosures — address one descriptor id from `enclosed`",
            },
          },
        })
      }
      return json(res, 400, { fault: { code: "bytes_not_blob", detail: { block: id, observed: block.type, mend: "address the blob descriptor block" } } })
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
  // its face is TOTAL: the naming act (`screen/<name>`) already acked
  // ok, so a face that refuses after the lawful act would be the §14.5
  // write-then-brick class surfacing at the glass (a live model named
  // a markdown document and read a 400 off its own screen). The DOOR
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
  if (route === "GET /screen") {
    const note = (status: number, text: string): void => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-cache" })
      res.end(`<!doctype html><meta charset="utf-8"><body style="font:13px system-ui;color:#5b6270;padding:16px">${escapeHtml(text)}</body>`)
    }
    const face = (html: string): void => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-cache" })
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
            const road = `/tree/${encodeURIComponent(id)}/${entry.path.split("/").map(encodeURIComponent).join("/")}`
            return `<li><a href="${road}">${escapeHtml(entry.path)}</a></li>`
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
      // model named an attachment's message under screen/<name> and the
      // face showed the record while the model narrated a player).
      const embeds: string[] = []
      for (const part of messageParts(block.payload)) {
        if (!isJsonObject(part) || part["kind"] !== "block" || typeof part["block"] !== "string") continue
        const linked = part["block"] as BlockId
        const target = at.block(linked)
        if (target === undefined || target.type !== BLOB_TYPE) continue
        let carried
        try {
          carried = decodeBlobRecord(target.payload)
        } catch {
          continue
        }
        const carriedBare = (carried.mediaType.split(";")[0] ?? "").trim().toLowerCase()
        const road = `/bytes?block=${encodeURIComponent(linked as string)}`
        const worn = provenanceName(target)
        if (carriedBare.startsWith("image/")) embeds.push(`<p><img src="${road}" alt="${escapeHtml(worn ?? "")}"></p>`)
        else if (carriedBare.startsWith("video/")) embeds.push(`<p><video controls playsinline src="${road}"></video></p>`)
        else if (carriedBare.startsWith("audio/")) embeds.push(`<p><audio controls src="${road}"></audio></p>`)
        else
          embeds.push(
            `<p class="meta"><a href="/screen?block=${encodeURIComponent(linked as string)}">${escapeHtml(worn ?? shortId(linked))} · ${escapeHtml(carried.mediaType)} · ${carried.size} bytes</a></p>`,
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
      if (textualType(bare)) {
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
          return text(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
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
  // screen holds together without a server. The one tree reader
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
      return json(res, 400, { fault: error.fault as unknown as JsonValue })
    }
    const entry = entries.find((candidate) => candidate.path === path)
    if (entry === undefined) {
      return json(res, 404, { fault: { code: "tree_path_unknown", detail: { path, paths: entries.slice(0, 24).map((e) => e.path) } } })
    }
    const file = at.block(entry.block)
    if (file === undefined || file.type !== BLOB_TYPE) {
      return json(res, 400, { fault: { code: "bytes_not_blob", detail: { block: entry.block, observed: file?.type ?? "missing", mend: "a tree serves blob files only" } } })
    }
    const record = decodeBlobRecord(file.payload)
    const bytes = await deps.blobs.get(record.blob)
    if (bytes === undefined) return json(res, 404, { fault: { code: "blob_bytes_missing", detail: { blob: record.blob } } })
    if (record.mediaType === "text/html" || record.mediaType.startsWith("text/html;")) {
      res.writeHead(200, { "content-type": servedContentType(record.mediaType), "x-content-type-options": "nosniff", "cache-control": "no-cache" })
      res.end(injectPrelude(Buffer.from(bytes).toString("utf8")))
      return
    }
    res.writeHead(200, {
      "content-type": servedContentType(record.mediaType),
      "x-content-type-options": "nosniff",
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
    const page: ProcessesPage = { head: named.head, processes: deps.machine.liveProcesses(named.head) }
    return json(res, 200, page as unknown as JsonValue)
  }

  // §8.4/§10.6: the head's folded StoreView served whole — identities
  // only, the machine's ONE fold, so no surface ever re-folds the
  // chain and two folds can never disagree.
  if (route === "GET /store") {
    const named = readHeadParam(url)
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    const at = await deps.records.snapshot()
    const state = at.head(named.head)
    if (state === undefined) return json(res, 404, { fault: { code: HEAD_UNKNOWN, detail: { head: named.head } } })
    const view = foldStoreView((id: BlockId) => at.block(id), state.tip)
    const entries = inCanonicalKeyOrder(view).map((entry) => ({ key: entry.key as string, block: entry.block as string }))
    const page: StorePage = { head: named.head, entries }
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
      const view = foldStoreView((b: BlockId) => at.block(b), head.tip)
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
        return json(res, 404, { fault: failure as unknown as JsonValue })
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
      return json(res, 404, { fault: failure as unknown as JsonValue })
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
      return json(res, 413, { fault: asFault(error, "bundle_too_large") as unknown as JsonValue })
    }
    let bundle: ReturnType<typeof decodeBundle>
    try {
      bundle = decodeBundle(body)
    } catch (error) {
      return json(res, 400, { fault: asFault(error, "bundle_undecodable") as unknown as JsonValue })
    }
    let landed
    try {
      landed = await deps.machine.ingressClosure(bundle, named?.head)
    } catch (error) {
      return json(res, 400, { fault: asFault(error, "bundle_refused") as unknown as JsonValue })
    }
    if (landed.delivery !== undefined) {
      // The closure landed; only the delivery failed — the response
      // separates the two facts instead of undoing the first.
      return json(res, 409, { roots: [...landed.roots], fault: landed.delivery as unknown as JsonValue })
    }
    const answer: ClosureAnswer = { roots: landed.roots, ...(landed.delivered === undefined ? {} : { delivered: landed.delivered }) }
    return json(res, 200, answer as unknown as JsonValue)
  }

  // §10.8: a surface announces what it is and can render — a runtime
  // register, never a record; restart forgets and surfaces re-announce.
  if (route === "POST /surface") {
    const body = await readBody(req)
    if (!isJsonObject(body) || typeof body["surface"] !== "string" || typeof body["statement"] !== "string" || body["surface"].length === 0) {
      return json(res, 400, { fault: { code: "surface_invalid", detail: { expected: "{ surface, statement }" } } })
    }
    deps.machine.announceSurface(body["surface"], body["statement"])
    return json(res, 202, { surface: body["surface"] })
  }

  if (route === "POST /interrupt") {
    const body = await readBody(req)
    if (!isJsonObject(body) || typeof body["head"] !== "string") {
      return json(res, 400, { fault: { code: "interrupt_invalid", detail: { expected: "{ head }" } } })
    }
    const named = readHeadName(body["head"])
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    await deps.machine.interrupt(named.head)
    return json(res, 202, { head: named.head })
  }

  if (route === "GET /heads") {
    const at = await deps.records.snapshot()
    const heads: HeadEntry[] = at
      .headsInNameOrder()
      .map((head) => ({ name: head.name, tip: head.tip, epoch: head.epoch, status: head.status, queued: head.inputQueue.length }))
    // §5.13: the record line rides the one index door — the identity a
    // surface scopes its glass-local memory to.
    const page: HeadsPage = { line: deps.records.line, heads }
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
      const linked = at.block(id as BlockId)
      if (linked === undefined) return
      referenced[id] = { id: linked.id, type: linked.type, payload: linked.payload, provenance: linked.provenance }
      addPartReferences(linked, depth)
    }
    // §9.4: the page is the head's VISIBLE trajectory — the first-parent
    // history back to its exclusive `window/after` boundary, the same
    // one derivation and fold composition uses. A spawned head's chain
    // runs through the spawner's whole past by construction (§13.3);
    // a door that walked to the root served main's record as the
    // child's own on a live glass.
    const reader = (id: BlockId) => at.block(id)
    const boundary = windowBoundaryOf(foldStoreView(reader, state.tip))
    for (const block of foldWindow(reader, state.tip, boundary, undefined)) {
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
    const page: RecordPage = { head: name, status: state.status, record: chain, queue, referenced }
    return json(res, 200, page as unknown as JsonValue)
  }

  if (route === "GET /activity") {
    const named = readHeadParam(url)
    if ("fault" in named) return json(res, 400, { fault: named.fault })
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
    const head = { name: named.head as string, usage: foldTrajectoryUsage((id: BlockId) => at.block(id), state.tip) }
    const meter = deps.meter === undefined ? null : deps.meter.reading()
    return json(res, 200, { line: deps.records.line, meter, record, head } as unknown as JsonValue)
  }

  if (route === "GET /events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" })
    res.flushHeaders() // the stream is open now, not at the first notice
    const unsubscribe = deps.machine.observation.subscribe((notice) => {
      // §10.6: a subscriber that stops reading severs instead of
      // growing the machine — every unread notice waits in process
      // memory and the delta stream makes that unbounded. SSE's own
      // contract is reconnect-and-resync (§10.7: a `state` notice
      // restates the register whole), so the door drops the laggard
      // and EventSource reconnects by itself.
      if (res.writableLength > SSE_BUFFER_CAP) {
        res.destroy() // 'close' fires and unsubscribes
        return
      }
      const line: Notice = notice
      res.write(`data: ${JSON.stringify(line)}\n\n`)
    })
    req.on("close", unsubscribe)
    return
  }

  json(res, 404, { fault: { code: "route_unknown", detail: { route } } })
}
