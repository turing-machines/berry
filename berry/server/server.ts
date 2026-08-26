import { createServer } from "node:http"
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http"
import { WebSocketServer } from "ws"
import type { WebSocket } from "ws"
import { Address } from "../memory/address.ts"
import type { Block, Completion, Content } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import { Tree } from "../memory/tree.ts"
import type { StreamEvent } from "../model/model.ts"
import type { ModelEvents } from "../model/model.ts"
import type { Message } from "../processor/compile.ts"
import { CompletionView } from "../processor/completion.ts"
import { Resolver } from "../processor/resolver.ts"
import type { Logger } from "../infra/log.ts"
import type { World } from "../world/port.ts"
import type { BlobReceipt, BundleReceipt, FrameRow, Notification, SightMessage, SightPage, TracePage, WireBlock, WireBody, WireCompletion, WireContent, WireJson, WireMemoryEntry, WirePart, WireStreamEvent } from "./wire.ts"
import { BUNDLE_TYPE, HEARTBEAT_MS } from "./wire.ts"

export type ServerOptions = Readonly<{
  world: World
  events?: ModelEvents
  logger?: Logger
  origins?: readonly string[]
  uploadLimit?: number
}>

type ByteRange = Readonly<{ start: number; end: number }>

/** Loopback transport. It projects Memory and delegates every write to World. */
export class BerryServer {
  readonly #world: World
  readonly #events: ModelEvents | undefined
  readonly #logger: Logger | undefined
  readonly #origins: readonly string[]
  readonly #uploadLimit: number
  readonly #json = new CanonicalCodec()
  readonly #sockets = new Set<WebSocket>()
  readonly #http: HttpServer
  readonly #webSockets: WebSocketServer
  readonly #unsubscribeMemory: () => void
  readonly #unsubscribeActivity: () => void

