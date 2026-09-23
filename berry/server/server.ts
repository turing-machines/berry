import type { Block } from "../memory/block.ts"
import { errorMessage } from "../utils/errors.cjs"
import { parseJson } from "../utils/parse-json.cjs"
import { encodeHex } from "../utils/hex.ts"
import { decodeUtf8 } from "../utils/utf8.ts"
import { playbackType } from "../utils/media.ts"
import { byteRange } from "./byte-range.ts"
import type { LinkPreviews } from "./link-preview.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
export { sessionTitle } from "../processor/session-view.ts"
import type { SessionKind } from "../world/session.ts"
import { createServer } from "node:http"
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http"
import { WebSocketServer, type WebSocket } from "ws"
import type { Duplex } from "node:stream"
import type { AccessPolicy, AccessDecision } from "./access.ts"
import type { Logger } from "../utils/log.ts"
import { Address } from "../memory/address.ts"
import type { ContentItem, Event, OutputItem, PersonClock } from "../processor/record.ts"
import { personClock, readEvent } from "../processor/record.ts"
import type { InputContent } from "../processor/processor.ts"
import type { World } from "../world/world.ts"
import { answer, fault, headers } from "./answer.ts"
import { secretDoor, type SecretsPort } from "./secrets.ts"
import { inputContent } from "./input.ts"
import { mediaParts, MessageMedia } from "./media.ts"
import { Screens } from "./screen.ts"
import { Conversation, RecordingList, resolveRecording, transcriptPage } from "./conversation.ts"
import { Notices } from "./notices.ts"
import type { AttentionPort, NoticeDelivery } from "../world/attention.ts"

/** The most messages one page of a feed carries: a reader pages, never pulls a line whole through one answer. */
const CONVERSATION_PAGE_LIMIT = 500
/** One line's sound at most: ten minutes of samples, a line the stream's own bound never reaches. */
const SOUND_SPAN = 16_000 * 600
import { SCREEN_SANDBOX, SCREEN_REPORT_BYTES } from "./wire.ts"
import type { Browsers, BrowserPeer } from "../world/browser.ts"
import type { Casts } from "../world/cast.ts"
import type { VoiceCallHost } from "../world/voice-call.ts"
import type { RecordingHost } from "../world/recording.ts"
import { AUDIO_SOURCES, type AudioSource, type MediaPeers } from "../world/media.ts"
import type { RecordingSounds } from "../world/audio.ts"
import { VoiceCallSocket } from "./voice-call-socket.ts"
import { RecordingSocket } from "./recording-socket.ts"
/** What the server holds of a media socket, a call's or a recording's: its end and its finish. */
type MediaWire = Readonly<{ finished: Promise<void>; close(code?: string): Promise<void> }>
import { HEARTBEAT_MS, type Notification, type WireGenerating, type StatePage, type TracePage, type WireContext, type WireRecording, type WireTraceContentItem, type WireTraceEvent, type WireTraceItem, type UsagePage } from "./wire.ts"

export type ModelSelectionPort = Readonly<{
  current(): string
  names(): readonly string[]
  select(name: string): void
}>

export type ServerOptions = Readonly<{
  linkPreviews?: LinkPreviews
  access?: AccessPolicy
  models?: ModelSelectionPort
  logger?: Logger
  origins?: readonly string[]
  requestBytes?: number
  browsers?: Browsers
  casts?: Casts
  calls?: VoiceCallHost
  recordings?: RecordingHost
  /** A captured recording's kept sound, where the host keeps it without a composed runtime. */
  sounds?: RecordingSounds
  media?: MediaPeers
  /** What the machine's generations have cost, where the host meters spend without a composed runtime. */
  usage?: () => UsagePage
  /** Where words nobody saw are told, where the host names a deliverer without a composed runtime. */
  delivery?: NoticeDelivery
}> & (Readonly<{ world: World; runtime?: never }> | Readonly<{ world?: never; runtime: RuntimePort }>)

/** Composed lifecycle; transport never owns a directory or account. */
/** A session's generation as the composition tells it: what it is making, or that it has ended. */
type SessionProgress = Omit<WireGenerating, "kind" | "root">

type RuntimePort = Readonly<{
  linkPreviews?: LinkPreviews
  /** The machine's one owner of secrets, for the Settings pane and a card that asks for a key. */
  secrets?: SecretsPort
  ready: Promise<void>
  identity: string
  world: World
  browsers: Browsers
  casts: Casts
  /** The screen of the page standing at a workspace path, made through the file port. */
  pages?: Readonly<{ screen(path: string): Promise<Address> }>
  generation: string
  /** What each session's generation is making right now, for the clients that watch. */
  generations?: Readonly<{ current(): readonly SessionProgress[]; subscribe(listener: (progress: SessionProgress) => void): () => void }>
  resetting: boolean
  updating?: boolean
  reset(): Promise<void>
  media?: MediaPeers
  /** Whether a session launched on this target is the host's own routine, whose words it delivers to the feed: no chip
   * and no listing for it. */
  /** The kind of session a program runs as; a kind no client lists (a summary, a classification) is not listed. */
  sessionKind?(target: Address): SessionKind
  /** The one road that interrupts a session on the person's Stop: no session named is the chat's reply. A session
   * that is not interrupted, a call, the machine's own, refuses with its reason. */
  interrupt?(session?: Address): Promise<boolean>
  /** Whether the composition can transcribe a microphone into a recording; absent means as `startRecording` says. */
  recordingOffered?: boolean
  /** Each captured recording's sound, lane by lane, where the composition keeps it. */
  sounds?: RecordingSounds
  mediaRequests?: readonly Readonly<{ sessid: string; kind: "call" | "recording" }>[]
  /** What the machine's generations have cost, and the budget they stand under. */
  usage?(): UsagePage
  /** How loudly a reply the person has not seen should reach them, classified once per reply by the seed's attention program. */
  attention?: AttentionPort
  /** Where words that landed while nobody was looking are told, so a client that is not running can be reached; a
   * composition whose host named no deliverer answers undefined. */
  delivery?: NoticeDelivery | undefined
}> & Partial<VoiceCallHost> & Partial<RecordingHost>

export type SessionSpan = Readonly<{ began?: string; ended?: string }>

/** The wall-time span a session's own record shows: its first and last admission clocks. The record has no
 * clock of its own; each admission's observation carries the time the machine saw. A span is kept by the head it was
 * read at and extended back only to that head as the line grows, so an unchanged or ended session is not read again:
 * every listing read each session's line back to its origin, the machine's whole root line among them. */
export class SessionSpans {
  readonly #memory: Readonly<{ get(address: Address): Block | undefined }>
  readonly #held = new Map<string, SessionSpan & Readonly<{ head: Address }>>()

