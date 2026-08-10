import { createServer } from "node:http"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import { asFault, fault } from "../core/fault.ts"
import type { BlobId, BlockId, Bytes } from "../core/codec.ts"
import { blobIdFromText, blockIdFromText, CODEC } from "../core/codec.ts"
import { decodeBlobRecord, MAX_MEDIA_TYPE } from "../core/blob.ts"
import { decodeBundle, encodeBundle, rootsOf } from "../core/bundle.ts"
import { Block, BLOB_TYPE, MESSAGE_TYPE } from "../core/block.ts"
import { decodeMessage } from "../core/message.ts"
import type { BindingView } from "../core/binding-view.ts"
import { classifyKey, foldBindingView, readSettledBinding } from "../core/binding-view.ts"
import type { BindingKey, HeadName } from "../core/names.ts"
import { headNameFrom, ROOT_HEAD } from "../core/names.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Log, Redactor } from "../ports/log.ts"
import { redactJson, SILENT } from "../ports/log.ts"
import type { Machine } from "../machine/machine.ts"

/**
 * The HTTP surface: external ingress enqueues through Machine and
 * synthesizes no call (§7.2); attachment bytes land blob-first through
 * POST /blob and a send references them as pinned descriptors — an
 * attachment that decodes as a closure bundle is closure ingress with
 * the message as its arrival evidence (§5.6), one mechanism for every
 * door; reads serve committed records and the observation channel; byte
 * egress is Machine's one read-only outward door (§10.6) — addressed
 * blocks, blob bytes and closure bundles, no writes, no authority.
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

/** §5.9/§11.14: attachment byte ingress refuses an upload larger than
 * this rather than half-holds it — the cap is stated in the refusal. */
const BLOB_CAP = 128 * 1024 * 1024

/** One send carries at most this many attachments — a gallery, not a
 * transfer protocol; a closure moves any number of blocks as one. */
const ATTACHMENT_CAP = 16

const MAX_ATTACHMENT_NAME = 160

/** The one scrub of an attachment's declared name: control characters
 * drop, length caps — presentation metadata, never identity (§3.7). */
const scrubAttachmentName = (text: string): string =>
  [...text]
    .filter((c) => (c.codePointAt(0) ?? 0) >= 0x20)
    .join("")
    .slice(0, MAX_ATTACHMENT_NAME)

const json = (res: ServerResponse, status: number, body: JsonValue): void => {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify(body))
}

const readBytes = async (req: IncomingMessage, cap?: number): Promise<Uint8Array> => {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    total += (chunk as Buffer).byteLength
    if (cap !== undefined && total > cap) {
      throw fault("blob_too_large", { cap, mend: "split the content, or move it as a closure of smaller blobs" })
    }
    chunks.push(chunk as Buffer)
  }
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
 * §5.6/§7.1: the one composer of closure arrival evidence — whichever
 * door lands a closure with delivery composes the same parts: one JSON
 * part carrying the counts, the roots, the wiring the arrival brought
 * and the adoption teaching, then the roots as block parts (projection
 * gives them natures). The note teaches the adoption gesture beside the
 * inertness — told just "no binding", a live machine rebuilt from
 * scratch a tool whose working implementation sat addressable inside
 * the closure it had just received. The wiring listing exists for the
 * sequel: a machine taught adoption in the abstract still reran its
 * standing create ritual and retyped a script it had read three times —
 * the record must cost one read, not a hunt through the chain.
 */
/** Wiring identity (§5.6): two binding records mean the same wiring when
 * their value and address encode identically under the one canonical
 * codec — never when their record blocks coincide, because a divergent
 * twin of the local seed re-records identical wiring under fresh IDs. */
const wiringText = (value: JsonValue | undefined, address: JsonValue | undefined): string =>
  CODEC.text({ value: value ?? null, address: address ?? null })

