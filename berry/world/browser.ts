import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Tool, ToolInvocation } from "../processor/invocation.ts"
import { appendValue, argumentObject } from "../processor/invocation.ts"
import { isJsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { externalHttpUrl } from "../utils/url.cjs"

export type BrowserPeer = Readonly<{ send(message: string): void; close(reason: string): void }>
export type BrowserOptions = Readonly<{
  token(): string
  clock(): number
  later(callback: () => void, ms: number): () => void
  door: string
  /** The door is a relay that stands before this machine, a guest-facing one of a host: it admits a read of the
   * machine's own pages only under a live browser's drive capability, so an own path opens under it. */
  relayed?: boolean
  limit: number
  open?: (session: BrowserSession) => void
  /** Told of every change a list would show: a session opened or closed, a host or driver come or gone. */
  changed?: () => void
  /** The page's automation: a connection of the machine made on the driver when the page opens and ended when it
   * closes; the open receipt carries the connection's receipt, or the failure that left the page without automation. */
  automation?: Readonly<{ connect(driver: string, memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Json>; disconnect(connection: string): Promise<unknown> }>
}>

/** A browser target owns one host, one driver and one expiring human claim. */
/** How long a page waits for a host to stand. A hosted Chromium reaches its first page in about six seconds on a
 * one-CPU gVisor sandbox when the host is idle, and the bound was fifteen: under load (the Docker daemon busy with a
 * release, the machine's own work) five opens in a row ended "did not start" with nothing to act on (staging
 * 2026-09-22). The person waits the bound out once; a browser that cannot start says so with its stderr. */
export const BROWSER_START_MS = 60_000
/** How long a road's failed start is remembered: an open on it answers at once with the cause instead of waiting the
 * whole bound again; after it, or on the machine's restart, the next open tries the road afresh. Four opens of the
 * machine's own page cost a minute each, the same cause every time, before the task npm-installed a browser of its
 * own (Stan staging trace 2026-09-23). */
export const BROWSER_FAILURE_MS = 5 * BROWSER_START_MS

/** The two roads a page takes: the machine's own pages through its page door, and the web. A cause of one says
 * nothing of the other (a host firewall that dropped the door's port let every web page through). */
type BrowserRoad = "own" | "web"

export class BrowserSession {
  readonly id: string
  readonly title: string
  readonly url: string
  readonly hostToken: string
  readonly driveToken: string
  /** The automation connection made when this page opened, ended with it. */
  connection: string | undefined
  readonly #options: BrowserOptions
  #host: BrowserPeer | undefined
  #driver: BrowserPeer | undefined
  #waiting: string[] = []
  #waitingBytes = 0
  #cancelWait: (() => void) | undefined
  #holder: string | undefined
  #userUntil = 0
  #ended = false
  #view: string | undefined
  #error: string | undefined
  #serial = 0
  readonly #readiness = new Set<() => void>()
  readonly #requests = new Map<number, Readonly<{ id: Json; sessionId?: string }>>()

  constructor(id: string, title: string, url: string | ((driveToken: string) => string), options: BrowserOptions) {
    this.id = id
    this.title = title
    this.#options = options
    this.hostToken = options.token()
    this.driveToken = options.token()
    if (this.hostToken === this.driveToken) throw new Error("browser capabilities must be distinct")
    this.url = typeof url === "string" ? url : url(this.driveToken)
  }

  snapshot() {
    return { id: this.id, title: this.title, url: this.url, connected: this.#host !== undefined, driving: this.#driver !== undefined, userUntil: this.#userUntil > this.#options.clock() ? this.#userUntil : 0,
      ...(this.#view === undefined ? {} : { view: this.#view }), ...(this.#error === undefined ? {} : { error: this.#error }) }
  }

  get managed(): boolean { return this.#options.open !== undefined }
  /** Resolves once a host stands for the page: the process browser's own, or the Glass window that shows an
   * unmanaged page. Within the bound or not at all: a page nobody hosts fails, with the reason named. */
  ready(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const finish = (): void => {
        if (!this.#host && !this.#ended && !signal?.aborted) return
        this.#readiness.delete(finish)
        cancel()
        signal?.removeEventListener("abort", abort)
        if (signal?.aborted) reject(signal.reason)
        else if (this.#ended) reject(new Error(this.#error ?? "Browser ended before connecting"))
        else resolve()
      }
      const abort = (): void => { this.close(); finish() }
      const cancel = this.#options.later(() => this.fail(this.managed ? `Browser did not start within ${BROWSER_START_MS} ms` : `No window hosted the page within ${BROWSER_START_MS} ms: Glass shows this machine's browser, so open Berry and try again`), BROWSER_START_MS)
      this.#readiness.add(finish)
      signal?.addEventListener("abort", abort, { once: true })
      if (signal?.aborted) abort()
      else finish()
    })
  }
  display(view: string): void {
    if (this.#view !== undefined || this.#ended) throw new Error("browser display is already selected or ended")
    this.#view = view
    this.#options.changed?.()
  }
  fail(message: string): void { this.#error = message.slice(0, 500); this.close() }

  host(peer: BrowserPeer, client: string): () => void {
    if (this.#ended || (this.#holder !== undefined && this.#holder !== client)) throw new Error("browser is reserved for another client or ended")
    this.#holder = client
    this.#host?.close("host replaced")
    this.#host = peer
    for (const finish of this.#readiness) finish()
    this.#cancelWait?.()
    this.#cancelWait = undefined
    for (const message of this.#waiting) peer.send(message)
    this.#waiting = []
    this.#waitingBytes = 0
    this.#options.changed?.()
    return () => {
      if (this.#host !== peer) return
      this.#host = undefined
      this.#driver?.close("browser host disconnected")
      this.#driver = undefined
      this.#requests.clear()
      this.#options.changed?.()
    }
  }

  driver(peer: BrowserPeer): () => void {
    if (this.#ended) throw new Error("browser ended")
    this.#driver?.close("driver replaced")
    this.#driver = peer
    this.#requests.clear()
    this.#waiting = []
    this.#waitingBytes = 0
    this.#cancelWait?.()
    if (this.#host === undefined) this.#cancelWait = this.#options.later(() => {
      if (this.#driver !== peer || this.#host !== undefined) return
      peer.close(`browser host did not connect within ${BROWSER_START_MS} ms`)
      this.#driver = undefined
      this.#requests.clear()
      this.#waiting = []
      this.#waitingBytes = 0
    }, BROWSER_START_MS)
    this.#options.changed?.()
    return () => {
      if (this.#driver !== peer) return
      this.#driver = undefined
      this.#requests.clear()
      this.#waiting = []
      this.#waitingBytes = 0
      this.#cancelWait?.()
      this.#options.changed?.()
    }
  }

  fromDriver(peer: BrowserPeer, message: string): void {
    if (this.#driver !== peer || this.#ended) return
    const value = parseJson(message)
    if (!isJsonObject(value) || typeof value["method"] !== "string" || !Number.isSafeInteger(value["id"])) throw new Error("browser driver requires a CDP command with an integer id")
    if (this.#userUntil > this.#options.clock()) {
      peer.send(JSON.stringify({ id: value["id"], ...(typeof value["sessionId"] === "string" ? { sessionId: value["sessionId"] } : {}), error: { code: -32000, message: "The user is controlling this browser; retry after they release it" } }))
      return
    }
    if (this.#requests.size >= 32) {
      peer.send(JSON.stringify({ id: value["id"], ...(typeof value["sessionId"] === "string" ? { sessionId: value["sessionId"] } : {}), error: { code: -32000, message: "Browser command limit reached" } }))
      return
    }
    const id = ++this.#serial
    this.#requests.set(id, { id: value["id"]!, ...(typeof value["sessionId"] === "string" ? { sessionId: value["sessionId"] } : {}) })
    const command = JSON.stringify({ ...value, id })
    if (this.#host !== undefined) this.#host.send(command)
    else {
      this.#waitingBytes += new TextEncoder().encode(command).length
      if (this.#waitingBytes > 1_048_576) throw new Error("browser rendezvous exceeds 1048576 bytes")
      this.#waiting.push(command)
    }
  }

  fromHost(peer: BrowserPeer, message: string): void {
    if (this.#host !== peer || this.#ended) return
    const value = parseJson(message)
    if (isJsonObject(value) && "berryFocus" in value) {
      this.#userUntil = value["berryFocus"] === true ? this.#options.clock() + 2000 : 0
      return
    }
    if (isJsonObject(value) && "id" in value) {
      const held = this.#requests.get(Number(value["id"]))
      if (held === undefined) return
      this.#requests.delete(Number(value["id"]))
      this.#driver?.send(JSON.stringify({ ...value, ...held }))
    } else this.#driver?.send(message)
  }

  focus(client: string, interacted: boolean): void {
    if (this.#holder !== client) throw new Error("browser focus belongs to its host")
    this.#userUntil = interacted ? this.#options.clock() + 2000 : 0
  }

  close(): void {
    if (this.#ended) return
    this.#ended = true
    for (const finish of this.#readiness) finish()
    this.#cancelWait?.()
    this.#host?.close("browser ended")
    this.#driver?.close("browser ended")
    this.#host = undefined
    this.#driver = undefined
    this.#waiting = []
    this.#waitingBytes = 0
    this.#requests.clear()
    this.#options.changed?.()
  }
}

/** A failed start in words that name what still works. The machine's own page is a file it holds and a page the
 * person opens by its link, so the refusal says so: with no road named, a task that could not open its own page
 * installed puppeteer-core through npm and drove a Chromium of its own (Stan staging trace 2026-09-23). */
const failedStart = (road: BrowserRoad, cause: string): string => {
  const said = `${cause.replace(/[.\s]+$/, "")}.`
  return road === "own" ? `${said} This machine's own page is out of the browser's reach: read the file itself to check it, and give the person the page by its named Markdown link, which publishes it; do not install another browser or serve the folder.` : said
}

/** Ephemeral outside capability, never a second machine or execution registry. */
export class Browsers implements Tool {
  readonly #options: BrowserOptions
  readonly #sessions = new Map<string, BrowserSession>()
  readonly #listeners = new Set<() => void>()
  readonly #failed = new Map<BrowserRoad, Readonly<{ cause: string; at: number }>>()
  readonly definition = {
    name: "browser",
    description: `Open, list or close a browser on this machine. Glass shows its live page. Open returns a CDP WebSocket URL: drive the visible page with a CDP client or Playwright 1.60+ chromium.connectOverCDP(driver, {noDefaults:true}) through exec. Use the existing context and page; host-global browser operations are unavailable. Open returns once the page stands at its host, Glass or the machine's own browser, so the tools that follow find it; a page nobody hosts within ${BROWSER_START_MS / 1000} seconds fails and leaves no session, and an open on a road that failed so answers with that cause at once for ${BROWSER_FAILURE_MS / 60_000} minutes. Open connects the page's automation: the receipt's automation names the connection and the browser tools now offered by name (browser_snapshot, browser_click, browser_type, browser_navigate, browser_evaluate and the rest); call them directly, no process to start. Close ends the automation with the page. Browser input is live outside interaction; record observations through ordinary tools. Sessions end on close or machine shutdown, and a disconnected driver must reconnect explicitly.`,
    parameters: { type: "object", properties: { action: { enum: ["open", "list", "close"] }, url: { type: "string", description: "An absolute HTTP(S) URL, or this machine's /workspace/<workspace-relative path> for a file you created, e.g. /workspace/site/index.html. Use that path directly to inspect the published rendering; no file:// URL, guessed host, port or temporary server." }, title: { type: "string" }, session: { type: "string" } }, required: ["action"], additionalProperties: false },
  } as const

  constructor(options: BrowserOptions) {
    if (!Number.isSafeInteger(options.limit) || options.limit < 1) throw new Error("browser limit must be positive")
    this.#options = options
  }

  list() { return [...this.#sessions.values()].map(session => ({ ...session.snapshot(), host: `/browser/${session.hostToken}/host` })) }

  /** Hears every change the list would show; a viewer refreshes on it instead of polling. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }
  #changed(): void {
    for (const listener of this.#listeners) { try { listener() } catch { /* A viewer's failure is its own. */ } }
  }

  open(id: string, url: string, title = "Browser"): BrowserSession {
    const existing = this.#sessions.get(id)
    if (existing !== undefined) return existing
    if (id.length < 1 || id.length > 256) throw new Error("browser identity must have 1 to 256 characters")
    // A path of the machine's own, a page it made (`/screen/frame?address=…`), opens at the machine's door: the one
    // that holds the door resolves it, so no line guesses a host or a port (desktop 2026-09-19: a task opened its
    // page as `/screen/frame?…`, was refused, guessed http://localhost, and spent minutes finding its own site).
    // The path stands after the door whole, a door under a prefix keeping it (a relay's `/machine/<id>`, which
    // resolving the path against the door dropped). A relay admits the machine's pages only under the capability of
    // the browser that reads them, so there the path opens as `/browser/<drive token>/own/<path>`, which this
    // machine's server reads as the path itself (OWN_PAGES); relative addresses of the page keep the prefix. Phone
    // 2026-09-20T03:39Z: a hosted task opened its site as /workspace/…, the relay answered 404, and the task served
    // the folder with a web server of its own, which outlived it.
    const path = /^\/(?!\/)/.test(url)
    const at = (token: string): string | undefined => externalHttpUrl(path ? `${this.#options.door}${this.#options.relayed === true ? `/browser/${token}/own` : ""}${url}` : url)
    const normalized = at("token")
    if (normalized === undefined || new URL(normalized).username !== "" || new URL(normalized).password !== "") throw new Error("browser url must be an absolute HTTP(S) URL without credentials, or this machine's path. Inspect a workspace file with /workspace/<workspace-relative path>, e.g. /workspace/site/index.html. Do not use file:// or start a temporary server.")
    if (title.trim() === "" || title.length > 200) throw new Error("browser title must contain 1 to 200 characters")
    if (this.#sessions.size >= this.#options.limit) throw new Error("browser session limit reached; close a browser first")
    const session = new BrowserSession(id, title, token => at(token)!, { ...this.#options, changed: () => this.#changed() })
    for (const held of this.#sessions.values()) if ([held.hostToken, held.driveToken].some(token => token === session.hostToken || token === session.driveToken)) throw new Error("browser capability collision")
    this.#sessions.set(id, session)
    try { this.#options.open?.(session) }
    catch (error) { this.close(id); throw error }
    this.#changed()
    return session
  }

  find(token: string, side: "host" | "drive"): BrowserSession | undefined {
    return [...this.#sessions.values()].find(session => (side === "host" ? session.hostToken : session.driveToken) === token)
  }

  close(id: string): void {
    const session = this.#sessions.get(id)
    session?.close()
    this.#sessions.delete(id)
    if (session?.connection !== undefined) void this.#options.automation?.disconnect(session.connection).catch(() => undefined)
    if (session !== undefined) this.#changed()
  }

  shutdown(): void {
    for (const session of this.#sessions.values()) session.close()
    this.#sessions.clear()
  }

  async execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const args = argumentObject(memory, invocation.argument, this.definition)
    let result: Json
    if (args["action"] === "list") result = this.list().map(({ host: _host, ...session }) => session)
    else if (args["action"] === "close" && typeof args["session"] === "string") {
      this.close(args["session"])
      result = { closed: args["session"] }
    } else if (args["action"] === "open" && typeof args["url"] === "string") {
      const url = args["url"], road: BrowserRoad = /^\/(?!\/)/.test(url) ? "own" : "web"
      const held = this.#failed.get(road)
      if (held !== undefined && this.#options.clock() - held.at < BROWSER_FAILURE_MS) {
        const ago = Math.round((this.#options.clock() - held.at) / 1000)
        throw new Error(`${failedStart(road, held.cause)} This road failed ${ago} s ago; opening it again before ${BROWSER_FAILURE_MS / 60_000} minutes have passed answers the same.`)
      }
      const session = this.open(`${invocation.request}:${invocation.slot}`, url, typeof args["title"] === "string" ? args["title"] : "Browser")
      // The receipt lands with the page at its host, so the tools that follow find it (desktop 2026-09-16: the tool
      // called right after open met "No open pages available"); a page nobody hosts leaves nothing behind, and its
      // road keeps the cause for the next open.
      try { await session.ready(signal) }
      catch (error) {
        this.close(session.id)
        if (signal?.aborted) throw error
        const cause = error instanceof Error ? error.message : String(error)
        this.#failed.set(road, { cause, at: this.#options.clock() })
        throw new Error(failedStart(road, cause))
      }
      this.#failed.delete(road)
      const driver = `${this.#options.door.replace(/^http/, "ws")}/browser/${session.driveToken}/drive`
      let automation: Json | undefined
      if (this.#options.automation !== undefined) {
        try {
          automation = await this.#options.automation.connect(driver, memory, invocation, signal)
          if (isJsonObject(automation) && typeof automation["connection"] === "string") session.connection = automation["connection"]
        } catch (error) {
          // The page stands without its automation; the receipt says why, and the model may connect a server itself.
          automation = { error: error instanceof Error ? error.message : String(error) }
        }
      }
      result = { ...session.snapshot(), driver, ...(automation === undefined ? {} : { automation }) }
    } else throw new Error("browser requires action open with url, list, or close with session")
    return appendValue(memory, result)
  }
}
