import { createServer } from "node:http"
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http"
import { WebSocketServer } from "ws"
import type { WebSocket } from "ws"
import type { Logger } from "../infra/log.ts"
import { Address } from "../memory/address.ts"
import { encodeHex } from "../processor/hex.ts"
import { isJsonObject, type Json } from "../processor/json.ts"
import type { ContentItem, Event, OutputItem } from "../processor/record.ts"
import type { InputContent } from "../processor/processor.ts"
import type { World } from "../world/world.ts"
import { answer, fault, headers } from "./answer.ts"
import { inputContent } from "./input.ts"
import { HEARTBEAT_MS, type Notification, type StatePage, type TracePage, type WireBlock, type WireContext, type WireTraceContentItem, type WireTraceEvent, type WireTraceItem } from "./wire.ts"

export type ModelSelectionPort = Readonly<{
  current(): string
  names(): readonly string[]
  select(name: string): void
}>

export type ServerOptions = Readonly<{
  world: World
  models?: ModelSelectionPort
  logger?: Logger
  origins?: readonly string[]
  requestBytes?: number
}>

const contextPage = (world: World): WireContext => {
  const context = world.compile()
  return {
    system: context.system,
    argument: context.argument,
    messages: context.messages.map((message) => ({
      ...message,
      content: message.content.map((part) => part.kind === "text" ? part : { kind: "data" as const, address: part.address, mediaType: part.mediaType }),
    })),
    tools: context.tools,
    addresses: [...context.addresses].sort(),
  }
}

const blockPage = (world: World, address: Address): WireBlock | undefined => {
  const block = world.read(address)
  return block === undefined ? undefined : {
    address: address.toString(),
    data: encodeHex(block.data()),
    edges: block.edges.map(String),
  }
}

const traceContentItem = (item: ContentItem): WireTraceContentItem => {
  if (item.kind === "text") return item
  return { ...item, address: item.address.toString() }
}

const traceItem = (item: OutputItem): WireTraceItem => item.kind === "invoke"
  ? { kind: item.kind, tool: item.tool.toString(), argument: item.argument.toString() }
  : traceContentItem(item)

const traceEvent = (event: Event): WireTraceEvent => {
  if (event.kind === "origin") return { kind: event.kind, target: event.target.toString(), argument: event.argument.toString() }
  if (event.kind === "frame") return { kind: event.kind, request: event.request.toString(), slot: event.slot }
  if (event.kind === "selection") return { kind: event.kind, predecessor: event.predecessor.toString(), head: event.head.toString() }
  if (event.kind === "input") return { kind: event.kind, predecessor: event.predecessor.toString(), content: event.content.map(traceContentItem) }
  if (event.kind === "rejection") return { kind: event.kind, predecessor: event.predecessor.toString(), reason: event.reason }
  if (event.kind === "output") return { kind: event.kind, predecessor: event.predecessor.toString(), items: event.items.map(traceItem) }
  if (event.kind === "return") return { kind: event.kind, predecessor: event.predecessor.toString(), content: event.content.map(traceContentItem), value: event.value.toString() }
  return { kind: event.kind, predecessor: event.predecessor.toString(), request: event.request.toString(), slot: event.slot, value: event.value.toString() }
}

/** HTTP and WebSocket transport over the public World door. */
export class BerryServer {
  readonly #world: World
  readonly #models: ModelSelectionPort | undefined
  readonly #logger: Logger | undefined
  readonly #origins: readonly string[]
  readonly #requestBytes: number
  readonly #http: HttpServer
  readonly #webSockets = new WebSocketServer({ noServer: true })
  readonly #sockets = new Set<WebSocket>()
  readonly #unsubscribeHead: () => void
  readonly #unsubscribeActivity: () => void
  readonly #heartbeat: ReturnType<typeof setInterval>

