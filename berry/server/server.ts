import { createServer } from "node:http"
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http"
import { WebSocketServer } from "ws"
import type { WebSocket } from "ws"
import { Address } from "../memory/address.ts"
import type { Block, Completion, Content } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Json } from "../memory/codec.ts"
import { Sequence } from "../memory/sequence.ts"
import { Tree } from "../memory/tree.ts"
import type { StreamEvent } from "../model/model.ts"
import type { ModelEvents } from "../model/model.ts"
import type { Message } from "../processor/compile.ts"
import { CompletionView } from "../processor/completion.ts"
import { Resolver } from "../processor/resolver.ts"
import type { Logger } from "../infra/log.ts"
import type { World } from "../world/port.ts"
import type { PaneMessage, PaneSink } from "../world/pane.ts"
import type { BlobReceipt, BundleReceipt, FrameRow, LineagePage, LineageRow, Notification, SightMessage, SightPage, TracePage, ViewRow, WireBlock, WireBody, WireCompletion, WireContent, WireJson, WireMemoryEntry, WirePart, WireStreamEvent } from "./wire.ts"
import { BUNDLE_TYPE, EXECUTABLE_WALL, HEARTBEAT_MS, VIEW_EVENT_CAP, executableType, mediaEssence } from "./wire.ts"
import { injectPrelude } from "./view.ts"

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
      if (url.pathname === "/events" && this.#originAllowed(request.headers.origin)) {
        this.#webSockets.handleUpgrade(request, socket, head, (webSocket) => this.#connected(webSocket))
        return
      }
      // THE PANE RELAY, pure transport over the world's registry: the
      // host side is the glass shell behind the same origin gate as
      // /events; the drive side opens by its machine-minted token (the
      // capability handed only through the program's environment) and
      // states no origin — a foreign driving tool sends none. Bytes
      // cross verbatim; nothing here is parsed and nothing commits.
      const host = url.pathname.startsWith("/attach/host/")
        ? this.#world.paneByProcess(decodeURIComponent(url.pathname.slice("/attach/host/".length)))
        : undefined
      if (host !== undefined && this.#originAllowed(request.headers.origin)) {
        this.#webSockets.handleUpgrade(request, socket, head, (webSocket) => this.#paneWire(webSocket, (sink) => host.attachHost(sink), (message) => host.fromHost(message)))
        return
      }
      const drive = url.pathname.startsWith("/attach/") && !url.pathname.startsWith("/attach/host/")
        ? this.#world.paneByToken(url.pathname.slice("/attach/".length))
        : undefined
      if (drive !== undefined) {
        this.#webSockets.handleUpgrade(request, socket, head, (webSocket) => this.#paneWire(webSocket, (sink) => drive.attachDriver(sink), (message) => drive.fromDriver(message)))
        return
      }
      socket.destroy()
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
    if (route === "GET /lineage") {
      this.#lineage(response, url)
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
    if (request.method === "GET" && url.pathname.startsWith("/view/")) {
      this.#view(response, url)
      return
    }
    this.#fault(response, 404, "route_unknown")
  }

  /** THE VIEW DOOR: the executable face of a standing graph value — a
   * `text/html` Payload runs as a page (the prelude injected, the wall
   * pinned), a Tree with an `index.html` is a site whose relative assets
   * resolve along its own labels. A projection of immutable bytes: the
   * door writes nothing, and a content address caches forever. History
   * still does not execute — reaching this door is the eye's deliberate
   * presentation, never the feed's reading. */
  #view(response: ServerResponse, url: URL): void {
    const [spelled = "", ...rawLabels] = url.pathname.slice("/view/".length).split("/")
    const labels = rawLabels.map((label) => decodeURIComponent(label)).filter((label) => label !== "")
    let address: Address
    try {
      address = Address.parse(decodeURIComponent(spelled))
    } catch {
      this.#fault(response, 404, "view_unknown", "the view door serves /view/<address>[/<path>]")
      return
    }
    const block = this.#world.read(address)
    if (block === undefined) {
      this.#fault(response, 404, "view_unknown")
      return
    }
    if (block.body.kind === "bytes") {
      if (labels.length > 0) {
        this.#fault(response, 404, "view_unknown", "a payload has no inner path")
        return
      }
      this.#face(response, address)
      return
    }
    if (Tree.of(block) !== undefined) {
      if (labels.length === 0) {
        response.writeHead(302, this.#headers({ location: `/view/${address.value}/index.html` }))
        response.end()
        return
      }
      let target: Address | undefined
      try {
        target = Tree.at(this.#world.memory, address, labels)
      } catch {
        target = undefined
      }
      const held = target === undefined ? undefined : this.#world.read(target)
      if (held?.body.kind === "bytes") {
        this.#face(response, held.address)
        return
      }
      if (Tree.of(held) !== undefined) {
        response.writeHead(302, this.#headers({ location: `${url.pathname}/index.html` }))
        response.end()
        return
      }
      this.#fault(response, 404, "view_unknown", "no such path in the tree")
      return
    }
    this.#fault(response, 404, "view_unknown", "the view door serves a Payload or a Tree site")
  }

  /** One face of one immutable Payload: html carries the prelude, every
   * executable type wears the one wall, and nothing is ever sniffed. */
  #face(response: ServerResponse, descriptor: Address): void {
    const payload = this.#world.payload(descriptor)
    const headers = {
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      ...(executableType(payload.mediaType) ? { "content-security-policy": EXECUTABLE_WALL } : {}),
    }
    const bare = mediaEssence(payload.mediaType)
    if (bare === "text/html") {
      const bytes = new TextEncoder().encode(injectPrelude(payload.text()))
      response.writeHead(200, this.#headers({ ...headers, "content-type": payload.mediaType, "content-length": String(bytes.length) }))
      response.end(bytes)
      return
    }
    response.writeHead(200, this.#headers({ ...headers, "content-type": payload.mediaType, "content-length": String(payload.size) }))
    for (const chunk of payload.chunks()) response.write(chunk)
    response.end()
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
      const record = block.body.content.find((part) => part.kind === "json" && CanonicalCodec.isRecord(part.value))
      if (record?.kind !== "json" || !CanonicalCodec.isRecord(record.value) || record.value["ok"] !== true) return []
      answered.add(`${block.body.call.value}#${block.body.at ?? 0}`)
      return [block.body.call.value]
    }))
    for (const block of blocks) {
      const fork = BerryServer.#forkMarker(block)
      if (fork !== undefined && answered.has(`${fork.call}#${fork.at}`)) returned.add(block.address.value)
    }
    const tag = this.#world.read(registers.tag)
    const systemPart = tag?.content.find((part) => part.kind === "json" && CanonicalCodec.isRecord(part.value))
    const system = systemPart?.kind === "json" && CanonicalCodec.isRecord(systemPart.value) && typeof systemPart.value["system"] === "string"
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
      // only the processor's fork marker is a frame; a model's request —
      // any arity, one included — is the fork point, never a frame row
      // (an arity-one request once drew every closed call as two frames)
      if (block.body.kind !== "output" || BerryServer.#forkMarker(block) === undefined) continue
      const call = new CompletionView(block.body.completion).calls[0]
      if (call?.tool !== "call") continue
      const state = observed.get(block.address.value) ?? (registers.frame?.equals(block.address) === true
        ? "current"
        : active.has(block.address.value)
          ? "suspended"
          : returned.has(block.address.value)
            ? "returned"
            : undefined)
      if (state === undefined) continue
      const system = CanonicalCodec.isRecord(call.args) ? Resolver.recorded(call.args["system"], block.parents) : undefined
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
      views: this.#world.views().map((held): ViewRow => held.kind === "url"
        ? { kind: "url", process: held.process, url: held.url, title: held.title, raise: held.raise }
        : { kind: "pane", process: held.process, title: held.title, raise: held.raise }),
    }
  }

  /** The one reading of the processor's fork marker: the fact that makes
   * an output a FRAME — processor provenance and the recorded {fork:
   * {call, at}} content (§: only a processor-minted marker opens a frame). */
  static #forkMarker(block: Block): Readonly<{ call: string; at: number }> | undefined {
    if (block.body.kind !== "output" || block.provenance !== "processor") return undefined
    const part = block.body.completion.content.find((held) => held.kind === "json" && CanonicalCodec.isRecord(held.value) && CanonicalCodec.isRecord(held.value["fork"]))
    const fork = part?.kind === "json" && CanonicalCodec.isRecord(part.value) ? part.value["fork"] : undefined
    if (!CanonicalCodec.isRecord(fork)) return undefined
    const call = fork["call"]
    const at = fork["at"]
    return typeof call === "string" && Number.isSafeInteger(at) && (at as number) >= 0 ? { call, at: at as number } : undefined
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
    if (!CanonicalCodec.isRecord(body)) {
      this.#fault(response, 400, "send_invalid")
      return
    }
    if (body["view"] !== undefined) {
      this.#act(response, body)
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
          if (!CanonicalCodec.isRecord(item) || typeof item["block"] !== "string") throw new Error("attachment has no address")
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
    // a word staged behind a settling run has no address yet — it lands
    // at the join boundary and the memory notification announces it
    this.#answer(response, 202, address === undefined ? { staged: true } : { address: address.value })
  }

  /** THE VIEW ACT: a human interaction on a presented control returns as
   * one ordinary input Block. The whole request refuses rather than
   * half-lands; the source block part makes the control's output a
   * machine-authored typed parent the control cannot forge. The machine
   * gains no vocabulary here: the slot is the eye's number, never parsed
   * against the words. An event supersedes like any operator word; a
   * fault is a machine-side word staged at the cycle boundary. */
  #act(response: ServerResponse, body: Readonly<{ [key: string]: WireJson }>): void {
    const expected = "{ view: { source: sha256:<hex>, slot: <int> }, event } | { view: { source, slot }, fault }"
    const view = body["view"]
    if (!CanonicalCodec.isRecord(view) || typeof view["source"] !== "string" || !Number.isSafeInteger(view["slot"]) || (view["slot"] as number) < 0) {
      this.#fault(response, 400, "view_act_invalid", expected)
      return
    }
    if (body["text"] !== undefined || body["attachments"] !== undefined) {
      this.#fault(response, 400, "view_act_invalid", "an act carries no words or attachments — send them as their own input")
      return
    }
    const event = body["event"]
    const pageFault = body["fault"]
    if ((event === undefined) === (pageFault === undefined)) {
      this.#fault(response, 400, "view_act_invalid", expected)
      return
    }
    let source: Address
    try {
      source = Address.parse(view["source"])
    } catch {
      this.#fault(response, 400, "view_act_invalid", expected)
      return
    }
    const block = this.#world.read(source)
    if (block?.body.kind !== "output") {
      this.#fault(response, 400, "view_act_invalid", "view.source must name a committed output block")
      return
    }
    const report = event !== undefined ? event : pageFault ?? null
    if (JSON.stringify(report).length > VIEW_EVENT_CAP) {
      this.#fault(response, 400, "view_act_invalid", `the report exceeds the door's cap of ${VIEW_EVENT_CAP} characters`)
      return
    }
    const slot = view["slot"] as number
    const content: Content = [
      { kind: "json", value: { view: { slot, ...(event !== undefined ? { event: report as Json } : { fault: report as Json }) } } },
      { kind: "block", block: source },
    ]
    if (event !== undefined) {
      const address = this.#world.send(content)
      this.#answer(response, 202, address === undefined ? { staged: true } : { address: address.value })
      return
    }
    this.#world.notice(content, "world", true)
    this.#answer(response, 202, {})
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
    // Executable bytes execute on an opaque origin at every door that
    // serves them (EXECUTABLE_WALL); every payload answer refuses type
    // sniffing, so a declared media type is the only authority.
    response.writeHead(asked === undefined ? 200 : 206, this.#headers({
      "content-type": payload.mediaType,
      "content-length": String(range.end - range.start),
      "accept-ranges": "bytes",
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      ...(executableType(payload.mediaType) ? { "content-security-policy": EXECUTABLE_WALL } : {}),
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

  /** THE SPINE DOOR: one page of the primary lineage, newest first —
   * the walk every register derivation folds, served as compact rows so
   * the memory screen can show the LINE without pulling the record
   * whole. A pure projection: summaries are derived, nothing commits. */
  #lineage(response: ServerResponse, url: URL): void {
    const spoken = url.searchParams.get("from")
    let from: Address
    try {
      from = spoken === null || spoken === "" ? this.#world.registers.head : Address.parse(spoken)
    } catch {
      this.#fault(response, 400, "address_invalid")
      return
    }
    const counted = Number(url.searchParams.get("count") ?? "120")
    const count = Number.isSafeInteger(counted) ? Math.min(Math.max(counted, 1), 500) : 120
    const rows: LineageRow[] = []
    let cursor: Address | undefined = from
    while (rows.length < count && cursor !== undefined) {
      const block = this.#world.read(cursor)
      if (block === undefined) {
        if (rows.length === 0) {
          this.#fault(response, 404, "address_unknown", "the lineage walks blocks — a blob has no line")
          return
        }
        cursor = undefined
        break
      }
      rows.push(this.#lineageRow(block))
      cursor = block.parents[0]
    }
    this.#answer(response, 200, { rows, ...(cursor === undefined ? {} : { next: cursor.value }) } satisfies LineagePage)
  }

  /** One block's compact face: first words, the called tool, a
   * receipt's verdict — enough to recognize the moment, never the
   * content itself. */
  #lineageRow(block: Block): LineageRow {
    const words = (content: Content): string =>
      content.filter((part) => part.kind === "text").map((part) => (part.kind === "text" ? part.text : "")).join(" ").replace(/\s+/g, " ").trim().slice(0, 140)
    const compact = (content: Content): string => {
      const part = content.find((held) => held.kind === "json")
      if (part?.kind !== "json") return ""
      try {
        return JSON.stringify(part.value).slice(0, 120)
      } catch {
        return ""
      }
    }
    const body = block.body
    const base = { address: block.address.value, provenance: block.provenance }
    if (body.kind === "bytes") {
      return { ...base, kind: "bytes", summary: `${body.mediaType} · ${body.size} bytes` }
    }
    if (body.kind === "input") {
      return { ...base, kind: "input", summary: words(body.content) || compact(body.content) || "input" }
    }
    if (body.kind === "output") {
      const call = new CompletionView(body.completion).calls[0]
      const spokenCall = call === undefined ? "" : `${call.tool} ${JSON.stringify(call.args ?? null).slice(0, 90)}`
      return {
        ...base,
        kind: "output",
        summary: words(body.completion.content) || spokenCall || body.completion.stop,
        stop: body.completion.stop,
        ...(call === undefined ? {} : { tool: call.tool }),
      }
    }
    if (body.kind === "result") {
      return { ...base, kind: "result", summary: compact(body.content) || words(body.content) || "result" }
    }
    // a data block: a root declaration separates sections on the spine;
    // a Tree or Sequence names its shape; plain data speaks its words
    const value = block.content.find((part) => part.kind === "json")
    const configured = value?.kind === "json" && CanonicalCodec.isRecord(value.value) ? value.value : undefined
    if (configured !== undefined && typeof configured["system"] === "string" && typeof configured["namespace"] === "string" && typeof configured["tools"] === "string") {
      return { ...base, kind: "data", summary: `declaration · model ${String(configured["model"] ?? "?")}`, declaration: true }
    }
    const tree = Tree.of(block)
    if (tree !== undefined) return { ...base, kind: "data", summary: `tree · ${tree.entries.length} entries` }
    const sequence = Sequence.of(block)
    if (sequence !== undefined) return { ...base, kind: "data", summary: `sequence · ${sequence.values.length} values` }
    return { ...base, kind: "data", summary: words(block.content) || compact(block.content) || "data" }
  }

  #bundle(response: ServerResponse, url: URL): void {
    try {
      const root = Address.parse(url.searchParams.get("root") ?? "")
      const bytes = this.#world.export(root).encode()
      response.writeHead(200, this.#headers({ "content-type": BUNDLE_TYPE, "content-length": String(bytes.length) }))
      response.end(bytes)
    } catch {
      this.#fault(response, 404, "root_unknown")
    }
  }

  async #installBundle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const bytes = await this.#readBytes(request, this.#uploadLimit)
    const bundle = Bundle.decode(bytes)
    const roots = this.#world.import(bundle)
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

  /** One pane wire, either side: the WebSocket becomes a PaneSink and
   * every frame crosses the registry's relay verbatim — text and binary
   * preserved, closes stated with their law's code. */
  #paneWire(socket: WebSocket, attach: (sink: PaneSink) => (() => void) | undefined, receive: (message: PaneMessage) => void): void {
    const detach = attach({
      relay: (message) => {
        if (socket.readyState === socket.OPEN) socket.send(message.data, { binary: message.binary })
      },
      close: (code, reason) => {
        try {
          socket.close(code, reason)
        } catch {
          socket.terminate()
        }
      },
    })
    if (detach === undefined) return
    socket.on("message", (data, isBinary) => {
      const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)
      receive({ binary: isBinary, data: new Uint8Array(bytes) })
    })
    socket.once("close", detach)
    socket.on("error", () => undefined)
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
        if (block.type === "tool_use") return { kind: "json", value: { tool_use: { id: block.id, name: block.name, args: block.args as WireJson } } }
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