const closureArrivalParts = (
  all: readonly Block[],
  fresh: readonly Block[],
  roots: readonly BlockId[],
  standing: BindingView | undefined,
): JsonValue[] => {
  // §9.2 semantics over the arrival's own blocks: the one settled-record
  // reader, folded in closure order — later shadows earlier, null
  // removes — over the blocks the store had not seen. A binding is
  // trajectory-local and never takes effect from an import; the listing
  // names the evidence, never applies it. It lists ADOPTABLE wiring the
  // delivery head does not already hold: `window/after` never enters (a
  // position on its own trajectory, not wiring — re-emitting a foreign
  // boundary is refused at the write, §9.8), and a record whose wiring
  // already stands identically on the head is a no-op the note must not
  // invite — a re-imported twin of the local seed listed five standing
  // tools on a live tape.
  const byId = new Map<string, Block>(all.map((block) => [block.id as string, block]))
  const decided = new Map<string, Readonly<{ key: BindingKey; wiring: string; block: string; target?: string }>>()
  for (const block of fresh) {
    const record = readSettledBinding(block, (id) => byId.get(id))
    if (record === undefined) continue
    if (record.value === null) decided.delete(record.key as string)
    else {
      // §8: the record's call pinned its resolution in targets — the one
      // truth of what the source wiring ran. A movable name inside the
      // record does not travel (refs never apply from imports), and a
      // live machine handed only the name hunted the filesystem and
      // rewrote a program the closure carried; the entry states the pin.
      const message = decodeMessage(block.payload)
      const callBlock = message.role === "tool_result" ? byId.get(message.call as string) : undefined
      const callMessage = callBlock !== undefined && callBlock.type === MESSAGE_TYPE ? decodeMessage(callBlock.payload) : undefined
      const target =
        callMessage !== undefined && callMessage.role === "tool_call" && callMessage.targets !== null
          ? callMessage.targets["address"]
          : undefined
      decided.set(record.key as string, {
        key: record.key,
        wiring: wiringText(record.value as JsonValue | undefined, record.address as unknown as JsonValue | undefined),
        block: block.id as string,
        ...(target === undefined ? {} : { target: target as string }),
      })
    }
  }
  const bindings: JsonValue[] = []
  for (const entry of [...decided.values()].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    if (classifyKey(entry.key).kind === "window-after") continue
    const held = standing?.get(entry.key)
    if (held !== undefined && wiringText(held.value as JsonValue | undefined, held.address as unknown as JsonValue | undefined) === entry.wiring) continue
    bindings.push({ key: entry.key as string, record: entry.block, ...(entry.target === undefined ? {} : { target: entry.target }) })
  }
  return [
    {
      kind: "json",
      value: {
        closure: { blocks: all.length, present: all.length - fresh.length, roots: [...roots] },
        ...(bindings.length === 0 ? {} : { bindings }),
        note:
          "A closure bundle landed inert — no name, no binding, no head references it — " +
          "but every block inside is addressable: sys_read a root to open its chain, and " +
          "adopt content by addressing it (sys_ref names a block, sys_bind wires a tool), " +
          "never by rebuilding what the closure already carries. The roots follow as parts." +
          (bindings.length === 0
            ? ""
            : " Binding records rode inside, listed under bindings. A binding is trajectory-local " +
              "and never takes effect from an import: sys_read a record and re-emit its shape " +
              "as your own sys_bind to adopt the wiring. An entry's target names the " +
              "implementation block the source wiring ran — a movable name inside a record does " +
              "not travel: sys_ref the target under your own name, then bind address to that name."),
      },
    },
    ...roots.map((root) => ({ kind: "block", block: root }) as JsonValue),
  ]
}

/** What one send composes beyond its message: attachment descriptors and
 * fresh closure blocks to commit first, inner bundle blob bytes to make
 * durable first (§5.9), and the exposed part ids that become parents
 * (§4.7). */
type SendComposition = Readonly<{
  payload: JsonValue
  blocks: readonly Block[]
  blobs: readonly Readonly<{ blob: BlobId; bytes: Bytes }>[]
  parents: readonly BlockId[]
}>

