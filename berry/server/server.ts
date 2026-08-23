import { createServer } from "node:http"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import { WebSocketServer } from "ws"
import type { WebSocket } from "ws"
import type { Content } from "../tape/block.ts"
import { contentOfBody } from "../tape/block.ts"
import type { Hash, Json } from "../tape/hash.ts"
import { isHash, isJsonRecord } from "../tape/hash.ts"
import { closureOf } from "../tape/closure.ts"
import { bundleOf } from "../tape/bundle.ts"
import { descriptorOf, payloadOf } from "../tape/blob-store.ts"
import type { WatchableTape } from "../tape/watch.ts"
import type { Processor } from "../processor/processor.ts"
import type { Message } from "../processor/compile.ts"
import { declarationOf } from "../processor/compile.ts"
import { lineageOf } from "../processor/replay.ts"
import { CALL, frameCallOf } from "../processor/tools.ts"
import type { StreamEvent } from "../model/model.ts"
import type { Port } from "../world/port.ts"
import { ClosureRefused, RECORDS_CAP, importBundle } from "../world/bundle.ts"
import type { BlobReceipt, ClosureReceipt, FrameRow, Notification, SightPage, TracePage, WireJson, WireStreamEvent, WireBlock } from "./wire.ts"
import { BUNDLE_TYPE, HEARTBEAT_MS } from "./wire.ts"
import { logOf } from "../infra/log.ts"

const log = logOf("server")

/**
 * The endpoint: plain JSON HTTP for every read and write, one WebSocket
 * for notifications, one server-sent stream for the pass in flight.
 * Notifications carry no data — a write commits and the client re-reads
 * its endpoints. The endpoint never steps the machine: the port's write is
 * the activation, and the page is a projection of the tape at the port's
 * head — the trace is the chain, the queue the inputs no output has drawn
 * yet, the registers the port's own.
 */
export type ServerDeps = Readonly<{
  processor: Processor
  port: Port
  tape: WatchableTape
  model: string
  /** Extra allowed Origin values beside loopback; native clients send none. */
  origins?: readonly string[]
  /** The most bytes one streamed payload may carry (default 1 GiB). */
  blobCap?: number
  /** THE TRANSIENT (model/model.ts): the model's watch fanned out — the
   * endpoint forwards a pass in flight to whoever reads GET /stream,
   * stamped with the head the cycle stands on. */
  stream?: Readonly<{ subscribe: (listener: (event: StreamEvent) => void) => () => void }>
}>

/** The one Range reading (single range): undefined = whole body,
 * "unsatisfiable" = answer 416. */
const rangeOf = (header: string | undefined, size: number): Readonly<{ start: number; end: number }> | "unsatisfiable" | undefined => {
  const asked = /^bytes=(\d*)-(\d*)$/.exec(header ?? "")
  if (asked === null) return undefined
  const [, fromRaw, toRaw] = asked
  let start = 0
  let end = size
  if (fromRaw === "" && toRaw !== "") start = Math.max(0, size - Number(toRaw))
  else {
    start = Number(fromRaw === "" ? 0 : fromRaw)
    end = toRaw === "" ? size : Math.min(size, Number(toRaw) + 1)
  }
  return start >= size || start >= end ? "unsatisfiable" : { start, end }
}

/** The one streaming of a byte body: a Range answers 206 (416 when
 * unsatisfiable), no Range answers 200 whole, and the body streams under
 * backpressure — a video never stands whole in this process. */
const streamBody = async (req: IncomingMessage, res: ServerResponse, size: number, headers: Readonly<{ [name: string]: string }>, chunksOf: (start: number, end: number) => Iterable<Uint8Array>): Promise<void> => {
  const shared = { ...headers, "accept-ranges": "bytes", "access-control-allow-origin": "*" }
  const asked = rangeOf(req.headers["range"], size)
  if (asked === "unsatisfiable") {
    res.writeHead(416, { ...shared, "content-range": `bytes */${size}` })
    res.end()
    return
  }
  const { start, end } = asked ?? { start: 0, end: size }
  if (asked === undefined) res.writeHead(200, { ...shared, "content-length": size })
  else res.writeHead(206, { ...shared, "content-length": end - start, "content-range": `bytes ${start}-${end - 1}/${size}` })
  for (const chunk of chunksOf(start, end)) {
    if (!res.write(chunk)) await new Promise((drained) => res.once("drain", drained))
  }
  res.end()
}

const loopback = (origin: string): boolean => {
  try {
    const url = new URL(origin)
    return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname === "::1"
  } catch {
    return false
  }
}

