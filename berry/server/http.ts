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
import { headNameFrom } from "../core/names.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Log } from "../ports/log.ts"
import { SILENT } from "../ports/log.ts"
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
  /** §18.3: the `server.http` channel — method, path, status, ms;
   * unwired says nothing. */
  log?: Log
}>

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
    // The surface is cross-origin by construction (the app dev server owns
    // its own port); this door grants no authority, so origin narrows
    // nothing — every response says so once, here.
    res.setHeader("access-control-allow-origin", "*")
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type" })
      res.end()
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
    const head = headNameFrom(isJsonObject(body) && typeof body["head"] === "string" ? body["head"] : "main")
    const payload = await sendPayload(deps, body)
    if ("fault" in payload) return json(res, 400, { fault: payload.fault })
    const block = Block.create({
      type: MESSAGE_TYPE,
      payload: payload.value,
      provenance: { kind: "adapter", data: { via: "http" } },
      parents: [],
    })
    await deps.records.commit({ blocks: [block], applyRefs: [], headChanges: [] })
    await deps.machine.send(head, { block: block.id })
    return json(res, 202, { block: block.id, head })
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
  // blocks themselves define.
  if (route === "POST /closure") {
    const body = await readBytes(req)
    let bundle: ReturnType<typeof decodeBundle>
    try {
      bundle = decodeBundle(body)
    } catch (error) {
      return json(res, 400, { fault: asFault(error, "bundle_undecodable") as unknown as JsonValue })
    }
    try {
      for (const entry of bundle.blobs) await deps.blobs.put(entry.bytes)
      await deps.records.commit({ blocks: [...bundle.blocks], applyRefs: [], headChanges: [] })
    } catch (error) {
      return json(res, 400, { fault: asFault(error, "bundle_refused") as unknown as JsonValue })
    }
    return json(res, 200, { roots: [...rootsOf(bundle.blocks)] })
  }

  if (route === "POST /interrupt") {
    const body = await readBody(req)
    if (!isJsonObject(body) || typeof body["head"] !== "string") {
      return json(res, 400, { fault: { code: "interrupt_invalid", detail: { expected: "{ head }" } } })
    }
    await deps.machine.interrupt(headNameFrom(body["head"]))
    return json(res, 202, { head: body["head"] })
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
    const name = headNameFrom(url.searchParams.get("head") ?? "main")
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
    const name = headNameFrom(url.searchParams.get("head") ?? "main")
    return json(res, 200, deps.machine.observation.activityOf(name) as unknown as JsonValue)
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