/** One declared attachment, read charitably but refused pointedly: the
 * upload's own answer supplies every field, so a defect is the caller's
 * drift and the refusal names the exact index and mend. */
const readAttachment = (
  entry: JsonValue,
  at: number,
): Readonly<{ blob: BlobId; mediaType: string; name?: string; size: number }> => {
  if (!isJsonObject(entry)) {
    throw fault("attachment_invalid", { at, expected: "{ blob, mediaType, size, name? }", observed: typeof entry })
  }
  const mediaType = entry["mediaType"]
  const size = entry["size"]
  const name = entry["name"]
  if (typeof mediaType !== "string" || mediaType.length === 0 || mediaType.length > MAX_MEDIA_TYPE) {
    throw fault("attachment_invalid", { at, expected: `mediaType: 1..${MAX_MEDIA_TYPE} chars`, observed: typeof mediaType })
  }
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
    throw fault("attachment_invalid", { at, expected: "size: non-negative integer", observed: typeof size })
  }
  if (name !== undefined && typeof name !== "string") {
    throw fault("attachment_invalid", { at, expected: "name: string, or absent", observed: typeof name })
  }
  const scrubbed = name === undefined ? undefined : scrubAttachmentName(name)
  return {
    blob: blobIdFromText(typeof entry["blob"] === "string" ? entry["blob"] : ""),
    mediaType,
    size,
    ...(scrubbed === undefined || scrubbed.length === 0 ? {} : { name: scrubbed }),
  }
}

/**
 * The one reading of a send body (§7.2): `text` lands as one text part;
 * `attachments` land as pinned blob descriptors minted at the door —
 * bytes uploaded through POST /blob first, the declared name riding as
 * descriptor provenance (§3.7); an attachment whose bytes decode as a
 * closure bundle is closure ingress (§5.6) and the message itself is
 * the arrival evidence — the same one mechanism as POST /closure, never
 * a second; a screen act (§12.2) lands as one `user` message with one
 * JSON part. Everything refuses whole rather than half-lands: unknown
 * bytes, a size the bytes contradict, an oversized report — none enters
 * the queue.
 */