// berry://app passes structurally: no web page can bear a custom-scheme
// origin — only the desktop shell speaks it (the port is the trust boundary)
const originAllowed = (origin: string | undefined, extra: readonly string[]): boolean =>
  origin === undefined || origin === "berry://app" || loopback(origin) || extra.includes(origin)

const answer = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" })
  res.end(JSON.stringify(body))
}

/** Every non-2xx body is the one fault envelope { fault: { code, hint? } }. */
const fault = (res: ServerResponse, status: number, code: string, hint?: string): void => answer(res, status, { fault: { code, ...(hint === undefined ? {} : { hint }) } })

const readJson = async (req: IncomingMessage, cap: number): Promise<Json> => {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > cap) throw new Error(`body over ${cap} bytes`)
    chunks.push(chunk as Buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Json
  } catch {
    throw new Error("body is not JSON")
  }
}

/** The one cap over a JSON body. */
const JSON_CAP = 1_000_000

/** The compiled window on the wire: each message wears { role, content }
 * in the canonical part vocabulary — a tool_use as its json, a tool_result
 * as the text it carries (the error flag beside it). */
const sightOf = (message: Message): WireJson => ({
  role: message.role,
  content: message.blocks.map((block): WireJson => {
    if (block.type === "text") return { kind: "text", text: block.text }
    if (block.type === "tool_use") return { kind: "json", value: { tool_use: { id: block.id, name: block.name, input: block.input as WireJson } } }
    if (block.type === "payload") return { kind: "text", text: `[payload ${block.mediaType} ${block.size}b]` } // the sight shows the name the window carries; the bytes are the adapter's
    return { kind: "text", text: block.is_error === true ? `[error] ${block.content}` : block.content }
  }),
})