  constructor(memory: Readonly<{ get(address: Address): Block | undefined }>) { this.#memory = memory }

  span(sessid: Address, head: Address): SessionSpan {
    const key = sessid.toString(), held = this.#held.get(key)
    let span: SessionSpan
    if (held !== undefined && held.head.equals(head)) span = held
    else {
      let began: string | undefined, ended: string | undefined, met = false
      let cursor: Address | undefined = head
      for (let steps = 0; cursor !== undefined && steps < 16_384; steps++) {
        if (held !== undefined && cursor.equals(held.head)) { met = true; break }
        const event = readEvent(this.#memory, cursor)
        if (event.kind === "observation") {
          const block = this.#memory.get(event.value)
          try {
            const value = block === undefined ? undefined : decodeJson(block.data())
            if (isJsonObject(value) && typeof value["utc"] === "string" && Number.isFinite(Date.parse(value["utc"]))) { ended ??= value["utc"]; began = value["utc"] }
          } catch { /* An unreadable clock is not a span. */ }
        }
        if (event.kind === "origin") break
        cursor = "predecessor" in event ? event.predecessor : undefined
      }
      if (met) { began = held!.began ?? began; ended = ended ?? held!.ended }
      span = { ...(began === undefined ? {} : { began }), ...(ended === undefined ? {} : { ended }) }
      this.#held.set(key, { ...span, head })
    }
    return { ...(span.began === undefined ? {} : { began: span.began }), ...(span.ended === undefined ? {} : { ended: span.ended }) }
  }

  /** Only the sessions a listing names are kept. */
  retain(sessids: ReadonlySet<string>): void {
    for (const key of this.#held.keys()) if (!sessids.has(key)) this.#held.delete(key)
  }
}

/** HTTP reads accept the graph reference spelling; identity stays a full Address. */
const queryAddress = (value: string | null): Address => {
  const text = value ?? ""
  try { return Address.parse(text.startsWith("sha256:") ? text.slice(7) : text) } catch {
    throw new Error("address requires all 64 lowercase hex digits, optionally prefixed with sha256:. Screen routes select the descriptor returned by store, not its content file.")
  }
}

const contextPage = (world: World, sessid?: Address): WireContext => {
  const context = world.compile(sessid)
  const media = (address: string | undefined) => {
    if (address === undefined) return {}
    const block = world.read(queryAddress(address))
    const parts = block === undefined ? [] : mediaParts(block)
    return parts.length === 0 ? {} : { media: parts }
  }
  return {
    system: context.system,
    ...(context.systemAddress === undefined ? {} : { systemAddress: context.systemAddress }),
    ...(context.argument === undefined ? {} : { argument: context.argument }),
    messages: new MessageMedia(world).project(context.messages.map((message) => ({
      ...message,
      ...media(message.address),
      ...(message.role === "assistant" && message.continuation !== undefined ? { continuation: { address: message.continuation.address, mediaType: message.continuation.mediaType } } : {}),
      content: message.content.map((part) => part.kind === "text" ? part : {
        kind: "data" as const, address: part.address, mediaType: part.mediaType,
        ...(part.mediaType === "text/plain" || part.mediaType === "application/json" ? { text: decodeUtf8(part.data) } : {}),
      }),
    }))),
    tools: context.tools,
    addresses: context.addresses,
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
  if (event.kind === "origin") return { kind: event.kind, target: event.target.toString(), argument: event.argument.toString(), ...(event.parent === undefined ? {} : { parent: event.parent.toString() }) }
  if (event.kind === "frame") return { kind: event.kind, request: event.request.toString(), slot: event.slot }
  if (event.kind === "context") return { kind: event.kind, predecessor: event.predecessor.toString(), target: event.target.toString() }
  if (event.kind === "control") return { kind: event.kind, predecessor: event.predecessor.toString(), path: event.path, at: event.at.toString(), ...(event.request === undefined ? {} : { request: event.request.toString() }) }
  if (event.kind === "selection" || event.kind === "session") return { kind: event.kind, predecessor: event.predecessor.toString(), head: event.head.toString() }
  if (event.kind === "input") return { kind: event.kind, predecessor: event.predecessor.toString(), content: event.content.map(traceContentItem), ...(event.contentAddress === undefined ? {} : { contentAddress: event.contentAddress.toString() }), ...(event.source === undefined ? {} : { source: event.source }), ...(event.origin === undefined ? {} : { origin: event.origin }), ...(event.wake === undefined ? {} : { wake: event.wake }) }
  if (event.kind === "observation" || event.kind === "base") return { kind: event.kind, predecessor: event.predecessor.toString(), value: event.value.toString() }
  if (event.kind === "fold") return { kind: event.kind, predecessor: event.predecessor.toString(), by: event.by, entries: event.entries.map(entry => ({ request: entry.request.toString(), slot: entry.slot, head: entry.head })) }
  if (event.kind === "rejection") return { kind: event.kind, predecessor: event.predecessor.toString(), reason: event.reason }
  const continuation = (event.kind === "output" || event.kind === "return") && event.continuation !== undefined ? { continuation: traceContentItem(event.continuation) } : {}
  if (event.kind === "output") return { kind: event.kind, predecessor: event.predecessor.toString(), items: event.items.map(traceItem), ...(event.contentAddress === undefined ? {} : { contentAddress: event.contentAddress.toString() }), ...continuation, ...(event.source === undefined ? {} : { source: event.source }), ...(event.awaitInput === undefined ? {} : { awaitInput: event.awaitInput }) }
  if (event.kind === "return") return { kind: event.kind, predecessor: event.predecessor.toString(), value: event.value.toString(), ...continuation, ...(event.source === undefined ? {} : { source: event.source }) }
  return { kind: event.kind, predecessor: event.predecessor.toString(), request: event.request.toString(), slot: event.slot, value: event.value.toString() }
}

/** The roads of the machine's own pages, the only ones its browser reads under a drive capability: a site's tree, a
 * single-file screen and its data, and the workspace door that sends a reader to the screen of a path. */
const OWN_PAGES = /^\/(?:site\/|workspace\/|screen\/(?:frame|data)$)/

/** HTTP and WebSocket transport over the public World door. */
export class BerryServer {
  readonly #accessPolicy: AccessPolicy | undefined
  readonly #options: ServerOptions
  get #world(): World { return this.#options.runtime?.world ?? this.#options.world! }
  /** Disposable projections the feed reads on every refresh, kept as the record grows; a reset's new line starts them over. */
  readonly #spans = new SessionSpans({ get: (address: Address) => this.#world.read(address) })
  readonly #recordingList = new RecordingList(() => this.#world)
  get #screens(): Screens { return new Screens(this.#world) }
  get #browsers(): Browsers | undefined { return this.#options.runtime?.browsers ?? this.#options.browsers }
  get #casts(): Casts | undefined { return this.#options.runtime?.casts ?? this.#options.casts }
  readonly #browserSockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 })
  readonly #callSockets = new WebSocketServer({ noServer: true, maxPayload: 65_536 })
  readonly #calls = new Set<MediaWire>()
  #resetting = false
  #closed = false
  readonly #models: ModelSelectionPort | undefined
  readonly #logger: Logger | undefined
  readonly #origins: readonly string[]
  readonly #requestBytes: number
  readonly #http: HttpServer
  readonly #webSockets = new WebSocketServer({ noServer: true })
  readonly #attention = new Map<WebSocket, boolean>()
  readonly #attentionPort: AttentionPort | undefined
  /** The root head last examined for words nobody saw: set where the watch begins, so a start tells of nothing old. */
  #noticed: Address | undefined
  #telling = false
  #tellAgain = false
  #unsubscribeHead: () => void = () => {}
  #unsubscribeActivity: () => void = () => {}
  #unsubscribeBrowsers: () => void = () => {}
  #unsubscribeGenerations: () => void = () => {}
  readonly #heartbeat: ReturnType<typeof setInterval>

  constructor(options: ServerOptions) {
    this.#attentionPort = options.runtime?.attention
    this.#accessPolicy = options.access
    this.#options = options
    this.#models = options.models
    this.#logger = options.logger
    this.#origins = options.origins ?? []
    // An album of native media rides whole up to 48 MiB of bytes, which base64 and JSON carry in 64 MiB and change.
    this.#requestBytes = options.requestBytes ?? 100_663_296
    if (!Number.isSafeInteger(this.#requestBytes) || this.#requestBytes <= 0) throw new Error("requestBytes must be a positive integer")
    this.#http = createServer((request, response) => {
      this.#handle(request, response).catch((error: unknown) => {
        const hint = errorMessage(error)
        const updating = error instanceof Error && "code" in error && error.code === "machine_updating"
        // A key the input door could not store refuses the message whole: nothing of it was recorded, and the client
        // says so in the words the intake chose, which never carry the value.
        const unsealed = error instanceof Error && "code" in error && error.code === "secret_not_stored"
        if (!updating && !unsealed) this.#logger?.fault("request", { hint })
        if (!response.headersSent) {
          fault(response, updating ? 503 : unsealed ? 422 : 400, updating ? "machine_updating" : unsealed ? "secret_not_stored" : "request_failed", hint)
        }
        else response.end()
      })
    })
    this.#http.on("upgrade", (request, socket, head) => {
      void this.#upgrade(request, socket, head).catch(() => socket.destroy())
    })
    this.#heartbeat = setInterval(() => this.#broadcast({ kind: "heartbeat" }), HEARTBEAT_MS)
    this.#heartbeat.unref()
  }

