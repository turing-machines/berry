import { createServer } from "node:http"
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http"
import { WebSocketServer } from "ws"
import type { WebSocket } from "ws"
import { Address } from "../memory/address.ts"
import type { Content } from "../memory/block.ts"
import { Bundle } from "../memory/bundle.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Json } from "../memory/codec.ts"
import { Tree } from "../memory/tree.ts"
import type { ModelEvents, StreamEvent } from "../model/model.ts"
import type { Logger } from "../infra/log.ts"
import type { World } from "../world/port.ts"
import type { PaneMessage, PaneSink } from "../world/pane.ts"
import type { PeerDoor } from "../world/peer.ts"
import type { BlobReceipt, BundleReceipt, LineagePage, LineageRow, Notification, PeerReceipt, TracePage, WireJson, WireMemoryEntry, WireStreamEvent } from "./wire.ts"
import { BUNDLE_TYPE, HEARTBEAT_MS, VIEW_EVENT_CAP } from "./wire.ts"
import { answer, fault, headers } from "./answer.ts"
import { lineageRow, sightPage, tracePage, wireBlock } from "./page.ts"
import { ProcessRoute } from "./route.ts"
import { servePayload, serveView } from "./view.ts"

/** THE MODEL SELECTION PORT: the catalog the operator may move the machine
 * onto, and the act itself — composition's, never the server's. */
export type ModelSelectionPort = Readonly<{ names: readonly string[]; select(name: string): void }>

/** THE NAMESPACE PORT: the operator's one binding act — a Tree under a
 * label in the seed — composition's, never the server's. */
export type NamespacePort = Readonly<{ install(label: string, tree: Address): void }>

/** THE RESOURCE PORT: the operator's declaration act on the resource table
 * (§12) — composition's; the server only carries the numbers. */
export type ResourcePort = Readonly<{ declare(update: Readonly<Record<string, unknown>>): void }>

export type ServerOptions = Readonly<{
  /** absent means the assembly is fixed: POST /model refuses */
  models?: ModelSelectionPort
  /** absent means the namespace is fixed: POST /install refuses */
  namespace?: NamespacePort
  /** absent means the resource table is fixed: POST /resources refuses */
  resources?: ResourcePort
  world: World
  events?: ModelEvents
  logger?: Logger
  origins?: readonly string[]
  uploadLimit?: number
  /** the peer door's admission (§12) — absent when the installation has no roster */
  peers?: PeerDoor
}>

/** Loopback transport. It projects Memory and delegates every write to World. */
export class BerryServer {
  readonly #world: World
  readonly #models: ModelSelectionPort | undefined
  readonly #namespace: NamespacePort | undefined
  readonly #resources: ResourcePort | undefined
  readonly #events: ModelEvents | undefined
  readonly #logger: Logger | undefined
  readonly #origins: readonly string[]
  readonly #peers: PeerDoor | undefined
  readonly #uploadLimit: number
  readonly #sockets = new Set<WebSocket>()
  readonly #http: HttpServer
  readonly #webSockets: WebSocketServer
  readonly #route: ProcessRoute
  readonly #unsubscribeMemory: () => void
  readonly #unsubscribeActivity: () => void
  #listenHost: string | undefined
  #closing = false