export const serve = (deps: ServerDeps): Server => {
  const { processor, port, tape, model } = deps
  const extra = deps.origins ?? []
  const blobCap = deps.blobCap ?? 1_073_741_824
  const sockets = new Set<WebSocket>()

  const broadcast = (notification: Notification): void => {
    const text = JSON.stringify(notification)
    for (const socket of sockets) if (socket.readyState === socket.OPEN) socket.send(text)
  }
  // THE TAPE ACTIVATES the wire too: every committed write notifies the
  // clients off the append itself
  tape.watch((hash) => broadcast({ kind: "tape", tip: hash as string }))

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!originAllowed(req.headers.origin, extra)) {
      log.warn("origin_forbidden", { origin: req.headers.origin }) // a refusal leaves no tape record — only the log sees it
      fault(res, 403, "origin_forbidden", "the endpoint serves loopback origins and BERRY_ORIGINS; native clients send no Origin")
      return
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type" })
      res.end()
      return
    }
    const url = new URL(req.url ?? "/", "http://endpoint")
    const route = `${req.method} ${url.pathname}`
    log.trace(route)

    if (route === "GET /trace") {
      const registers = port.registers
      // THE LINEAGE: the spine and every child's chain spliced at its call — the operator reads the whole computation, frames and all
      const chain = lineageOf(tape.read, registers.head)
      const trace: WireBlock[] = []
      const descriptors = new Map<string, WireBlock>()
      for (const block of chain) {
        if (block.body.kind !== "input" && block.body.kind !== "output" && block.body.kind !== "result") continue
        trace.push(block)
        // the descriptors the trace references ride the page: the feed draws an attachment's kind and size with no second fetch
        for (const part of contentOfBody(block.body)) {
          if (part.kind !== "block" || descriptors.has(part.block as string)) continue
          const referenced = tape.read(part.block)
          if (referenced?.body.kind === "bytes") descriptors.set(part.block as string, referenced)
        }
      }
      // the queue: the inputs after the last output — delivered, not yet drawn into a window
      const queue: string[] = []
      for (let at = chain.length - 1; at >= 0 && chain[at]!.body.kind !== "output"; at -= 1) if (chain[at]!.body.kind === "input") queue.unshift(chain[at]!.id as string)
      // THE FRAME STACK: the top, then every call record of the lineage — returned when its resume stands, current when the
      // head's frame is it, suspended when it waits for a child (an ancestor of the current frame)
      const ancestors = new Set<string>()
      for (let at = registers.frame; at !== undefined; at = tape.read(at)?.body.kind === "output" ? (tape.read(at)!.body as { frame?: Hash }).frame : undefined) ancestors.add(at as string)
      const returned = new Set(chain.flatMap((block) => (block.body.kind === "result" && frameCallOf(tape.read, block.body.call)?.tool === CALL ? [block.body.call as string] : [])))
      const frames: FrameRow[] = [{ state: registers.frame === undefined ? "current" : "suspended" }]
      for (const block of chain) {
        const use = block.body.kind === "output" ? frameCallOf(tape.read, block.id) : undefined
        if (use?.tool !== CALL) continue
        // the declaration's ADDRESS (the record the call's `system` operand names, resolved as compile resolves it) — the
        // page carries full addresses, the glass spells them
        const system = declarationOf(tape.read, block.id)?.id
        const state = returned.has(block.id as string) ? "returned" : registers.frame === block.id ? "current" : ancestors.has(block.id as string) ? "suspended" : "current"
        frames.push({ frame: block.id as string, ...(system === undefined ? {} : { system: system as string }), state })
      }
      answer(res, 200, {
        model,
        machineId: registers.tag as string, // the record line: the genesis block — a different one is a different machine
        status: "open",
        ...(trace.length === 0 ? {} : { tip: registers.head as string }),
        trace,
        queue,
        busy: port.busy,
        state: {
          bindings: {},
          config: {
            head: registers.head as string,
            base: registers.base as string,
            tag: registers.tag as string,
            ...(registers.frame === undefined ? {} : { frame: registers.frame as string }),
            ...(registers.env === undefined ? {} : { env: registers.env as string }),
            tools: processor.deps.tools.map((tool) => tool.name),
          },
        },
        frames,
        names: {},
        descriptors: [...descriptors.values()],
      } satisfies TracePage)
      return
    }

    if (route === "GET /compile") {
      // THE SIGHT: what the machine sees when it next runs — the one compiler's answer, never a client's approximation
      const context = processor.compile(port.registers)
      answer(res, 200, { system: [[{ kind: "text", text: context.system }]], messages: context.messages.map(sightOf), tools: context.tools.map((tool) => tool.name) } satisfies SightPage)
      return
    }

    if (route === "POST /send") {
      // THE LOCAL WORLD'S COMPOSER: words and the payloads they attach become one input; the port writes its predecessor and its moment
      const body = await readJson(req, JSON_CAP)
      const held = isJsonRecord(body) ? body : {}
      const spoken = held["text"]
      const text = typeof spoken === "string" && spoken !== "" ? spoken : undefined
      const attached = held["attachments"]
      const blocks: { address: Hash; name?: string }[] = []
      if (attached !== undefined) {
        if (!Array.isArray(attached)) return fault(res, 400, "send_invalid", 'attachments: [{ block: "sha256:…", name?: "file.ext" }]')
        for (const item of attached) {
          const row = isJsonRecord(item) ? item : {}
          if (!isHash(row["block"])) return fault(res, 400, "send_invalid", 'attachments: [{ block: "sha256:…", name?: "file.ext" }] — every block canonical')
          blocks.push({ address: row["block"], ...(typeof row["name"] === "string" && row["name"] !== "" ? { name: row["name"] } : {}) })
        }
      }
      if (text === undefined && blocks.length === 0) return fault(res, 400, "send_invalid", "POST /send { text?, attachments? } — words, committed payloads, or both")
      for (const written of blocks) if (tape.read(written.address) === undefined) return fault(res, 404, "block_unknown", "the block must be committed before an input references it — commit it through /blob first")
      // the names ride one LEADING json part; every referenced block is a part (and a parent, by the closure law)
      const names = Object.fromEntries(blocks.filter((written) => written.name !== undefined).map((written) => [written.address, written.name as string]))
      const content: Content = [
        ...(Object.keys(names).length === 0 ? [] : [{ kind: "json" as const, value: { attachments: names } }]),
        ...(text === undefined ? [] : [{ kind: "text" as const, text }]),
        ...blocks.map((written) => ({ kind: "block" as const, block: written.address })),
      ]
      port.deliver(content)
      answer(res, 202, { enqueued: true })
      return
    }

    if (route === "POST /blob") {
      // the payload streams onto the leaf store FIRST; the descriptor commits after — bytes are durable before the referencing write
      const mediaType = req.headers["content-type"]
      if (typeof mediaType !== "string" || mediaType === "" || mediaType.startsWith("application/json")) return fault(res, 400, "blob_invalid", "POST /blob with the payload as the raw body and its media type in content-type")
      let size = 0
      const counted = async function* (): AsyncIterable<Uint8Array> {
        for await (const chunk of req) {
          size += (chunk as Buffer).length
          if (size > blobCap) throw new Error("blob_over_cap")
          yield new Uint8Array(chunk as Buffer)
        }
      }
      let descriptor
      try {
        descriptor = await descriptorOf(tape.leaves, counted(), mediaType, "world")
      } catch (error) {
        if (error instanceof Error && error.message === "blob_over_cap") return fault(res, 413, "blob_over_cap", `the payload exceeds the blob store's cap of ${blobCap} bytes`)
        throw error
      }
      if (size === 0) return fault(res, 400, "blob_invalid", "an empty body is not a payload")
      const id = tape.append(descriptor)
      log.info("blob_committed", { mediaType, size })
      answer(res, 201, { descriptor: id as string, mediaType, size } satisfies BlobReceipt)
      return
    }

    if (route === "GET /blob") {
      const written = url.searchParams.get("descriptor") ?? ""
      const block = isHash(written) ? tape.read(written) : undefined
      if (block === undefined || block.body.kind !== "bytes") return fault(res, 404, "blob_unknown", "GET /blob?descriptor=sha256:… — a committed bytes descriptor names the payload")
      const body = block.body
      // the payload streams out leaf by leaf; a Range answers 206 so a player can seek; an address is a checksum, so every answer is immutable
      const chunksOf = function* (start: number, end: number): Iterable<Uint8Array> {
        let at = 0
        for (const leaf of payloadOf(tape.leaves, body)) {
          const from = Math.max(start - at, 0)
          const to = Math.min(end - at, leaf.length)
          if (from < to) yield leaf.subarray(from, to)
          at += leaf.length
          if (at >= end) return
        }
      }
      await streamBody(req, res, body.size, { "content-type": body.mediaType, "cache-control": "public, max-age=31536000, immutable" }, chunksOf)
      return
    }

    if (route === "POST /closure") {
      // THE BUNDLE IN: the body is a closure's byte form; it enters by the one law (world/bundle.ts — verify ∘ append, whole or nothing)
      let committed: readonly Hash[]
      try {
        committed = await importBundle(tape, req as AsyncIterable<Uint8Array>, RECORDS_CAP)
      } catch (error) {
        if (error instanceof ClosureRefused) return fault(res, 400, error.kind, error.message)
        throw error
      }
      log.info("closure_committed", { records: committed.length })
      answer(res, 201, { committed: committed as readonly string[] } satisfies ClosureReceipt)
      return
    }

    if (route === "GET /closure") {
      // the reach of one committed root as a bundle (tape/bundle.ts): records leaves-before-roots, then the leaves
      const written = url.searchParams.get("root") ?? ""
      const root = isHash(written) ? tape.read(written) : undefined
      if (root === undefined) return fault(res, 404, "root_unknown", "GET /closure?root=sha256:… — the root must be a committed record")
      res.writeHead(200, { "content-type": BUNDLE_TYPE, "cache-control": "no-store", "access-control-allow-origin": "*" })
      for await (const chunk of bundleOf(closureOf(tape.read, [root.id]), tape.leaves)) {
        if (!res.write(chunk)) await new Promise((drained) => res.once("drain", drained))
      }
      res.end()
      return
    }

    if (route === "POST /interrupt") {
      if (!port.interrupt()) return fault(res, 409, "nothing_to_interrupt", "the machine runs no cycle — an idle machine cannot be cut")
      answer(res, 200, { interrupted: true })
      return
    }

    if (route === "GET /stream") {
      // THE STREAM ENDPOINT: a pass watched in flight — provisional, never a commit path; the reader draws it under
      // the head's name and replaces it with the record the tape notification brings
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "access-control-allow-origin": "*" })
      res.write(": watching\n\n")
      const forward = (event: StreamEvent): void => {
        const notification: WireStreamEvent = { ...event, turn: port.registers.head as string }
        res.write(`data: ${JSON.stringify(notification)}\n\n`)
      }
      const unsubscribe = deps.stream?.subscribe(forward) ?? (() => undefined)
      const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), HEARTBEAT_MS)
      req.on("close", () => {
        clearInterval(heartbeat)
        unsubscribe()
      })
      return
    }

    if (route === "GET /events") return fault(res, 426, "upgrade_required", "GET /events speaks WebSocket — connect with a ws client")

    fault(res, 404, "route_unknown", "GET /trace · GET /compile · POST /send · POST /blob · GET /blob?descriptor= · GET /closure?root= (a bundle) · POST /closure (a bundle) · POST /interrupt · GET /stream (SSE) · WS /events")
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      log.fault("request_failed", { hint: String(error).slice(0, 200) })
      if (!res.headersSent) fault(res, 400, "request_failed", String(error).slice(0, 200))
      else res.end()
    })
  })

  const wss = new WebSocketServer({ noServer: true })
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://endpoint")
    if (url.pathname !== "/events" || !originAllowed(req.headers.origin, extra)) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws)
      const heartbeat = setInterval(() => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ kind: "heartbeat" } satisfies Notification))
      }, HEARTBEAT_MS)
      ws.on("close", () => {
        clearInterval(heartbeat)
        sockets.delete(ws)
      })
    })
  })
  server.on("close", () => {
    for (const socket of sockets) socket.close()
    wss.close()
  })
  return server
}