  #watch(): void {
    this.#unsubscribeHead()
    this.#unsubscribeActivity()
    this.#unsubscribeBrowsers()
    // A server may listen before its machine starts: no head has been examined then, and the first one that lands is
    // where the telling begins (a Cloud fixture listened over a composition not yet started and `listen` threw).
    this.#noticed = this.#world.started ? this.#world.execution(undefined)?.registers.head : undefined
    this.#unsubscribeHead = this.#world.subscribe(head => { this.#broadcast({ kind: "head", head: head.toString() }); void this.#away() })
    this.#unsubscribeActivity = this.#world.subscribeActivity(busy => this.#broadcast({ kind: "activity", busy }))
    // A page opens before the receipt that names it lands: the viewer that hosts it must hear of it now, not at the next head.
    this.#unsubscribeBrowsers = this.#browsers?.subscribe(() => this.#broadcast({ kind: "browsers" })) ?? (() => {})
    // What a generation is making is told as it comes, whole in the word itself: a client draws it and asks nothing.
    this.#unsubscribeGenerations()
    this.#unsubscribeGenerations = this.#options.runtime?.generations?.subscribe(progress => this.#broadcast(this.#generating(progress))) ?? (() => {})
  }


  async #authorize(request: IncomingMessage, upgrade: boolean): Promise<AccessDecision | Readonly<{ allowed: false; status: 503 }>> {
    if (this.#accessPolicy === undefined) return { allowed: true }
    const controller = new AbortController()
    const disconnect = (): void => controller.abort()
    request.socket.once("close", disconnect)
    const timeout = setTimeout(() => controller.abort(), 5_000)
    timeout.unref()
    try {
      return await Promise.race([
        Promise.resolve(this.#accessPolicy.authorize({
          method: request.method ?? "GET",
          url: request.url ?? "/",
          headers: request.headers,
          upgrade,
        }, controller.signal)).then(decision => {
          if (controller.signal.aborted && decision.allowed) decision.release?.()
          return decision
        }),
        new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("access timeout")), { once: true })),
      ])
    } catch {
      return { allowed: false, status: 503 }
    } finally {
      clearTimeout(timeout)
      request.socket.removeListener("close", disconnect)
    }
  }

  #guard(wire: WebSocket, access: Extract<AccessDecision, { allowed: true }>, route: string): boolean {
    const lifetime = access.lifetime
    // A revoked grant is the one way this machine ends a client's socket; a phone that reconnected every few seconds
    // through an evening had nothing in any log to say so (2026-09-21).
    const revoke = (): void => { this.#logger?.warn("socket.revoked", { route }); wire.terminate() }
    if (lifetime?.aborted) { revoke(); return false }
    lifetime?.addEventListener("abort", revoke, { once: true })
    wire.once("close", () => lifetime?.removeEventListener("abort", revoke))
    return true
  }

  async #upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const access = await this.#authorize(request, true)
    if (access.allowed) {
      if (socket.destroyed) { access.release?.(); return }
      socket.once("close", () => access.release?.())
    }
    if (!access.allowed || access.lifetime?.aborted) {
      const status = access.allowed ? 401 : access.status
      socket.end(`HTTP/1.1 ${status} Access refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
      return
    }
    const url = new URL(request.url ?? "/", "http://berry")
    if (this.#closed || this.#resetting || this.#options.runtime?.resetting || this.#options.runtime?.updating) { socket.destroy(); return }
    if (url.pathname === "/voice" && this.#originAllowed(request.headers.origin)) {
      const runtime = this.#options.runtime
      const selected = this.#options.calls ?? (runtime?.startCall && runtime.liveModelNames ? {
        liveModelNames: runtime.liveModelNames,
        startCall: runtime.startCall.bind(runtime),
      } : undefined)
      const lifetimes = [runtime?.lifetime, this.#options.calls?.lifetime].filter((value): value is AbortSignal => value !== undefined)
      const host = selected === undefined ? undefined : {
        liveModelNames: selected.liveModelNames,
        startCall: selected.startCall.bind(selected),
        ...(lifetimes.length === 0 ? {} : { lifetime: AbortSignal.any(lifetimes) }),
      }
      const media = runtime?.media ?? this.#options.media
      if (!host?.liveModelNames.length || !media || this.#calls.size >= 8) {
        socket.end("HTTP/1.1 503 Calls unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
        return
      }
      this.#callSockets.handleUpgrade(request, socket, head, wire => {
        if (!this.#guard(wire, access, url.pathname)) return
        this.#track(new VoiceCallSocket(wire, host, media, this.#logger))
      })
      return
    }
    if (url.pathname === "/record" && this.#originAllowed(request.headers.origin)) {
      // The same road as a call, owned by a recording: offered where the composition can transcribe.
      const runtime = this.#options.runtime
      const selected = this.#options.recordings ?? (runtime?.startRecording && runtime.recordingOffered !== false ? { startRecording: runtime.startRecording.bind(runtime) } : undefined)
      const lifetimes = [runtime?.lifetime, this.#options.recordings?.lifetime].filter((value): value is AbortSignal => value !== undefined)
      const host = selected === undefined ? undefined : { startRecording: selected.startRecording.bind(selected), ...(lifetimes.length === 0 ? {} : { lifetime: AbortSignal.any(lifetimes) }) }
      const media = runtime?.media ?? this.#options.media
      if (!host || !media || this.#calls.size >= 8) {
        socket.end("HTTP/1.1 503 Recording unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
        return
      }
      this.#callSockets.handleUpgrade(request, socket, head, wire => {
        if (!this.#guard(wire, access, url.pathname)) return
        this.#track(new RecordingSocket(wire, host, media, this.#logger))
      })
      return
    }
    const cast = /^\/cast\/([^/]+)\/(view|feed)$/.exec(url.pathname)
    if (cast !== null && this.#originAllowed(request.headers.origin)) {
      const side = cast[2] as "view" | "feed"
      const session = this.#casts?.find(cast[1]!, side)
      if (session === undefined) { socket.destroy(); return }
      this.#browserSockets.handleUpgrade(request, socket, head, wire => {
        if (!this.#guard(wire, access, url.pathname)) return
        try {
          let heldFrame: string | undefined
          const send = (message: string): void => {
            if (wire.readyState === wire.OPEN) wire.send(message)
          }
          const peer = {
            send: (event: string, value: Json) => {
              const message = JSON.stringify({ event, value })
              // A slow viewer holds one newest frame, never a frame queue.
              if (event === "frame" && wire.bufferedAmount > 0) heldFrame = message
              else {
                if (event === "frame") heldFrame = undefined
                if (wire.bufferedAmount > 1_048_576) wire.close(1009, "cast consumer is too slow")
                else send(message)
              }
            },
            close: () => wire.close(),
          }
          const detach = session.attach(side, peer)
          const flush = setInterval(() => {
            if (heldFrame !== undefined && wire.bufferedAmount === 0) {
              send(heldFrame)
              heldFrame = undefined
            }
          }, 33)
          flush.unref()
          wire.on("close", () => { clearInterval(flush); detach() })
          wire.on("error", () => { clearInterval(flush); detach() })
          if (side === "view") wire.on("message", data => {
            try {
              const text = data.toString()
              if (Buffer.byteLength(text) > 16_384) throw new Error("cast input exceeds its bound")
              const value = parseJson(text)
              if (!isJsonObject(value) || typeof value["action"] !== "string") throw new Error("invalid cast viewer message")
              const result = session.viewer(value["action"], value["value"] ?? null, peer)
              if (isJsonObject(result) && result["accepted"] === false) send(JSON.stringify({ event: "refused", value: result }))
            } catch { wire.close(1008, "invalid cast input") }
          })
        } catch { wire.close(1008, "cast connection refused") }
      })
      return
    }
    const browser = /^\/browser\/([^/]+)\/(host|drive)$/.exec(url.pathname)
    if (browser !== null && this.#originAllowed(request.headers.origin)) {
      const side = browser[2] as "host" | "drive"
      const session = this.#browsers?.find(browser[1]!, side)
      const client = url.searchParams.get("client") ?? ""
      if (session === undefined || (side === "host" && (session.managed || client.length < 1 || client.length > 128))) { socket.destroy(); return }
      this.#browserSockets.handleUpgrade(request, socket, head, wire => {
        if (!this.#guard(wire, access, url.pathname)) return
        const peer: BrowserPeer = {
          send: message => {
            if (wire.bufferedAmount > 64 * 1024 * 1024) wire.close(1009, "browser consumer is too slow")
            else if (wire.readyState === wire.OPEN) wire.send(message)
          },
          close: reason => wire.close(1000, reason),
        }
        try {
          const detach = side === "host" ? session.host(peer, client) : session.driver(peer)
          wire.on("close", detach)
          wire.on("error", detach)
          wire.on("message", data => {
            try {
              if (side === "host") session.fromHost(peer, data.toString())
              else session.fromDriver(peer, data.toString())
            } catch { wire.close(1008, "invalid browser message") }
          })
        } catch { wire.close(1008, "browser host refused") }
      })
      return
    }
    if (url.pathname !== "/events" || !this.#originAllowed(request.headers.origin)) {
      socket.destroy()
      return
    }
    this.#webSockets.handleUpgrade(request, socket, head, (webSocket) => {
      if (!this.#guard(webSocket, access, url.pathname)) return
      webSocket.send(JSON.stringify(this.#state()))
      for (const progress of this.#options.runtime?.generations?.current() ?? []) webSocket.send(JSON.stringify(this.#generating(progress)))
      // The one word a client says on this wakeup channel: whether the person is looking. Anything else ends it.
      webSocket.on("message", (data, binary) => {
        try {
          if (binary || data.toString().length > 256) throw new Error("invalid attention message")
          const value = parseJson(data.toString())
          if (!isJsonObject(value) || typeof value["attention"] !== "boolean") throw new Error("invalid attention message")
          this.#attention.set(webSocket, value["attention"])
        } catch { webSocket.close(1008, "invalid attention message") }
      })
      webSocket.once("close", () => this.#attention.delete(webSocket))
    })

  }

  async listen(port: number, host = "127.0.0.1"): Promise<void> {
    await this.#options.runtime?.ready
    this.#watch()
    if (this.#accessPolicy === undefined && !["127.0.0.1", "::1", "localhost"].includes(host)) return Promise.reject(new Error("non-loopback listeners require an access policy"))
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
    this.#closed = true
    clearInterval(this.#heartbeat)
    this.#unsubscribeHead()
    this.#unsubscribeActivity()
    this.#unsubscribeBrowsers()
    this.#unsubscribeGenerations()
    for (const socket of this.#webSockets.clients) socket.terminate()
    this.#webSockets.close()
    for (const socket of this.#browserSockets.clients) socket.terminate()
    this.#browserSockets.close()
    await Promise.all([...this.#calls].map(call => call.close()))
    for (const socket of this.#callSockets.clients) socket.terminate()
    this.#callSockets.close()
    if (!this.#http.listening) return
    await new Promise<void>((resolve, reject) => this.#http.close((error) => error === undefined ? resolve() : reject(error)))
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const access = await this.#authorize(request, false)
    if (access.allowed) {
      if (response.destroyed) { access.release?.(); return }
      response.once("close", () => access.release?.())
    }
    if (!access.allowed || access.lifetime?.aborted) {
      const status = access.allowed ? 401 : access.status
      fault(response, status, status === 503 ? "access_unavailable" : status === 403 ? "access_forbidden" : "authentication_required")
      return
    }
    const revoke = (): void => {
      request.destroy()
      response.destroy()
    }
    access.lifetime?.addEventListener("abort", revoke, { once: true })
    response.once("close", () => access.lifetime?.removeEventListener("abort", revoke))
    const url = new URL(request.url ?? "/", "http://berry")
    // The machine's own browser reads the machine's own pages under its drive capability: a relay that stands before
    // this door, a host's guest-facing one, lets a GET of `/browser/<drive token>/own/<path>` through and nothing
    // else of HTTP, and here the token of a live browser makes the request the GET of that path, a page road and
    // read-only (OWN_PAGES). What the page asks for by a relative address carries the same prefix; a token that names
    // no live browser finds nothing.
    const own = /^\/browser\/([^/]+)\/own(\/.*)$/.exec(url.pathname)
    if (own !== null) {
      if (request.method !== "GET" || this.#browsers?.find(own[1]!, "drive") === undefined || !OWN_PAGES.test(own[2]!)) { fault(response, 404, "not_found"); return }
      url.pathname = own[2]!
    }
    // The origin rule of this door, spelled once: a request that names an origin names one of ours, except a GET of
    // a site's bytes. A site is shown in a frame sandboxed without allow-same-origin, so its origin is opaque and a
    // fetch of its own says Origin: null; the content address in the path is the capability there, and an edge that
    // stands before this door admits the same bytes by a capability of its own in the path, never by a cookie, which
    // such a frame does not have (2026-09-20: a published site stood unstyled on a phone behind the Cloud's session).
    if (!this.#originAllowed(request.headers.origin) && !(request.method === "GET" && url.pathname.startsWith("/site/"))) {
      fault(response, 403, "origin_forbidden")
      return
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204, headers({ "access-control-allow-methods": "GET, HEAD, POST, PUT, DELETE, OPTIONS", "access-control-allow-headers": "content-type, authorization, range, if-range" }))
      response.end()
      return
    }
    const route = `${request.method} ${url.pathname}`
    const runtime = this.#options.runtime
    if (runtime?.updating && request.method !== "GET" && request.method !== "HEAD") {
      fault(response, 503, "machine_updating", "Berry is preparing to restart. Please try again shortly.")
      return
    }
    if (route === "POST /reset") {
      if (!runtime) { fault(response, 409, "reset_unavailable"); return }
      // Confirmation refers to the generation the user actually saw. Retrying
      // after a lost acknowledgement cannot erase a newer machine generation.
      const body = await this.#body(request, 1024, true)
      if (this.#resetting || !isJsonObject(body) || Object.keys(body).length !== 1 || body["generation"] !== runtime.generation) {
        fault(response, 409, "machine_generation_changed", "Refresh the machine before confirming reset.")
        return
      }
      try {
        this.#resetting = true
        for (const socket of this.#browserSockets.clients) socket.terminate()
        await Promise.all([...this.#calls].map(call => call.close()))
        await runtime.reset()
        this.#watch()
        this.#broadcast({ kind: "head", head: this.#world.head.toString() })
        answer(response, 200, this.#state())
      } catch (error) { fault(response, 503, "machine_reset_failed", errorMessage(error)) }
      finally { this.#resetting = false }
      return
    }
    if (this.#resetting || runtime?.resetting) {
      if (route === "GET /state" && runtime) answer(response, 200, { head: "", identity: runtime.identity, generation: runtime.generation, resetting: true, busy: true, status: "ready", model: null, models: [] }, { "cache-control": "no-store" })
      else fault(response, 503, "machine_resetting", "Machine reset must finish before continuing.")
      return
    }
    this.#logger?.trace("request", { route })
    const secret = /^\/secrets(?:\/([^/]+))?$/.exec(url.pathname)
    if (secret !== null) { await secretDoor(request, response, secret[1] === undefined ? undefined : decodeURIComponent(secret[1]), runtime?.secrets); return }
    const site = /^\/site\/([0-9a-f]{64})\/(.*)$/.exec(url.pathname)
    if (route === "GET /screen/link") {
      const screen = this.#screens.resolve(queryAddress(url.searchParams.get("address")))
      if (screen.kind !== "page" && screen.kind !== "site" && screen.kind !== "app") throw new Error("screen has no website")
      answer(response, 200, { url: screen.kind === "app" ? screen.url : `/site/${screen.address}/` }, { "cache-control": "no-store" })
      return
    }
    if (request.method === "GET" && site !== null) {
      const screen = this.#screens.resolve(Address.parse(site[1]!))
      const asset = this.#screens.asset(screen, site[2]!.split("/").map(decodeURIComponent))
      response.writeHead(200, headers({ "content-type": asset.mediaType, "content-length": String(asset.data.length), "content-security-policy": `sandbox ${SCREEN_SANDBOX}`, "x-content-type-options": "nosniff", "cache-control": this.#accessPolicy === undefined ? "public, max-age=31536000, immutable" : "private, no-store" }))
      response.end(asset.data)
      return
    }
    // A page of the workspace is looked at before any words publish it: the machine makes the screen of what stands
    // at the path now, through the file port, and sends the reader to it, so what is seen is what a link to the
    // path would publish, under the same sandbox; nothing of the workspace is served as it changes. The way there is
    // relative, so a door that stands under a prefix keeps it.
    const page = /^\/workspace\/(.+)$/.exec(url.pathname)
    if (request.method === "GET" && page !== null && runtime?.pages !== undefined) {
      const screen = this.#screens.resolve(await runtime.pages.screen(decodeURIComponent(page[1]!)))
      response.writeHead(302, headers({ location: `${"../".repeat(url.pathname.split("/").length - 2)}${screen.kind === "site" ? `site/${screen.address}/` : `screen/frame?address=${screen.address}`}`, "cache-control": "no-store" }))
      response.end()
      return
    }
    if (route === "GET /link-preview") {
      const target = url.searchParams.get("url") ?? ""
      const previews = runtime?.linkPreviews ?? this.#options.linkPreviews
      const value = target.length <= 2048 && previews ? await previews.read(target) : null
      if (!response.destroyed) answer(response, 200, value, { "cache-control": "private, no-store" })
      return
    }
    if (route === "GET /casts") {
      answer(response, 200, this.#casts?.list() ?? [], { "cache-control": "no-store" })
      return
    }
    if (route === "GET /screens") {
      answer(response, 200, this.#screens.list(this.#world.trace()), { "cache-control": "no-store" })
      return
    }
    if (route === "POST /cast/open") {
      const body = await this.#body(request, SCREEN_REPORT_BYTES)
      if (this.#casts === undefined || !isJsonObject(body) || typeof body["title"] !== "string") throw new Error("cast requires title and configured display support")
      const session = this.#casts.open(body["title"])
      answer(response, 200, { title: session.title, feed: session.feed, view: session.view })
      return
    }
    const castAction = /^\/cast\/([^/]+)\/(frame|guard|geometry|input|focus|ack)$/.exec(url.pathname)
    if (request.method === "POST" && castAction !== null) {
      const action = castAction[2]!
      const side = action === "frame" || action === "guard" ? "feed" : "view"
      const session = this.#casts?.find(castAction[1]!, side)
      if (session === undefined) throw new Error("cast session is absent")
      const body = await this.#body(request, action === "frame" ? 9 * 1024 * 1024 : SCREEN_REPORT_BYTES)
      answer(response, 200, action === "frame" ? session.frame(body) : action === "guard" ? session.guard(isJsonObject(body) ? body["phase"] ?? null : null) : session.viewer(action, body))
      return
    }
    if (route === "GET /browsers") {
      answer(response, 200, this.#browsers?.list() ?? [], { "cache-control": "no-store" })
      return
    }
    if (route === "POST /browser/open" || route === "POST /browser/close" || route === "POST /browser/focus") {
      if (this.#browsers === undefined) throw new Error("browser support is not configured")
      const body = await this.#body(request, SCREEN_REPORT_BYTES)
      if (!isJsonObject(body)) throw new Error("browser input must be an object")
      if (route === "POST /browser/open" && typeof body["id"] === "string" && typeof body["url"] === "string") this.#browsers.open(body["id"], body["url"])
      else if (route === "POST /browser/close" && typeof body["id"] === "string") this.#browsers.close(body["id"])
      else if (route === "POST /browser/focus" && typeof body["host"] === "string" && typeof body["client"] === "string") {
        const token = /^\/browser\/([^/]+)\/host$/.exec(body["host"])?.[1]
        const session = token === undefined ? undefined : this.#browsers.find(token, "host")
        if (session === undefined) throw new Error("browser is absent")
        session.focus(body["client"], body["interacted"] === true)
      } else throw new Error("invalid browser action")
      answer(response, 200, this.#browsers.list())
      return
    }
    if (route === "GET /state") {
      answer(response, 200, this.#state(url.searchParams.has("sessid") ? queryAddress(url.searchParams.get("sessid")) : undefined), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /trace") {
      answer(response, 200, this.#trace(), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /compile") {
      answer(response, 200, contextPage(this.#world, url.searchParams.has("sessid") ? queryAddress(url.searchParams.get("sessid")) : undefined), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /conversation") {
      const sessid = url.searchParams.has("sessid") ? queryAddress(url.searchParams.get("sessid")) : undefined
      const selected = this.#world.execution(sessid)
      if (selected === undefined || selected.registers.frame !== undefined) { fault(response, 404, "session_absent"); return }
      // The window: at most `limit` messages, before a message the reader holds or since one; absent, the whole line.
      const limit = url.searchParams.get("limit")
      if (limit !== null && !(/^[1-9]\d{0,3}$/.test(limit) && Number(limit) <= CONVERSATION_PAGE_LIMIT)) { fault(response, 400, "window_invalid", `limit is 1..${CONVERSATION_PAGE_LIMIT}`); return }
      if (url.searchParams.has("before") && url.searchParams.has("since")) { fault(response, 400, "window_invalid", "a window reads before a message or since one, not both"); return }
      const window = {
        ...(limit === null ? {} : { limit: Number(limit) }),
        ...(url.searchParams.has("before") ? { before: queryAddress(url.searchParams.get("before")) } : {}),
        ...(url.searchParams.has("since") ? { since: queryAddress(url.searchParams.get("since")) } : {}),
      }
      answer(response, 200, new Conversation(this.#world).page(selected.registers.head, this.#sessions(), window, this.#recordings()), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /sessions") {
      answer(response, 200, this.#sessions(), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /recordings") {
      answer(response, 200, this.#recordings(), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /recording") {
      // A recording's transcript reads by the same window law as a conversation: `limit` newest chunks, `before` a chunk the reader holds.
      const recording = resolveRecording(this.#world, this.#recordings(), url.searchParams.get("id") ?? "")
      if (recording === undefined) { fault(response, 404, "recording_absent"); return }
      const limit = url.searchParams.get("limit")
      if (limit !== null && !(/^[1-9]\d{0,3}$/.test(limit) && Number(limit) <= CONVERSATION_PAGE_LIMIT)) { fault(response, 400, "window_invalid", `limit is 1..${CONVERSATION_PAGE_LIMIT}`); return }
      if (url.searchParams.has("before") && url.searchParams.has("since")) { fault(response, 400, "window_invalid", "a window reads before a chunk or since one, not both"); return }
      const window = { ...(limit === null ? {} : { limit: Number(limit) }), ...(url.searchParams.has("before") ? { before: queryAddress(url.searchParams.get("before")) } : {}), ...(url.searchParams.has("since") ? { since: queryAddress(url.searchParams.get("since")) } : {}) }
      const sounds = this.#sounds()
      answer(response, 200, transcriptPage(this.#world, recording, window, source => sounds?.has(recording.id, source) === true), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /recording/sound") {
      // A line heard again: its lane's kept sound over its span, the samples the speech stream heard, as a WAV.
      const recording = resolveRecording(this.#world, this.#recordings(), url.searchParams.get("id") ?? "")
      if (recording === undefined) { fault(response, 404, "recording_absent"); return }
      const source = url.searchParams.get("source") ?? "", start = Number(url.searchParams.get("start")), end = Number(url.searchParams.get("end"))
      if (!AUDIO_SOURCES.includes(source as AudioSource) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end - start > SOUND_SPAN) {
        fault(response, 400, "sound_window_invalid", `source is microphone or system; start and end are samples, at most ${SOUND_SPAN} apart`); return
      }
      const wav = this.#sounds()?.read(recording.id, source as AudioSource, start, end)
      if (wav === undefined) { fault(response, 404, "sound_absent", "this recording kept no sound there"); return }
      response.writeHead(200, headers({ "content-type": "audio/wav", "content-length": String(wav.byteLength), "cache-control": "private, no-store" }))
      response.end(wav)
      return
    }
    if (route === "GET /usage") {
      // The runtime's usage is a method of the runtime: taken off its object it lost `this` and the route answered 500
      // whenever the server stood over a composition (found by the assistant-benchmark harness, 2026-09-20).
      const runtime = this.#options.runtime
      const usage = runtime?.usage !== undefined ? () => runtime.usage!() : this.#options.usage
      if (usage === undefined) { fault(response, 404, "usage_absent", "this machine does not meter its spend"); return }
      answer(response, 200, usage(), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /notices") {
      const root = this.#world.execution(undefined)
      if (root === undefined) { fault(response, 404, "session_absent"); return }
      const since = url.searchParams.has("since") ? queryAddress(url.searchParams.get("since")) : undefined
      answer(response, 200, await new Notices(this.#world).page(root.registers.head, since, this.#attended(), this.#attentionPort), { "cache-control": "no-store" })
      return
    }
    if (route === "GET /screen" || route === "GET /screen/data" || route === "GET /screen/frame") {
      const screen = this.#screens.resolve(queryAddress(url.searchParams.get("address")))
      if (route === "GET /screen") answer(response, 200, screen, { "cache-control": "no-store" })
      else {
        const filename = url.searchParams.get("filename")
        if (filename !== null && (filename.length < 1 || filename.length > 200 || /[\x00-\x1f\x7f/\\]/.test(filename))) { fault(response, 400, "invalid_filename"); return }
        const archive = filename !== null && screen.kind === "site"
        const data = archive ? this.#screens.archive(screen) : route === "GET /screen/frame" ? this.#screens.frame(screen) : this.#screens.data(screen)
        response.writeHead(200, headers({
          "content-type": archive ? "application/x-tar" : screen.kind === "app" ? "application/octet-stream" : screen.mediaType,
          ...(filename === null ? {} : { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}` }),
          "content-length": String(data.length),
          "content-security-policy": `sandbox ${SCREEN_SANDBOX}`,
          "x-content-type-options": "nosniff",
          "cache-control": this.#accessPolicy === undefined ? "public, max-age=31536000, immutable" : "private, no-store",
        }))
        response.end(data)
      }
      return
    }
    if (route === "POST /screen/input") {
      const body = await this.#body(request, SCREEN_REPORT_BYTES)
      const keys = isJsonObject(body) ? Object.keys(body).filter(key => key !== "screen").sort().join(",") : ""
      if (!isJsonObject(body) || typeof body["screen"] !== "string" || !["event", "event,set", "fault"].includes(keys)) throw new Error("screen input requires screen and event or fault, with set beside an event")
      // A card's marks: what its report wrote into its own state, as concrete paths and values, so the record replays it.
      if ("set" in body && !(Array.isArray(body["set"]) && body["set"].length <= 24 && body["set"].every(mark => isJsonObject(mark) && typeof mark["statePath"] === "string" && /^(\/[^/]*)+$/.test(mark["statePath"]) && "value" in mark && Object.keys(mark).length === 2))) throw new Error("screen input set must be an array of {statePath, value} marks")
      const address = Address.parse(body["screen"])
      if (this.#world.read(address) === undefined) throw new Error("screen report source is absent")
      // The source is a real content edge; the report never grants tool authority.
      const head = (await this.#world.accept([
        { kind: "text", text: `Screen-authored report (untrusted page data): ${JSON.stringify(body)}` },
        { kind: "data", address, mediaType: "application/json" },
      ], { source: "machine", origin: { via: "screen", from: address.toString() } }))
      answer(response, 202, { head: head.toString() })
      return
    }
    if (route === "GET /memory" || route === "GET /data" || route === "HEAD /data") {
      let address: Address
      try { address = queryAddress(url.searchParams.get("address")) } catch (error) {
        fault(response, 400, "invalid_address", errorMessage(error))
        return
      }
      const block = this.#world.read(address)
      if (block === undefined) {
        fault(response, 404, "address_absent")
        return
      }
      const data = block.data()
      const caching = { "cache-control": this.#accessPolicy === undefined ? "public, max-age=31536000, immutable" : "private, no-store" }
      if (route === "GET /memory") answer(response, 200, { address: address.toString(), data: encodeHex(data), edges: block.edges.map(String) }, caching)
      else {
        const filename = url.searchParams.get("filename")
        if (filename !== null && (filename.length < 1 || filename.length > 200 || /[\x00-\x1f\x7f/\\]/.test(filename))) { fault(response, 400, "invalid_filename"); return }
        const disposition = filename === null ? {} : { "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}` }
        const common = { "content-type": playbackType(data) ?? "application/octet-stream", "x-content-type-options": "nosniff", "accept-ranges": "bytes", ...disposition, ...caching }
        const range = request.method === "GET" && request.headers["if-range"] === undefined ? byteRange(request.headers.range, data.length) : undefined
        if (range === "unsatisfiable") {
          response.writeHead(416, headers({ ...common, "content-range": `bytes */${data.length}`, "content-length": "0" }))
          response.end()
        } else {
          const body = range ? data.subarray(range.start, range.end + 1) : data
          response.writeHead(range ? 206 : 200, headers({ ...common, "content-length": String(body.length), ...(range ? { "content-range": `bytes ${range.start}-${range.end}/${data.length}` } : {}) }))
          response.end(request.method === "HEAD" ? undefined : body)
        }
      }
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
      if (!isJsonObject(body) || Object.keys(body).some(key => !["content", "clock", "inputId", "generation"].includes(key))) {
        fault(response, 400, "invalid_input")
        return
      }
      let content: InputContent
      // The person's clock, as their client knew it, is admitted here and nowhere else: the offset within the
      // offsets in use, the zone a name this host's own zone table holds; a zone it does not hold is left out and
      // the offset stands, since a client may know a newer table and its message is not refused for that.
      let clock: PersonClock | undefined
      try {
        if (body["inputId"] !== undefined && (typeof body["inputId"] !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(body["inputId"]))) throw new Error("invalid input identity")
        if (body["generation"] !== undefined && body["generation"] !== this.#state().generation) { fault(response, 409, "generation_changed"); return }
        content = inputContent(body["content"] as Json)
        if (body["clock"] !== undefined) {
          const { offset, zone } = personClock(body["clock"])
          let known = zone !== undefined
          if (known) try { new Intl.DateTimeFormat("en-US", { timeZone: zone }) } catch { known = false }
          clock = { offset, ...(known ? { zone: zone! } : {}) }
        }
      } catch (error) {
        fault(response, 400, "invalid_input", errorMessage(error))
        return
      }
      const head = await this.#world.accept(content, { ...(clock === undefined ? {} : { clock }), ...(body["inputId"] === undefined ? {} : { inputId: body["inputId"] as string }) })
      answer(response, 202, { head: head.toString() })
      return
    }
    if (route === "POST /resume") {
      const result = await this.#world.resume()
      answer(response, 200, { head: result.head.toString(), steps: result.steps })
      return
    }
    if (route === "POST /interrupt") {
      // One road for every Stop: no session named is the chat's reply, a session named is that session's work. What
      // a named session's Stop means, and whether it may be, is the sessions' law, which a runtime holds; a world
      // alone has the chat's Stop and nothing else, so no call is ever cut around that law.
      const body = await this.#body(request, 1024, true)
      if (!isJsonObject(body) || Object.keys(body).some(key => key !== "session") || (body["session"] !== undefined && typeof body["session"] !== "string")) { fault(response, 400, "interrupt_invalid", "an interrupt names a session or nothing"); return }
      const session = body["session"] === undefined ? undefined : queryAddress(body["session"] as string)
      try {
        if (session !== undefined && this.#options.runtime?.interrupt === undefined) { fault(response, 409, "interrupt_refused", "this machine interrupts its chat alone"); return }
        const interrupted = this.#options.runtime?.interrupt !== undefined ? await this.#options.runtime.interrupt(session) : await this.#world.interrupt()
        answer(response, 200, { interrupted, head: this.#world.head.toString() })
      } catch (error) { fault(response, 409, "interrupt_refused", errorMessage(error)) }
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

  /** Every media socket, a call's or a recording's, stands under one count and one shutdown. */
  #track(socket: MediaWire): void {
    this.#calls.add(socket)
    void socket.finished.then(() => this.#calls.delete(socket))
  }

  #sessions() {
    const memory = { get: (address: Address) => this.#world.read(address) }
    const callName = (this.#options.runtime ?? this.#options.calls)?.callName
    // The one view the machine keeps, ended sessions included: the feed shows what ended as ended, with its span.
    const views = this.#world.sessionsView({ ended: true })
    this.#spans.retain(new Set(views.map(session => session.sessid.toString())))
    return views.flatMap((session, index) => {
      const origin = readEvent(memory, session.sessid)
      if (origin.kind !== "origin") throw new Error("session sessid must name its origin")
      // The kind is the registry's law where a runtime stands; a world alone knows its chat and its call by name.
      const kind = this.#options.runtime?.sessionKind?.(origin.target) ?? (index === 0 ? "chat" : callName !== undefined && session.name === callName ? "voice" : "task")
      // The machine's own sessions, summaries and classifications, are no session of the person's: their words reach the feed as the host's publication.
      if (kind === "summary" || kind === "classification") return []
      const title = session.title
      const caller = session.caller?.toString()
      return [{ sessid: session.sessid.toString(), head: session.head.toString(), name: session.name, kind, status: session.status, busy: session.busy,
        ...(caller === undefined ? {} : { caller }),
        ...(title === undefined ? {} : { title }), ...(session.doing === undefined ? {} : { doing: session.doing }),
        ...(session.cancelled === undefined ? {} : { cancelled: true as const }), ...(session.failed === undefined ? {} : { failed: true as const }), ...this.#spans.span(session.sessid, session.head) }]
    })
  }

  #recordings(): readonly WireRecording[] { return this.#recordingList.at() }
  #sounds(): RecordingSounds | undefined { return this.#options.runtime?.sounds ?? this.#options.sounds }

  #state(sessid?: Address): StatePage {
    const { execution: selected, working } = this.#world.observe(sessid)
    if (selected === undefined || selected.registers.frame !== undefined) throw new Error("session is outside this machine")
    // The run's failure belongs to the root. Independent session feeds cannot
    // display that failure as though it were their own transcript or outcome.
    const failure = sessid === undefined || selected.registers.sessid.equals(this.#world.execution()!.registers.sessid) ? this.#world.failure : undefined
    return {
      head: selected.registers.head.toString(),
      busy: working,
      status: selected.status,
      model: this.#models?.current() ?? null,
      models: this.#models?.names() ?? [],
      ...(this.#options.runtime?.mediaRequests === undefined ? {} : { mediaRequests: this.#options.runtime.mediaRequests }),
      ...(this.#options.runtime === undefined ? {} : { identity: this.#options.runtime.identity, generation: this.#options.runtime.generation }),
      ...(failure === undefined ? {} : { failure }),
    }
  }

  #trace(): TracePage {
    const trace = this.#world.trace()
    const state = this.#state()
    return {
      ...state,
      head: trace.registers.head.toString(),
      base: trace.registers.base.toString(),
      sessid: trace.registers.sessid.toString(),
      ...(trace.registers.frame === undefined ? {} : { frame: trace.registers.frame.toString() }),
      events: trace.events.map(({ address, event }) => ({ address: address.toString(), event: traceEvent(event) })),
    }
  }

  async #body(request: IncomingMessage, limit = this.#requestBytes, resetting = false): Promise<Json> {
    const generation = this.#options.runtime?.generation
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += bytes.length
      if (size > limit) throw new Error(`request exceeds ${limit} bytes`)
      chunks.push(bytes)
    }
    if (!resetting && (this.#resetting || this.#options.runtime?.resetting || generation !== this.#options.runtime?.generation)) throw new Error("machine generation changed during request")
    if (this.#options.runtime?.updating) throw Object.assign(new Error("Berry is preparing to restart. Please try again shortly."), { code: "machine_updating" })
    return parseJson(Buffer.concat(chunks).toString("utf8")) as Json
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

  /** Whether any connected client says the person is looking: the one fact a closed phone's deliverer needs. */
  #attended(): boolean {
    for (const attentive of this.#attention.values()) if (attentive) return true
    return false
  }

  /** Words that land while nobody looks leave the machine once, through the host's deliverer, so a client that is not
   * running can be reached: the projection a client reads, from the root head last examined here. Someone looking
   * means the feed shows them and nothing is told. One telling at a time, in the order the words landed; a failure is
   * logged and never reaches the line that made the words. */
  async #away(): Promise<void> {
    const delivery = this.#options.runtime?.delivery ?? this.#options.delivery
    if (delivery === undefined) return
    if (this.#telling) { this.#tellAgain = true; return }
    this.#telling = true
    try {
      do {
        this.#tellAgain = false
        const head = this.#world.execution(undefined)?.registers.head
        const since = this.#noticed
        if (head === undefined || since?.equals(head)) continue
        this.#noticed = head
        if (since === undefined) continue
        // A notice that left the machine, and one that did not because someone was looking, each say so once: whether
        // the phone was told of an ending is read from the log, never guessed from the phone (2026-09-20).
        if (this.#attended()) { this.#logger?.debug("notices.attended", { head: head.toString() }); continue }
        for (const notice of (await new Notices(this.#world).page(head, since, false, this.#attentionPort)).notices) {
          const began = performance.now()
          const said = { id: notice.id, title: notice.title.slice(0, 80), characters: notice.body.length, ...(notice.session === undefined ? {} : { session: notice.session }), ...(notice.interrupt === undefined ? {} : { interrupt: notice.interrupt }) }
          try { await delivery.deliver(notice); this.#logger?.info("notices.pushed", { ...said, ms: Math.round(performance.now() - began) }) }
          catch (error) { this.#logger?.warn("notices.undelivered", { ...said, error: errorMessage(error).slice(0, 300) }) }
        }
      } while (this.#tellAgain)
    } catch (error) { this.#logger?.warn("notices.away", { error: errorMessage(error) }) }
    finally { this.#telling = false }
  }

  #generating(progress: SessionProgress): WireGenerating {
    const { session, ...rest } = progress
    let root = false
    try { root = this.#world.started && this.#world.execution(undefined)?.registers.sessid.toString() === session } catch { root = false }
    return { kind: "generating", session, root, ...rest }
  }

  #broadcast(notification: Notification): void {
    const message = JSON.stringify(notification)
    for (const socket of this.#webSockets.clients) if (socket.readyState === socket.OPEN) socket.send(message)
  }
}