  constructor(options: ServerOptions) {
    this.#world = options.world
    this.#models = options.models
    this.#namespace = options.namespace
    this.#resources = options.resources
    this.#events = options.events
    this.#logger = options.logger
    this.#origins = options.origins ?? []
    this.#peers = options.peers
    this.#uploadLimit = options.uploadLimit ?? 64 * 1024 * 1024
    if (!Number.isSafeInteger(this.#uploadLimit) || this.#uploadLimit <= 0) throw new Error("uploadLimit must be a positive integer")
    this.#route = new ProcessRoute({
      route: (process) => this.#world.route(process),
      notice: (content, provenance) => this.#world.notice(content, provenance),
      listenHost: () => this.#listenHost,
      closing: () => this.#closing,
      pageOriginAllowed: (origin) => this.#pageOriginAllowed(origin),
      logger: this.#logger,
    })

    this.#http = createServer((request, response) => {
      this.#handle(request, response).catch((error: unknown) => {
        this.#logger?.fault("request_failed", { hint: error instanceof Error ? error.message : String(error) })
        if (!response.headersSent) fault(response, 400, "request_failed", error instanceof Error ? error.message : String(error))
        else response.end()
      })
    })
    this.#webSockets = new WebSocketServer({ noServer: true })
    this.#http.on("upgrade", (request, socket, head) => {
      const url = new URL(request.url ?? "/", "http://berry")
      if (url.pathname.startsWith("/route/")) {
        this.#route.upgrade(request, socket, head, url)
        return
      }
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
    this.#unsubscribeActivity = this.#world.subscribeActivity(() => {
      this.#route.retire()
      this.#broadcast({ kind: "activity" })
    })
  }

  listen(port: number, host = "127.0.0.1"): Promise<void> {
    this.#listenHost = host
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
    this.#closing = true
    await this.#world.shutdown()
    this.#unsubscribeMemory()
    this.#unsubscribeActivity()
    for (const socket of this.#sockets) socket.close()
    this.#webSockets.close()
    await this.#route.close()
    await new Promise<void>((resolve, reject) => this.#http.close((error) => error === undefined ? resolve() : reject(error)))
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://berry")
    if (url.pathname.startsWith("/route/")) {
      await this.#route.handle(request, response, url)
      return
    }
    // THE PAGE'S REACH: the opaque frame of a presented page reads its own
    // labels through the view door; every other door refuses it
    const viewRead = request.method === "GET" && url.pathname.startsWith("/view/")
    if (!(viewRead ? this.#pageOriginAllowed(request.headers.origin) : this.#originAllowed(request.headers.origin))) {
      fault(response, 403, "origin_forbidden", viewRead ? "the view door accepts its opaque page frame, loopback origins and configured origins" : "this endpoint accepts loopback origins and configured origins")
      return
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204, headers({ "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type" }))
      response.end()
      return
    }
    const route = `${request.method} ${url.pathname}`
    this.#logger?.trace(route)

    if (route === "GET /trace") {
      answer(response, 200, this.#page(), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /compile") {
      answer(response, 200, sightPage(this.#world), { "cache-control": "no-store" })
      return
    }
    if (route === "POST /send") {
      await this.#send(request, response)
      return
    }
    if (route === "POST /model") {
      await this.#selectModel(request, response)
      return
    }
    if (route === "POST /install") {
      await this.#install(request, response)
      return
    }
    if (route === "POST /resources") {
      await this.#declareResources(request, response)
      return
    }
    if (route === "POST /interrupt") {
      const head = this.#world.registers.head.value
      this.#logger?.info("interrupt_received", { head, busy: this.#world.busy })
      const accepted = await this.#world.interrupt()
      this.#logger?.info("interrupt_answered", { head: this.#world.registers.head.value, busy: this.#world.busy, accepted })
      answer(response, 200, this.#page(), { "cache-control": "no-store" })
      return
    }
    if (route === "POST /blob") {
      await this.#upload(request, response)
      return
    }
    if (route === "GET /blob") {
      await servePayload(this.#world, request, response, url)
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
    if (route === "POST /peer") {
      await this.#peerWord(request, response)
      return
    }
    if (route === "GET /stream") {
      this.#stream(request, response)
      return
    }
    if (route === "GET /events") {
      fault(response, 426, "upgrade_required")
      return
    }
    if (request.method === "GET" && url.pathname.startsWith("/view/")) {
      serveView(this.#world, response, url)
      return
    }
    fault(response, 404, "route_unknown")
  }

  /** The page every operator door answers with: the record's face plus
   * which of the three operator doors stand on this assembly. */
  #page(): TracePage {
    return tracePage(this.#world, {
      models: this.#models?.names ?? [],
      install: this.#namespace !== undefined,
      declare: this.#resources !== undefined,
    })
  }

  /** THE RESOURCE DOOR (POST /resources { tokens?, steps?, … }): the
   * operator moves the machine's walls and ceilings; the act lands as one
   * fresh declaration on the standing line — at once on an idle machine,
   * at the next cycle boundary of a running pass — and the page answers
   * with the new contract. A null unsets a wall; steps cannot be unset. */
  async #declareResources(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const resources = this.#resources
    if (resources === undefined) {
      fault(response, 409, "resources_fixed", "this server's resource table is fixed by its assembly")
      return
    }
    const body = await this.#readJson(request)
    if (!CanonicalCodec.isRecord(body) || Object.keys(body).length === 0) {
      fault(response, 400, "resources_invalid", "{ <resource>: <non-negative integer | null>, … } — steps, tokens, acts, deadlineS, slots, frames, depth, sessions")
      return
    }
    try {
      resources.declare(body)
    } catch (error) {
      fault(response, 400, "resources_refused", error instanceof Error ? error.message : String(error))
      return
    }
    this.#logger?.info("resources_declared", { update: body, head: this.#world.registers.head.value })
    answer(response, 200, this.#page(), { "cache-control": "no-store" })
  }

  /** THE MODEL SELECTION DOOR (POST /model { name }): the operator moves
   * the machine onto a catalog entry and receives the page. A selection is
   * accepted at any moment: it lands at once on an idle machine and at the
   * next cycle boundary of a running pass; only an assembly the catalog
   * cannot build — an unknown name, a missing key — refuses. */
  async #selectModel(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const models = this.#models
    if (models === undefined) {
      fault(response, 409, "model_fixed", "this server was assembled with one model and no catalog")
      return
    }
    const body = await this.#readJson(request)
    const name = CanonicalCodec.isRecord(body) ? body["name"] : undefined
    if (typeof name !== "string" || name === "") {
      fault(response, 400, "model_invalid", "{ name: <a catalog model> }")
      return
    }
    if (!models.names.includes(name)) {
      fault(response, 404, "model_unknown", `the catalog lists: ${models.names.join(", ")}`)
      return
    }
    try {
      models.select(name)
    } catch (error) {
      fault(response, 409, "model_refused", error instanceof Error ? error.message : String(error))
      return
    }
    this.#logger?.info("model_selected", { model: name, head: this.#world.registers.head.value })
    answer(response, 200, this.#page(), { "cache-control": "no-store" })
  }

  /** THE INSTALLATION DOOR (POST /install { label, tree }): the operator
   * binds one admitted Tree under a label in the namespace; the running
   * machine reseeds and the page answers with the fresh declaration. */
  async #install(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const namespace = this.#namespace
    if (namespace === undefined) {
      fault(response, 409, "namespace_fixed", "this server's namespace is one fixed bundle; no seed directory admits installation")
      return
    }
    const body = await this.#readJson(request)
    const label = CanonicalCodec.isRecord(body) ? body["label"] : undefined
    const spoken = CanonicalCodec.isRecord(body) ? body["tree"] : undefined
    if (typeof label !== "string" || label === "" || label === "." || label === ".." || /[/\\\0]/.test(label)) {
      fault(response, 400, "label_invalid", "{ label: one directory segment, tree: <the Tree's address> }")
      return
    }
    const tree = typeof spoken === "string" ? Address.of(spoken) : undefined
    if (tree === undefined) {
      fault(response, 400, "tree_invalid", "{ label: one directory segment, tree: <the Tree's address> }")
      return
    }
    if (Tree.of(this.#world.memory.get(tree)) === undefined) {
      fault(response, 404, "tree_unknown", "the address does not name a standing Tree")
      return
    }
    try {
      namespace.install(label, tree)
    } catch (error) {
      fault(response, 409, "install_refused", error instanceof Error ? error.message : String(error))
      return
    }
    this.#logger?.info("installed", { label, tree: tree.value, head: this.#world.registers.head.value })
    answer(response, 200, this.#page(), { "cache-control": "no-store" })
  }

  async #send(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await this.#readJson(request)
    if (!CanonicalCodec.isRecord(body)) {
      fault(response, 400, "send_invalid")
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
        fault(response, 400, "send_invalid")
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
        fault(response, 400, "send_invalid", error instanceof Error ? error.message : undefined)
        return
      }
    }
    if (text === undefined && attachments.length === 0) {
      fault(response, 400, "send_invalid", "send words, attachments, or both")
      return
    }
    const names = Object.fromEntries(attachments.filter((held) => held.name !== undefined).map((held) => [held.address.value, held.name as string]))
    const content: Content = [
      ...(Object.keys(names).length === 0 ? [] : [{ kind: "json" as const, value: { attachments: names } }]),
      ...(text === undefined ? [] : [{ kind: "text" as const, text }]),
      ...attachments.map((held) => ({ kind: "block" as const, block: held.address })),
    ]
    const address = this.#world.send(content)
    answer(response, 202, { address: address.value })
  }

  /** THE VIEW ACT (POST /send): a human interaction on a presented control
   * returns as one ordinary input Block. `view` names the control — the
   * output that spoke its ```ui fence and the fence's zero-based physical
   * ordinal, so a client upgrade never renumbers the past — and exactly one
   * of `event` and `fault` carries the content. The whole request refuses
   * rather than half-lands; the act normalizes to [{json:{view:{slot,
   * event|fault}}}, {block: source}], so the source block part makes the
   * control's output a machine-authored typed parent the control cannot
   * forge. The machine gains no vocabulary here: the slot is the eye's
   * number, never parsed against the words. An event supersedes like any
   * operator word; a fault is a machine-side word staged at the cycle
   * boundary. */
  #act(response: ServerResponse, body: Readonly<{ [key: string]: WireJson }>): void {
    const expected = "{ view: { source: sha256:<hex>, slot: <int> }, event } | { view: { source, slot }, fault }"
    const view = body["view"]
    if (!CanonicalCodec.isRecord(view) || typeof view["source"] !== "string" || !Number.isSafeInteger(view["slot"]) || (view["slot"] as number) < 0) {
      fault(response, 400, "view_act_invalid", expected)
      return
    }
    if (body["text"] !== undefined || body["attachments"] !== undefined) {
      fault(response, 400, "view_act_invalid", "an act carries no words or attachments — send them as their own input")
      return
    }
    const event = body["event"]
    const pageFault = body["fault"]
    if ((event === undefined) === (pageFault === undefined)) {
      fault(response, 400, "view_act_invalid", expected)
      return
    }
    const source = Address.of(view["source"])
    if (source === undefined) {
      fault(response, 400, "view_act_invalid", expected)
      return
    }
    const block = this.#world.read(source)
    if (block?.body.kind !== "output") {
      fault(response, 400, "view_act_invalid", "view.source must name a committed output block")
      return
    }
    const report = event !== undefined ? event : pageFault ?? null
    if (JSON.stringify(report).length > VIEW_EVENT_CAP) {
      fault(response, 400, "view_act_invalid", `the report exceeds the door's cap of ${VIEW_EVENT_CAP} characters`)
      return
    }
    const slot = view["slot"] as number
    const content: Content = [
      { kind: "json", value: { view: { slot, ...(event !== undefined ? { event: report as Json } : { fault: report as Json }) } } },
      { kind: "block", block: source },
    ]
    if (event !== undefined) {
      const address = this.#world.send(content)
      answer(response, 202, { address: address.value })
      return
    }
    this.#world.notice(content, "world", true)
    answer(response, 202, {})
  }

  async #upload(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const mediaType = request.headers["content-type"]
    if (typeof mediaType !== "string" || mediaType === "") {
      fault(response, 400, "blob_invalid")
      return
    }
    const pieces: Uint8Array[] = []
    let size = 0
    for await (const chunk of request) {
      const bytes = new Uint8Array(chunk as Buffer)
      size += bytes.length
      if (size > this.#uploadLimit) {
        fault(response, 413, "blob_over_limit", `${this.#uploadLimit} bytes maximum`)
        return
      }
      pieces.push(bytes)
    }
    const payload = await this.#world.upload(pieces, mediaType)
    answer(response, 201, { descriptor: payload.descriptor.value, mediaType: payload.mediaType, size: payload.size } satisfies BlobReceipt)
  }

  #memory(response: ServerResponse, url: URL): void {
    const address = Address.of(url.searchParams.get("address") ?? "")
    if (address === undefined) {
      fault(response, 400, "address_invalid")
      return
    }
    const entry = this.#world.inspect(address)
    if (entry === undefined) {
      fault(response, 404, "address_unknown")
      return
    }
    const wire: WireMemoryEntry = entry.kind === "blob"
      ? { kind: "blob", address: entry.blob.address.value, size: entry.blob.size }
      : { kind: "block", block: wireBlock(this.#world, entry.block), size: entry.size }
    answer(response, 200, wire)
  }

  /** THE SPINE DOOR: one page of the primary lineage, newest first —
   * the walk every register derivation folds, served as compact rows so
   * the memory screen can show the LINE without pulling the record
   * whole. A pure projection: summaries are derived, nothing commits. */
  #lineage(response: ServerResponse, url: URL): void {
    const spoken = url.searchParams.get("from")
    const from = spoken === null || spoken === "" ? this.#world.registers.head : Address.of(spoken)
    if (from === undefined) {
      fault(response, 400, "address_invalid")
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
          fault(response, 404, "address_unknown", "the lineage walks blocks — a blob has no line")
          return
        }
        cursor = undefined
        break
      }
      rows.push(lineageRow(block))
      cursor = block.parents[0]
    }
    answer(response, 200, { rows, ...(cursor === undefined ? {} : { next: cursor.value }) } satisfies LineagePage)
  }

  #bundle(response: ServerResponse, url: URL): void {
    try {
      const root = Address.parse(url.searchParams.get("root") ?? "")
      const bytes = this.#world.export(root).encode()
      response.writeHead(200, headers({ "content-type": BUNDLE_TYPE, "content-length": String(bytes.length) }))
      response.end(bytes)
    } catch {
      fault(response, 404, "root_unknown")
    }
  }

  async #installBundle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const bytes = await this.#readBytes(request, this.#uploadLimit)
    const bundle = Bundle.decode(bytes)
    const roots = this.#world.import(bundle)
    answer(response, 201, { committed: bundle.closure.entries.map((entry) => entry.address.value), roots: roots.map((root) => root.value) } satisfies BundleReceipt)
  }

  /** THE PEER DOOR (§12): transport over the world's admission — the door
   * object verifies, admits, imports and commits; this route only carries
   * bytes and states the verdict. */
  async #peerWord(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (this.#peers === undefined) {
      fault(response, 404, "peer_disabled", "this installation has no roster — add peers.json beside the root and restart")
      return
    }
    const bytes = await this.#readBytes(request, this.#uploadLimit)
    const admission = this.#peers.admit(bytes)
    if ("refused" in admission) {
      const status = admission.refused === "peer_unknown" || admission.refused === "peer_signature_invalid" || admission.refused === "peer_sender_mismatch" ? 403 : 400
      this.#logger?.info("peer_refused", { code: admission.refused })
      fault(response, status, admission.refused, admission.hint)
      return
    }
    this.#logger?.info("peer_admitted", { message: admission.message, ...(admission.already === true ? { already: true } : {}) })
    answer(response, 201, { ok: true, message: admission.message, ...(admission.already === true ? { already: true } : {}) } satisfies PeerReceipt)
  }

  #stream(request: IncomingMessage, response: ServerResponse): void {
    response.writeHead(200, headers({ "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" }))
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

  /** A process route and the view door accept the opaque page frame (the
   * sandbox's "null") and the configured origins: the page's whole reach on
   * this origin, the prelude reporting every door outside it. */
  #pageOriginAllowed(origin: string | undefined): boolean {
    return origin === "null" || this.#originAllowed(origin)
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

  async #readJson(request: IncomingMessage): Promise<WireJson> {
    const bytes = await this.#readBytes(request, 1_000_000)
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
    return Buffer.concat(chunks)
  }
}