  constructor(options: ServerOptions) {
    this.#world = options.world
    this.#models = options.models
    this.#logger = options.logger
    this.#origins = options.origins ?? []
    this.#requestBytes = options.requestBytes ?? 33_554_432
    if (!Number.isSafeInteger(this.#requestBytes) || this.#requestBytes <= 0) throw new Error("requestBytes must be a positive integer")
    this.#http = createServer((request, response) => {
      this.#handle(request, response).catch((error: unknown) => {
        const hint = error instanceof Error ? error.message : String(error)
        this.#logger?.fault("request", { hint })
        if (!response.headersSent) fault(response, 400, "request_failed", hint)
        else response.end()
      })
    })
    this.#http.on("upgrade", (request, socket, head) => {
      const url = new URL(request.url ?? "/", "http://berry")
      if (url.pathname !== "/events" || !this.#originAllowed(request.headers.origin)) {
        socket.destroy()
        return
      }
      this.#webSockets.handleUpgrade(request, socket, head, (webSocket) => this.#connected(webSocket))
    })
    this.#unsubscribeHead = this.#world.subscribe((head) => this.#broadcast({ kind: "head", head: head.toString() }))
    this.#unsubscribeActivity = this.#world.subscribeActivity((busy) => this.#broadcast({ kind: "activity", busy }))
    this.#heartbeat = setInterval(() => this.#broadcast({ kind: "heartbeat" }), HEARTBEAT_MS)
    this.#heartbeat.unref()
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
    clearInterval(this.#heartbeat)
    this.#unsubscribeHead()
    this.#unsubscribeActivity()
    for (const socket of this.#sockets) socket.close()
    this.#webSockets.close()
    if (!this.#http.listening) return
    await new Promise<void>((resolve, reject) => this.#http.close((error) => error === undefined ? resolve() : reject(error)))
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://berry")
    if (!this.#originAllowed(request.headers.origin)) {
      fault(response, 403, "origin_forbidden")
      return
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204, headers({ "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type" }))
      response.end()
      return
    }
    const route = `${request.method} ${url.pathname}`
    this.#logger?.trace("request", { route })
    if (route === "GET /state") {
      answer(response, 200, this.#state(), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /trace") {
      answer(response, 200, this.#trace(), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /compile") {
      answer(response, 200, contextPage(this.#world), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /memory") {
      let address: Address
      try { address = Address.parse(url.searchParams.get("address") ?? "") } catch {
        fault(response, 400, "invalid_address")
        return
      }
      const block = blockPage(this.#world, address)
      if (block === undefined) fault(response, 404, "address_absent")
      else answer(response, 200, block, { "cache-control": "public, max-age=31536000, immutable" })
      return
    }
    if (route === "GET /data") {
      let address: Address
      try { address = Address.parse(url.searchParams.get("address") ?? "") } catch {
        fault(response, 400, "invalid_address")
        return
      }
      const block = this.#world.read(address)
      if (block === undefined) {
        fault(response, 404, "address_absent")
        return
      }
      response.writeHead(200, headers({ "content-type": "application/octet-stream", "content-length": String(block.data().length), "cache-control": "public, max-age=31536000, immutable" }))
      response.end(block.data())
      return
    }
    if (route === "GET /bundle") {
      const bundle = this.#world.export()
      response.writeHead(200, headers({ "content-type": "application/octet-stream", "content-length": String(bundle.length) }))
      response.end(bundle)
      return
    }
    if (route === "POST /send") {
      const body = await this.#body(request)
      if (!isJsonObject(body) || Object.keys(body).length !== 1) {
        fault(response, 400, "invalid_input")
        return
      }
      let content: InputContent
      try { content = inputContent(body["content"] as Json) } catch (error) {
        fault(response, 400, "invalid_input", error instanceof Error ? error.message : String(error))
        return
      }
      const result = await this.#world.input(content)
      answer(response, 200, { head: result.head.toString(), steps: result.steps })
      return
    }
    if (route === "POST /resume") {
      const result = await this.#world.resume()
      answer(response, 200, { head: result.head.toString(), steps: result.steps })
      return
    }
    if (route === "POST /interrupt") {
      answer(response, 200, { interrupted: await this.#world.interrupt(), head: this.#world.head.toString() })
      return
    }
    if (route === "POST /model") {
      const models = this.#models
      if (models === undefined) {
        fault(response, 403, "model_fixed")
        return
      }
      const body = await this.#body(request)
      if (!isJsonObject(body) || typeof body["name"] !== "string" || Object.keys(body).length !== 1) {
        fault(response, 400, "invalid_model")
        return
      }
      models.select(body["name"])
      answer(response, 200, this.#state())
      return
    }
    fault(response, 404, "route_absent")
  }

  #state(): StatePage {
    return {
      head: this.#world.head.toString(),
      busy: this.#world.busy,
      status: this.#world.status,
      model: this.#models?.current() ?? null,
      models: this.#models?.names() ?? [],
    }
  }

  #trace(): TracePage {
    const trace = this.#world.trace()
    const state = this.#state()
    return {
      ...state,
      head: trace.registers.head.toString(),
      base: trace.registers.base.toString(),
      tag: trace.registers.tag.toString(),
      ...(trace.registers.frame === undefined ? {} : { frame: trace.registers.frame.toString() }),
      events: trace.events.map(({ address, event }) => ({ address: address.toString(), event: traceEvent(event) })),
    }
  }

  async #body(request: IncomingMessage): Promise<Json> {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += bytes.length
      if (size > this.#requestBytes) throw new Error(`request exceeds ${this.#requestBytes} bytes`)
      chunks.push(bytes)
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Json
  }

  #originAllowed(origin: string | undefined): boolean {
    if (origin === undefined) return true
    if (origin === "berry://app") return true
    try {
      const url = new URL(origin)
      return url.protocol === "file:" || url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1" || this.#origins.includes(origin)
    } catch {
      return false
    }
  }

  #connected(socket: WebSocket): void {
    this.#sockets.add(socket)
    socket.once("close", () => this.#sockets.delete(socket))
    socket.send(JSON.stringify(this.#state()))
  }

  #broadcast(notification: Notification): void {
    const message = JSON.stringify(notification)
    for (const socket of this.#sockets) if (socket.readyState === socket.OPEN) socket.send(message)
  }
}
