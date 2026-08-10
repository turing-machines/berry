import { createServer } from "node:http"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import { asFault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import { blockIdFromText } from "../core/codec.ts"
import { decodeBlobRecord } from "../core/blob.ts"
import { decodeBundle, encodeBundle, rootsOf } from "../core/bundle.ts"
import { Block, BLOB_TYPE, MESSAGE_TYPE } from "../core/block.ts"
import type { HeadName } from "../core/names.ts"
import { headNameFrom, ROOT_HEAD } from "../core/names.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Log, Redactor } from "../ports/log.ts"
import { redactJson, SILENT } from "../ports/log.ts"
import type { Machine } from "../machine/machine.ts"

/**
 * The HTTP surface: external ingress enqueues through Machine and
 * synthesizes no call (§7.2); reads serve committed records and the
 * observation channel; byte egress is Machine's one read-only outward
 * door (§10.6) — addressed blocks, blob bytes and closure bundles
 * (§5.6), no writes, no authority.
 */
export type HttpDeps = Readonly<{
  records: RecordStore
  blobs: BlobStore
  machine: Machine
  port: number
  /** Browser origins granted beside the loopback ones; the door refuses
   * every other cross-origin page whole — reads and writes alike. */
  allowedOrigins?: readonly string[]
  /** §12.2/§18.2: the door's scrub — external input is redacted before
   * it becomes an immutable block; unwired, input lands as sent. */
  redact?: Redactor
  /** §18.3: the `server.http` channel — method, path, status, ms;
   * unwired says nothing. */
  log?: Log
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

/** §12.2: the door's scrub — a page report larger than this refuses
 * rather than half-lands. */
const EVENT_CAP = 64 * 1024

const json = (res: ServerResponse, status: number, body: JsonValue): void => {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify(body))
}

const readBytes = async (req: IncomingMessage): Promise<Uint8Array> => {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return new Uint8Array(Buffer.concat(chunks))
}

const readBody = async (req: IncomingMessage): Promise<JsonValue> => {
  const text = Buffer.from(await readBytes(req)).toString("utf8")
  return text.length === 0 ? {} : (JSON.parse(text) as JsonValue)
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
const readHeadName = (text: string): Readonly<{ head: HeadName }> | Readonly<{ fault: JsonValue }> => {
  try {
    return { head: headNameFrom(text) }
  } catch (error) {
    return { fault: asFault(error, "head_name_invalid") as unknown as JsonValue }
  }
}

/**
 * The one reading of a send body: `text` lands as one text part; a
 * screen act (§12.2) lands as one `user` message with one JSON part —
 * `screen` naming the source block, `event` carrying the page's report —
 * scrubbed at the door and refused rather than half-landed: an unknown
 * source block or an oversized report never enters the queue.
 */
const sendPayload = async (
  deps: HttpDeps,
  body: JsonValue,
): Promise<Readonly<{ value: JsonValue }> | Readonly<{ fault: JsonValue }>> => {
  if (isJsonObject(body) && typeof body["text"] === "string") {
    return { value: { role: "user", parts: [{ kind: "text", text: body["text"] }] } }
  }
  if (isJsonObject(body) && body["screen"] !== undefined) {
    const screen = typeof body["screen"] === "string" ? readBlockId(body["screen"]) : undefined
    const event = body["event"]
    if (screen === undefined || event === undefined) {
      return { fault: { code: "screen_act_invalid", detail: { expected: "{ head?, screen: sha256:<hex>, event }" } } }
    }
    const at = await deps.records.snapshot()
    if (at.block(screen) === undefined) {
      return { fault: { code: "screen_act_invalid", detail: { screen, mend: "the screen must name a committed source block" } } }
    }
    if (JSON.stringify(event).length > EVENT_CAP) {
      return { fault: { code: "screen_act_invalid", detail: { cap: EVENT_CAP, mend: "the page's report exceeds the door's cap" } } }
    }
    return { value: { role: "user", parts: [{ kind: "json", value: { screen, event } }] } }
  }
  return { fault: { code: "send_invalid", detail: { expected: "{ head?, text } | { head?, screen, event }" } } }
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
    void handle(deps, req, res).catch((error) => json(res, 500, { fault: asFault(error, "server_failed") as unknown as JsonValue }))
  })
  await new Promise<void>((resolve) => server.listen(deps.port, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : deps.port
  return {
    port,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  }
}

const handle = async (deps: HttpDeps, req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const url = new URL(req.url ?? "/", "http://localhost")
  const route = `${req.method} ${url.pathname}`

  if (route === "POST /send") {
    const body = await readBody(req)
    const named = readHeadName(isJsonObject(body) && typeof body["head"] === "string" ? body["head"] : (ROOT_HEAD as string))
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    const payload = await sendPayload(deps, body)
    if ("fault" in payload) return json(res, 400, { fault: payload.fault })
    const block = Block.create({
      type: MESSAGE_TYPE,
      // §12.2/§18.2: scrubbed at the door — external input becomes an
      // immutable block only after the composition redactor walked it.
      payload: redactJson(deps.redact, payload.value),
      provenance: { kind: "adapter", data: { via: "http" } },
      parents: [],
    })
    await deps.records.commit({ blocks: [block], applyRefs: [], headChanges: [] })
    await deps.machine.send(named.head, { block: block.id })
    return json(res, 202, { block: block.id, head: named.head })
  }

  // §10.6: byte egress — one addressed block as its stored value.
  if (route === "GET /block") {
    const id = readBlockId(url.searchParams.get("block"))
    if (id === undefined) return json(res, 400, { fault: { code: "address_invalid", detail: { expected: "?block=sha256:<hex>" } } })
    const at = await deps.records.snapshot()
    const block = at.block(id)
    if (block === undefined) return json(res, 404, { fault: { code: "block_unknown", detail: { block: id } } })
    return json(res, 200, { id: block.id, type: block.type, payload: block.payload, provenance: block.provenance as unknown as JsonValue, parents: [...block.parents] })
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
      return json(res, 400, { fault: { code: "bytes_not_blob", detail: { block: id, observed: block.type, mend: "address the blob descriptor block" } } })
    }
    const record = decodeBlobRecord(block.payload)
    const bytes = await deps.blobs.get(record.blob)
    if (bytes === undefined) return json(res, 404, { fault: { code: "blob_bytes_missing", detail: { blob: record.blob } } })
    res.writeHead(200, { "content-type": record.mediaType, "content-length": bytes.byteLength })
    res.end(Buffer.from(bytes))
    return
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

  // §5.6/§5.9: bundle ingress — a closure lands as one blocks-only
  // commit, blob bytes durable first. Inert by law: no Head, no name,
  // no scheduled work. Undecodable or unlawful refuses whole — nothing
  // half-lands; the response names the closure's roots, a view the
  // blocks themselves define. A `?head=` in the request asks for
  // delivery on top of the landing (§5.6/§7.1): the door minted a
  // silent arrival once — the roots went to the HTTP caller alone and
  // the trajectory held no evidence a closure existed — so delivery
  // metadata becomes its own block naming the roots as parts, enqueued
  // through the one ingress path. Content stays inert; the notice is
  // evidence, never an act.
  if (route === "POST /closure") {
    const requested = url.searchParams.get("head")
    const named = requested === null ? undefined : readHeadName(requested)
    if (named !== undefined && "fault" in named) return json(res, 400, { fault: named.fault })
    const body = await readBytes(req)
    let bundle: ReturnType<typeof decodeBundle>
    try {
      bundle = decodeBundle(body)
    } catch (error) {
      return json(res, 400, { fault: asFault(error, "bundle_undecodable") as unknown as JsonValue })
    }
    const roots = rootsOf(bundle.blocks)
    // Ingress hygiene, not law: re-admission is idempotent (§5.3), so
    // the commit carries only blocks the store has not seen — repeated
    // imports never grow the log by what it already holds.
    const at = await deps.records.snapshot()
    const fresh = bundle.blocks.filter((block) => at.block(block.id) === undefined)
    const notice =
      named === undefined
        ? undefined
        : Block.create({
            type: MESSAGE_TYPE,
            payload: {
              role: "user",
              parts: [
                {
                  kind: "text",
                  text: `A closure bundle arrived through the byte door: ${bundle.blocks.length} blocks (${bundle.blocks.length - fresh.length} already present). It landed inert — no name, no binding, no head references it. Its roots follow as parts.`,
                },
                ...roots.map((root) => ({ kind: "block", block: root })),
              ],
            },
            provenance: { kind: "adapter", data: { via: "http" } },
            parents: [...roots],
          })
    try {
      for (const entry of bundle.blobs) await deps.blobs.put(entry.bytes)
      await deps.records.commit({ blocks: notice === undefined ? fresh : [...fresh, notice], applyRefs: [], headChanges: [] })
    } catch (error) {
      return json(res, 400, { fault: asFault(error, "bundle_refused") as unknown as JsonValue })
    }
    if (notice === undefined || named === undefined || "fault" in named) return json(res, 200, { roots: [...roots] })
    try {
      await deps.machine.send(named.head, { block: notice.id })
    } catch (error) {
      // The closure landed; only the delivery failed — the response
      // separates the two facts instead of undoing the first.
      return json(res, 409, { roots: [...roots], fault: asFault(error, "delivery_refused") as unknown as JsonValue })
    }
    return json(res, 200, { roots: [...roots], delivered: { head: named.head as string, block: notice.id } })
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
    const heads: JsonValue[] = []
    for await (const head of deps.records.listHeads(at)) {
      heads.push({ name: head.name, tip: head.tip, epoch: head.epoch, status: head.status, queued: head.inputQueue.length })
    }
    return json(res, 200, { heads })
  }

  if (route === "GET /record") {
    const named = readHeadName(url.searchParams.get("head") ?? (ROOT_HEAD as string))
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    const name = named.head
    const at = await deps.records.snapshot()
    const state = await deps.records.getHead(at, name)
    if (state === undefined) return json(res, 404, { fault: { code: "head_unknown", detail: { head: name } } })
    const chain: JsonValue[] = []
    const referenced: { [id: string]: JsonValue } = {}
    let cursor = state.tip as string | undefined
    while (cursor !== undefined) {
      const block = at.block(cursor as never)
      if (block === undefined) break
      chain.unshift({ id: block.id, type: block.type, payload: block.payload, provenance: block.provenance })
      for (const parent of block.parents.slice(1)) {
        const linked = at.block(parent)
        if (linked !== undefined && referenced[parent] === undefined) {
          referenced[parent] = { id: linked.id, type: linked.type, payload: linked.payload, provenance: linked.provenance }
        }
      }
      cursor = block.parents[0]
    }
    return json(res, 200, { head: name, status: state.status, queued: state.inputQueue.length, record: chain, referenced })
  }

  if (route === "GET /activity") {
    const named = readHeadName(url.searchParams.get("head") ?? (ROOT_HEAD as string))
    if ("fault" in named) return json(res, 400, { fault: named.fault })
    return json(res, 200, deps.machine.observation.activityOf(named.head) as unknown as JsonValue)
  }

  if (route === "GET /events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" })
    const unsubscribe = deps.machine.observation.subscribe((notice) => {
      res.write(`data: ${JSON.stringify(notice)}\n\n`)
    })
    req.on("close", unsubscribe)
    return
  }

  json(res, 404, { fault: { code: "route_unknown", detail: { route } } })
}