const composeSend = async (
  deps: HttpDeps,
  body: JsonValue,
  head: HeadName,
): Promise<Readonly<{ value: SendComposition }> | Readonly<{ fault: JsonValue }>> => {
  if (!isJsonObject(body)) {
    return { fault: { code: "send_invalid", detail: { expected: "{ head?, text?, attachments? } | { head?, screen, event }" } } }
  }
  if (body["screen"] !== undefined) {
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
    return { value: { payload: { role: "user", parts: [{ kind: "json", value: { screen, event } }] }, blocks: [], blobs: [], parents: [] } }
  }

  const text = typeof body["text"] === "string" ? body["text"] : ""
  const declared = body["attachments"]
  const parts: JsonValue[] = text.length === 0 ? [] : [{ kind: "text", text }]
  const blocks: Block[] = []
  const blobs: Readonly<{ blob: BlobId; bytes: Bytes }>[] = []
  const parents: BlockId[] = []

  if (declared !== undefined) {
    if (!Array.isArray(declared) || declared.length === 0 || declared.length > ATTACHMENT_CAP) {
      return { fault: { code: "attachment_invalid", detail: { expected: `1..${ATTACHMENT_CAP} attachments`, observed: Array.isArray(declared) ? declared.length : typeof declared } } }
    }
    const at = await deps.records.snapshot()
    const composed = new Set<string>()
    const admit = (block: Block): void => {
      if (composed.has(block.id)) return
      composed.add(block.id)
      blocks.push(block)
    }
    // §5.6: the delivery head's standing view, folded once and only when
    // a bundle actually arrives — the listing filter compares wiring
    // against it. An unknown head filters nothing; delivery answers that
    // separately.
    let standing: BindingView | undefined
    let standingFolded = false
    const standingView = async (): Promise<BindingView | undefined> => {
      if (!standingFolded) {
        standingFolded = true
        const headState = await deps.records.getHead(at, head)
        standing = headState === undefined ? undefined : foldBindingView((id) => at.block(id), headState.tip)
      }
      return standing
    }
    for (const [index, entry] of declared.entries()) {
      let attachment: ReturnType<typeof readAttachment>
      try {
        attachment = readAttachment(entry as JsonValue, index)
      } catch (error) {
        return { fault: asFault(error, "attachment_invalid") as unknown as JsonValue }
      }
      const bytes = await deps.blobs.get(attachment.blob)
      if (bytes === undefined) {
        return { fault: { code: "attachment_unknown", detail: { at: index, blob: attachment.blob, mend: "upload the bytes through POST /blob first" } } }
      }
      if (bytes.byteLength !== attachment.size) {
        // §3.7: the descriptor claims, the bytes decide.
        return { fault: { code: "blob_size_mismatch", detail: { at: index, blob: attachment.blob, expected: bytes.byteLength, observed: attachment.size } } }
      }
      let bundle: ReturnType<typeof decodeBundle> | undefined
      try {
        bundle = decodeBundle(bytes)
      } catch {
        bundle = undefined // not a closure — ordinary media; the bytes decide, never a flag
      }
      if (bundle !== undefined) {
        // §5.6: closure ingress through the send door — content lands
        // inert, the message is the arrival evidence, one mechanism.
        const fresh = bundle.blocks.filter((block) => at.block(block.id) === undefined)
        for (const block of fresh) admit(block)
        blobs.push(...bundle.blobs)
        const roots = rootsOf(bundle.blocks)
        parts.push(...closureArrivalParts(bundle.blocks, fresh, roots, await standingView()))
        parents.push(...roots)
        continue
      }
      const descriptor = Block.create({
        type: BLOB_TYPE,
        payload: { blob: attachment.blob, mediaType: attachment.mediaType, size: attachment.size },
        // §3.7: the name the bytes wore at the door rides as provenance —
        // presentation metadata readers surface, never identity.
        provenance: { kind: "adapter", data: { via: "http", ...(attachment.name === undefined ? {} : { name: attachment.name }) } },
        parents: [],
      })
      admit(descriptor)
      parts.push({ kind: "block", block: descriptor.id })
      parents.push(descriptor.id)
    }
  }

  if (parts.length === 0) {
    return { fault: { code: "send_invalid", detail: { expected: "{ head?, text?, attachments? } | { head?, screen, event }", mend: "a send carries text, attachments or both" } } }
  }
  return { value: { payload: { role: "user", parts }, blocks, blobs, parents } }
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
    const composed = await composeSend(deps, body, named.head)
    if ("fault" in composed) return json(res, 400, { fault: composed.fault })
    const block = Block.create({
      type: MESSAGE_TYPE,
      // §12.2/§18.2: scrubbed at the door — external input becomes an
      // immutable block only after the composition redactor walked it.
      payload: redactJson(deps.redact, composed.value.payload),
      provenance: { kind: "adapter", data: { via: "http" } },
      // §4.7: every exposed part id is a direct parent — descriptors and
      // closure roots attach here, so the message commits with its graph.
      parents: [...composed.value.parents],
    })
    try {
      // §5.9: blob bytes durable before the commit referencing them.
      for (const entry of composed.value.blobs) await deps.blobs.put(entry.bytes)
      await deps.records.commit({ blocks: [...composed.value.blocks, block], applyRefs: [], headChanges: [] })
    } catch (error) {
      return json(res, 400, { fault: asFault(error, "send_refused") as unknown as JsonValue })
    }
    try {
      await deps.machine.send(named.head, { block: block.id })
    } catch (error) {
      // The message and its content landed; only the delivery failed —
      // the answer separates the two facts instead of undoing the first.
      return json(res, 409, { block: block.id, head: named.head, fault: asFault(error, "delivery_refused") as unknown as JsonValue })
    }
    return json(res, 202, { block: block.id, head: named.head })
  }

  // §5.9/§11.14: attachment byte ingress — bytes land blob-first and stay
  // unreferenced until a send references them, so an abandoned upload
  // leaves at worst an unreferenced blob. The answer states what the
  // machine now holds; bytes that decode as a closure bundle carry that
  // reading too — pure detection, nothing lands until the send.
  if (route === "POST /blob") {
    let bytes: Uint8Array
    try {
      bytes = await readBytes(req, BLOB_CAP)
    } catch (error) {
      return json(res, 413, { fault: asFault(error, "blob_too_large") as unknown as JsonValue })
    }
    const declared = (req.headers["content-type"] ?? "").split(";")[0]?.trim() ?? ""
    const mediaType = declared.length === 0 ? "application/octet-stream" : declared
    if (mediaType.length > MAX_MEDIA_TYPE) {
      return json(res, 400, { fault: { code: "media_type_invalid", detail: { cap: MAX_MEDIA_TYPE, observed: mediaType.length } } })
    }
    const blob = await deps.blobs.put(bytes)
    const answer: { [key: string]: JsonValue } = { blob, mediaType, size: bytes.byteLength }
    try {
      const bundle = decodeBundle(bytes)
      answer["closure"] = { blocks: bundle.blocks.length, roots: [...rootsOf(bundle.blocks)] }
    } catch {
      // not a closure — ordinary bytes
    }
    return json(res, 200, answer)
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
    // §3.7: the name the bytes wore at their door rides as descriptor
    // provenance — a download keeps it, presentation only.
    const data = block.provenance.data
    const name = isJsonObject(data) && typeof data["name"] === "string" ? data["name"].replace(/["\\\r\n]/g, "") : undefined
    // The address is the content hash, so the bytes are immutable and
    // cacheable forever; Range answers the slice so media surfaces can
    // seek without refetching the whole blob.
    const headers = {
      "content-type": record.mediaType,
      "cache-control": "public, max-age=31536000, immutable",
      "accept-ranges": "bytes",
      ...(name === undefined || name.length === 0 ? {} : { "content-disposition": `inline; filename="${name}"` }),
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
    let notice: Block | undefined
    if (named !== undefined && !("fault" in named)) {
      const headState = await deps.records.getHead(at, named.head)
      const standing = headState === undefined ? undefined : foldBindingView((id) => at.block(id), headState.tip)
      notice = Block.create({
        type: MESSAGE_TYPE,
        // §5.6/§7.1: the one arrival-evidence composer — the same parts
        // a send carrying a bundle attachment lands, never a second
        // shape for the same fact.
        payload: {
          role: "user",
          parts: closureArrivalParts(bundle.blocks, fresh, roots, standing),
        },
        provenance: { kind: "adapter", data: { via: "http" } },
        parents: [...roots],
      })
    }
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
    // References resolve transitively through message block parts, depth
    // bounded: a landing wraps the sent message, whose parts pin the
    // attachment descriptors and closure roots — the surface renders the
    // whole reference without a second round trip.
    const REFERENCE_DEPTH = 3
    const addReference = (id: string, depth: number): void => {
      if (depth > REFERENCE_DEPTH || referenced[id] !== undefined) return
      const linked = at.block(id as never)
      if (linked === undefined) return
      referenced[id] = { id: linked.id, type: linked.type, payload: linked.payload, provenance: linked.provenance }
      if (linked.type !== MESSAGE_TYPE || !isJsonObject(linked.payload)) return
      const parts = linked.payload["parts"]
      if (!Array.isArray(parts)) return
      for (const part of parts) {
        if (isJsonObject(part) && part["kind"] === "block" && typeof part["block"] === "string") {
          addReference(part["block"], depth + 1)
        }
      }
    }
    let cursor = state.tip as string | undefined
    while (cursor !== undefined) {
      const block = at.block(cursor as never)
      if (block === undefined) break
      chain.unshift({ id: block.id, type: block.type, payload: block.payload, provenance: block.provenance })
      for (const parent of block.parents.slice(1)) addReference(parent, 1)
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