  constructor(options: ServerOptions) {
    this.#world = options.world
    this.#events = options.events
    this.#logger = options.logger
    this.#origins = options.origins ?? []
    this.#uploadLimit = options.uploadLimit ?? 64 * 1024 * 1024
    if (!Number.isSafeInteger(this.#uploadLimit) || this.#uploadLimit <= 0) throw new Error("uploadLimit must be a positive integer")

    this.#http = createServer((request, response) => {
      this.#handle(request, response).catch((error: unknown) => {
        this.#logger?.fault("request_failed", { hint: error instanceof Error ? error.message : String(error) })
        if (!response.headersSent) this.#fault(response, 400, "request_failed", error instanceof Error ? error.message : String(error))
        else response.end()
      })
    })
    this.#webSockets = new WebSocketServer({ noServer: true })
    this.#http.on("upgrade", (request, socket, head) => {
      const url = new URL(request.url ?? "/", "http://berry")
      if (url.pathname !== "/events" || !this.#originAllowed(request.headers.origin)) {
        socket.destroy()
        return
      }
      this.#webSockets.handleUpgrade(request, socket, head, (webSocket) => this.#connected(webSocket))
    })
    this.#unsubscribeMemory = this.#world.subscribe((head) => this.#broadcast({ kind: "memory", head: head.value }))
    this.#unsubscribeActivity = this.#world.subscribeActivity(() => this.#broadcast({ kind: "activity" }))
  }

  listen(port: number, host = "127.0.0.1"): Promise<void> {
    return new Promise((resolve, reject) => {
      const failed = (error: Error): void => reject(error)
      this.#http.once("error", failed)
      this.#http.listen(port, host, () => {
        this.#http.off("error", failed)
        resolve()
      })
    })
  }

  address(): Readonly<{ host: string; port: number }> | undefined {
    const address = this.#http.address()
    return typeof address === "object" && address !== null ? { host: address.address, port: address.port } : undefined
  }

  async close(): Promise<void> {
    await this.#world.shutdown()
    this.#unsubscribeMemory()
    this.#unsubscribeActivity()
    for (const socket of this.#sockets) socket.close()
    this.#webSockets.close()
    await new Promise<void>((resolve, reject) => this.#http.close((error) => error === undefined ? resolve() : reject(error)))
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!this.#originAllowed(request.headers.origin)) {
      this.#fault(response, 403, "origin_forbidden", "this endpoint accepts loopback origins and configured origins")
      return
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204, this.#headers({ "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type" }))
      response.end()
      return
    }
    const url = new URL(request.url ?? "/", "http://berry")
    const route = `${request.method} ${url.pathname}`
    this.#logger?.trace(route)

    if (route === "GET /trace") {
      this.#answer(response, 200, this.#trace(), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /compile") {
      this.#answer(response, 200, this.#sight(), { "cache-control": "no-store" })
      return
    }
    if (route === "POST /send") {
      await this.#send(request, response)
      return
    }
    if (route === "POST /interrupt") {
      const head = this.#world.registers.head.value
      this.#logger?.info("interrupt_received", { head, busy: this.#world.busy })
      const accepted = await this.#world.interrupt()
      this.#logger?.info("interrupt_answered", { head: this.#world.registers.head.value, busy: this.#world.busy, accepted })
      this.#answer(response, 200, this.#trace(), { "cache-control": "no-store" })
      return
    }
    if (route === "POST /blob") {
      await this.#upload(request, response)
      return
    }
    if (route === "GET /blob") {
      await this.#payload(request, response, url)
      return
    }
    if (route === "GET /memory") {
      this.#memory(response, url)
      return
    }
    if (route === "GET /bundle") {
      this.#bundle(response, url)
      return
    }
    if (route === "POST /bundle") {
      await this.#installBundle(request, response)
      return
    }
    if (route === "GET /stream") {
      this.#stream(request, response)
      return
    }
    if (route === "GET /events") {
      this.#fault(response, 426, "upgrade_required")
      return
    }
    this.#fault(response, 404, "route_unknown")
  }

  #trace(): TracePage {
    const registers = this.#world.registers
    const projection = this.#world.projection()
    const blocks = this.#world.lineage(projection.heads)
    const trace = blocks.map((block) => this.#block(block))
    const descriptors = new Map<string, WireBlock>()
    for (const block of blocks) {
      const written = block.content.flatMap((part) => part.kind === "block" ? [part.block] : [])
      const output = block.body.kind === "output" ? block.body : undefined
      const designated = output === undefined
        ? []
        : block.parents.filter((parent, at) => at !== 0 && !parent.equals(output.tag) && !parent.equals(output.base) && (output.frame === undefined || !parent.equals(output.frame)))
      const references = [...written, ...designated]
      for (const reference of references) {
        if (descriptors.has(reference.value)) continue
        const referenced = this.#world.read(reference)
        if (referenced === undefined) continue
        if (referenced.body.kind === "bytes" || Tree.of(referenced) !== undefined) descriptors.set(reference.value, this.#block(referenced))
      }
    }
    const queue: string[] = []
    for (let at = blocks.length - 1; at >= 0 && blocks[at]?.body.kind !== "output"; at -= 1) {
      const block = blocks[at]
      if (block?.body.kind === "input") queue.unshift(block.address.value)
    }
    const answered = new Set<string>()
    const returned = new Set(blocks.flatMap((block) => {
      if (block.body.kind !== "result") return []
      const record = block.body.content.find((part) => part.kind === "json" && this.#json.isRecord(part.value))
      if (record?.kind !== "json" || !this.#json.isRecord(record.value) || record.value["ok"] !== true) return []
      answered.add(`${block.body.call.value}#${block.body.at ?? 0}`)
      return [block.body.call.value]
    }))
    for (const block of blocks) {
      if (block.body.kind !== "output") continue
      const marker = block.body.completion.content.find((part) => part.kind === "json" && this.#json.isRecord(part.value) && this.#json.isRecord(part.value["fork"]))
      const fork = marker?.kind === "json" && this.#json.isRecord(marker.value) ? marker.value["fork"] : undefined
      if (!this.#json.isRecord(fork)) continue
      const call = fork["call"]
      const at = fork["at"]
      if (typeof call === "string" && Number.isSafeInteger(at) && answered.has(`${call}#${at as number}`)) returned.add(block.address.value)
    }
    const tag = this.#world.read(registers.tag)
    const systemPart = tag?.content.find((part) => part.kind === "json" && this.#json.isRecord(part.value))
    const system = systemPart?.kind === "json" && this.#json.isRecord(systemPart.value) && typeof systemPart.value["system"] === "string"
      ? systemPart.value["system"]
      : undefined
    const observed = new Map(projection.frames.map((held) => [held.frame.value, held.state] as const))
    const frames: FrameRow[] = [{ ...(system === undefined ? {} : { system }), state: registers.frame === undefined && observed.size === 0 ? "current" : "suspended" }]
    const active = new Set<string>()
    let cursor = registers.frame
    while (cursor !== undefined) {
      active.add(cursor.value)
      const frame = this.#world.read(cursor)
      cursor = frame?.body.kind === "output" ? frame.body.frame : undefined
    }
    for (const block of blocks) {
      if (block.body.kind !== "output") continue
      const calls = new CompletionView(block.body.completion).calls
      const call = calls.length === 1 && calls[0]?.tool === "call" ? calls[0] : undefined
      if (call === undefined) continue // a bundle request is the fork point; its one-call children are the frames
      const state = observed.get(block.address.value) ?? (registers.frame?.equals(block.address) === true
        ? "current"
        : active.has(block.address.value)
          ? "suspended"
          : returned.has(block.address.value)
            ? "returned"
            : undefined)
      if (state === undefined) continue
      const system = this.#json.isRecord(call.args) ? Resolver.recorded(call.args["system"], block.parents) : undefined
      frames.push({ frame: block.address.value, ...(system === undefined ? {} : { system: system.value }), state })
    }
    let tools: readonly string[] = []
    const bindings: Record<string, string> = {}
    const names: Record<string, string> = {}
    try {
      const context = this.#world.context()
      tools = context.tools.map((tool) => tool.name)
      const labels = [...context.addresses]
        .filter(([designation]) => !designation.startsWith("#"))
        .sort(([left], [right]) => {
          const relative = Number(left.startsWith("./")) - Number(right.startsWith("./"))
          return relative !== 0 ? relative : left < right ? -1 : left > right ? 1 : 0
        })
      for (const [label, address] of labels) {
        bindings[label] = address.value
        names[address.value] ??= label
      }
    } catch {
      /* an invalid register file still has a trace; its view tables do not */
    }
    return {
      model: this.#world.modelName,
      machineId: this.#world.identity,
      status: "open",
      tip: registers.head.value,
      trace,
      queue,
      busy: this.#world.busy,
      state: {
        bindings,
        config: {
          head: registers.head.value,
          base: registers.base.value,
          tag: registers.tag.value,
          ...(registers.frame === undefined ? {} : { frame: registers.frame.value }),
          tools,
        },
      },
      frames,
      names,
      descriptors: [...descriptors.values()],
    }
  }

  #sight(): SightPage {
    const context = this.#world.context()
    return {
      system: { address: context.system.address.value, content: [{ kind: "text", text: context.system.text }] },
      messages: context.messages.map((message) => this.#message(message)),
      tools: context.tools.map((tool) => tool.name),
    }
  }

  async #send(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await this.#readJson(request, 1_000_000)
    if (!this.#json.isRecord(body)) {
      this.#fault(response, 400, "send_invalid")
      return
    }
    const spoken = body["text"]
    const text = typeof spoken === "string" && spoken !== "" ? spoken : undefined
    const attached = body["attachments"]
    const attachments: Array<{ address: Address; name?: string }> = []
    if (attached !== undefined) {
      if (!Array.isArray(attached)) {
        this.#fault(response, 400, "send_invalid")
        return
      }
      try {
        for (const item of attached) {
          if (!this.#json.isRecord(item) || typeof item["block"] !== "string") throw new Error("attachment has no address")
          const address = Address.parse(item["block"])
          const block = this.#world.read(address)
          if (block?.body.kind !== "bytes" && Tree.of(block) === undefined) throw new Error("attachment does not name a Payload or Tree")
          const name = item["name"]
          if (name !== undefined && typeof name !== "string") throw new Error("attachment name is invalid")
          attachments.push({ address, ...(name === undefined || name === "" ? {} : { name }) })
        }
      } catch (error) {
        this.#fault(response, 400, "send_invalid", error instanceof Error ? error.message : undefined)
        return
      }
    }
    if (text === undefined && attachments.length === 0) {
      this.#fault(response, 400, "send_invalid", "send words, attachments, or both")
      return
    }
    const names = Object.fromEntries(attachments.filter((held) => held.name !== undefined).map((held) => [held.address.value, held.name as string]))
    const content: Content = [
      ...(Object.keys(names).length === 0 ? [] : [{ kind: "json" as const, value: { attachments: names } }]),
      ...(text === undefined ? [] : [{ kind: "text" as const, text }]),
      ...attachments.map((held) => ({ kind: "block" as const, block: held.address })),
    ]
    const address = this.#world.send(content)
    this.#answer(response, 202, { address: address.value })
  }

  async #upload(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const mediaType = request.headers["content-type"]
    if (typeof mediaType !== "string" || mediaType === "") {
      this.#fault(response, 400, "blob_invalid")
      return
    }
    const pieces: Uint8Array[] = []
    let size = 0
    for await (const chunk of request) {
      const bytes = new Uint8Array(chunk as Buffer)
      size += bytes.length
      if (size > this.#uploadLimit) {
        this.#fault(response, 413, "blob_over_limit", `${this.#uploadLimit} bytes maximum`)
        return
      }
      pieces.push(bytes)
    }
    const payload = await this.#world.upload(pieces, mediaType)
    this.#answer(response, 201, { descriptor: payload.descriptor.value, mediaType: payload.mediaType, size: payload.size } satisfies BlobReceipt)
  }

  async #payload(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    let payload
    try {
      payload = this.#world.payload(Address.parse(url.searchParams.get("descriptor") ?? ""))
    } catch {
      this.#fault(response, 404, "blob_unknown")
      return
    }
    const asked = this.#range(request.headers.range, payload.size)
    if (asked === "unsatisfiable") {
      response.writeHead(416, this.#headers({ "content-range": `bytes */${payload.size}` }))
      response.end()
      return
    }
    const range = asked ?? { start: 0, end: payload.size }
    response.writeHead(asked === undefined ? 200 : 206, this.#headers({
      "content-type": payload.mediaType,
      "content-length": String(range.end - range.start),
      "accept-ranges": "bytes",
      "cache-control": "public, max-age=31536000, immutable",
      ...(asked === undefined ? {} : { "content-range": `bytes ${range.start}-${range.end - 1}/${payload.size}` }),
    }))
    let offset = 0
    for (const chunk of payload.chunks()) {
      const from = Math.max(range.start - offset, 0)
      const to = Math.min(range.end - offset, chunk.length)
      if (from < to && !response.write(chunk.subarray(from, to))) await new Promise<void>((resolve) => response.once("drain", resolve))
      offset += chunk.length
      if (offset >= range.end) break
    }
    response.end()
  }

  #memory(response: ServerResponse, url: URL): void {
    let address: Address
    try {
      address = Address.parse(url.searchParams.get("address") ?? "")
    } catch {
      this.#fault(response, 400, "address_invalid")
      return
    }
    const entry = this.#world.inspect(address)
    if (entry === undefined) {
      this.#fault(response, 404, "address_unknown")
      return
    }
    const wire: WireMemoryEntry = entry.kind === "blob"
      ? { kind: "blob", address: entry.blob.address.value, size: entry.blob.size }
      : { kind: "block", block: this.#block(entry.block), size: entry.size }
    this.#answer(response, 200, wire)
  }

  #bundle(response: ServerResponse, url: URL): void {
    try {
      const root = Address.parse(url.searchParams.get("root") ?? "")
      const bytes = this.#world.bundle(root).encode()
      response.writeHead(200, this.#headers({ "content-type": BUNDLE_TYPE, "content-length": String(bytes.length) }))
      response.end(bytes)
    } catch {
      this.#fault(response, 404, "root_unknown")
    }
  }

  async #installBundle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const bytes = await this.#readBytes(request, this.#uploadLimit)
    const bundle = Bundle.decode(bytes)
    const roots = this.#world.install(bundle)
    this.#answer(response, 201, { committed: bundle.closure.entries.map((entry) => entry.address.value), roots: roots.map((root) => root.value) } satisfies BundleReceipt)
  }

  #stream(request: IncomingMessage, response: ServerResponse): void {
    response.writeHead(200, this.#headers({ "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" }))
    response.write(": watching\n\n")
    const forward = (event: StreamEvent): void => {
      const frame: WireStreamEvent = { ...event, turn: this.#world.registers.head.value }
      response.write(`data: ${JSON.stringify(frame)}\n\n`)
    }
    const unsubscribe = this.#events?.subscribe(forward) ?? (() => undefined)
    const heartbeat = setInterval(() => response.write(": heartbeat\n\n"), HEARTBEAT_MS)
    request.once("close", () => {
      clearInterval(heartbeat)
      unsubscribe()
    })
  }

  #connected(socket: WebSocket): void {
    this.#sockets.add(socket)
    const heartbeat = setInterval(() => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ kind: "heartbeat" } satisfies Notification))
    }, HEARTBEAT_MS)
    socket.once("close", () => {
      clearInterval(heartbeat)
      this.#sockets.delete(socket)
    })
  }

  #broadcast(notification: Notification): void {
    const encoded = JSON.stringify(notification)
    for (const socket of this.#sockets) if (socket.readyState === socket.OPEN) socket.send(encoded)
  }

  #block(block: Block): WireBlock {
    return {
      id: block.address.value,
      parents: block.parents.map((parent) => parent.value),
      body: this.#body(block),
      provenance: block.provenance,
    }
  }

  #body(block: Block): WireBody {
    const body = block.body
    switch (body.kind) {
      case "input": return { kind: "input", content: this.#content(body.content), tag: body.tag.value }
      case "data": return { kind: "data", content: this.#content(body.content) }
      case "output": return { kind: "output", completion: this.#completion(body.completion), tag: body.tag.value, base: body.base.value, ...(body.frame === undefined ? {} : { frame: body.frame.value }) }
      case "result": return { kind: "result", call: body.call.value, content: this.#content(body.content), ...(body.at === undefined ? {} : { at: body.at }), tag: body.tag.value }
      case "bytes": return { kind: "bytes", mediaType: body.mediaType, size: body.size, chunks: body.chunks.map((chunk) => ({ leaf: chunk.leaf.value, size: chunk.size })) }
    }
  }

  #completion(completion: Completion): WireCompletion {
    return {
      stop: completion.stop,
      content: this.#content(completion.content),
      ...(completion.call === undefined ? {} : { call: { tool: completion.call.tool, args: completion.call.args as WireJson } }),
      ...(completion.calls === undefined ? {} : { calls: completion.calls.map((call) => ({ tool: call.tool, args: call.args as WireJson })) }),
    }
  }

  #content(content: Content): WireContent {
    return content.map((part): WirePart => part.kind === "block" ? { kind: "block", block: part.block.value } : part as WirePart)
  }

  #message(message: Message): SightMessage {
    return {
      address: message.address.value,
      role: message.role,
      content: message.blocks.map((block): WirePart => {
        if (block.type === "text") return { kind: "text", text: block.text }
        if (block.type === "tool_use") return { kind: "json", value: { tool_use: { id: block.id, name: block.name, input: block.input as WireJson } } }
        if (block.type === "payload") return { kind: "json", value: { payload: { descriptor: block.descriptor.value, mediaType: block.mediaType, size: block.size } } }
        return { kind: "json", value: { tool_result: { id: block.tool_use_id, content: block.content, error: block.is_error === true } } }
      }),
    }
  }

  #originAllowed(origin: string | undefined): boolean {
    if (origin === undefined || origin === "berry://app" || this.#origins.includes(origin)) return true
    try {
      const host = new URL(origin).hostname
      return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]"
    } catch {
      return false
    }
  }

  #range(header: string | undefined, size: number): ByteRange | "unsatisfiable" | undefined {
    const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "")
    if (match === null) return undefined
    const from = match[1] ?? ""
    const to = match[2] ?? ""
    let start = 0
    let end = size
    if (from === "" && to !== "") start = Math.max(0, size - Number(to))
    else {
      start = Number(from === "" ? 0 : from)
      end = to === "" ? size : Math.min(size, Number(to) + 1)
    }
    return !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start >= end ? "unsatisfiable" : { start, end }
  }

  async #readJson(request: IncomingMessage, limit: number): Promise<WireJson> {
    const bytes = await this.#readBytes(request, limit)
    try {
      return JSON.parse(bytes.length === 0 ? "{}" : new TextDecoder().decode(bytes)) as WireJson
    } catch {
      throw new Error("request body is not JSON")
    }
  }

  async #readBytes(request: IncomingMessage, limit: number): Promise<Uint8Array> {
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of request) {
      const bytes = new Uint8Array(chunk as Buffer)
      size += bytes.length
      if (size > limit) throw new Error(`request exceeds ${limit} bytes`)
      chunks.push(bytes)
    }
    const joined = new Uint8Array(size)
    let at = 0
    for (const chunk of chunks) {
      joined.set(chunk, at)
      at += chunk.length
    }
    return joined
  }

  #headers(extra: Readonly<Record<string, string>> = {}): Readonly<Record<string, string>> {
    return { "access-control-allow-origin": "*", ...extra }
  }

  #answer(response: ServerResponse, status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): void {
    response.writeHead(status, this.#headers({ "content-type": "application/json", ...headers }))
    response.end(JSON.stringify(body))
  }

  #fault(response: ServerResponse, status: number, code: string, hint?: string): void {
    this.#answer(response, status, { fault: { code, ...(hint === undefined ? {} : { hint }) } })
  }
}
