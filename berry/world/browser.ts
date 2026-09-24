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

/** How long a page loaded afresh in its session is waited for: the navigation's commit is answered by its host, and
 * the load after it is seen on the page's own events, which a driver that enabled Page hears; past this the receipt
 * stands at the commit. */
const PAGE_LOAD_MS = 10_000

/** The two roads a page takes: the machine's own pages through its page door, and the web. A cause of one says
 * nothing of the other (a host firewall that dropped the door's port let every web page through). */
type BrowserRoad = "own" | "web"

/** The console errors an open's receipt names whole; the rest are counted. */
const CONSOLE_SHOWN = 10
/** The distinct errors a page's document keeps, so a replay to a new driver adds none. */
const CONSOLE_HELD = 200
const USER_CONTROLS = "The user is controlling this browser; retry after they release it"

/** An error the page's console said, as its CDP event carries it: an uncaught exception, console.error, or the
 * browser's own error entry, such as a resource that failed to load. Keyed by the time the page said it, which a
 * replay repeats. */
const consoleError = (method: Json | undefined, params: Readonly<Record<string, Json>>): Readonly<{ key: string; text: string }> | undefined => {
  let text: string | undefined, at: Json | undefined
  if (method === "Runtime.exceptionThrown" && isJsonObject(params["exceptionDetails"])) {
    const details = params["exceptionDetails"], exception = isJsonObject(details["exception"]) ? details["exception"] : {}
    const said = typeof exception["description"] === "string" ? exception["description"].split("\n")[0]! : String(details["text"] ?? "exception")
    text = `${said}${typeof details["url"] === "string" && details["url"] !== "" ? ` (${details["url"]}:${Number(details["lineNumber"] ?? 0) + 1})` : ""}`
    at = params["timestamp"]
  } else if (method === "Runtime.consoleAPICalled" && params["type"] === "error" && Array.isArray(params["args"])) {
    text = params["args"].map(arg => !isJsonObject(arg) ? "" : typeof arg["value"] === "string" ? arg["value"] : typeof arg["description"] === "string" ? arg["description"] : JSON.stringify(arg["value"] ?? null)).join(" ")
    at = params["timestamp"]
  } else if (method === "Log.entryAdded" && isJsonObject(params["entry"]) && params["entry"]["level"] === "error") {
    const entry = params["entry"]
    text = `${String(entry["text"] ?? "")}${typeof entry["url"] === "string" && entry["url"] !== "" ? ` (${entry["url"]})` : ""}`
    at = entry["timestamp"]
  }
  return text === undefined ? undefined : { key: `${String(at)} ${text}`, text: text.slice(0, 300) }
}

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
  /** The machine's own commands to the page's host, answered by id beside the driver's, or unanswered when the host
   * that would have answered is gone. */
  readonly #own = new Map<number, (reply: Readonly<Record<string, Json>> | undefined) => void>()
  /** Told when the page's document fires its load. */
  readonly #loads = new Set<() => void>()
  /** The domains the standing driver enabled: the page's events of those reach this relay. */
  readonly #enabled = new Set<string>()
  /** The page's own CDP session as its host names it: the page's events carry it, an iframe's its own. */
  #pageSession: string | undefined
  /** The page's console errors since its document last loaded. Chromium tells a client that enables Runtime and Log
   * what the document said before it came, so from the automation's attach on the page's errors stand here, and the
   * open's receipt names them (site tasks 2026-09-20..23: every open was followed by browser_console_messages, and
   * often a resize, before the first decision). */
  readonly #errors = new Map<string, string>()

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

  /** The console errors the page said since its document loaded, while a driver listens to its Runtime; absent when
   * none does, since then what the page says reaches nobody. */
  consoleErrors(): readonly string[] | undefined {
    if (!this.#enabled.has("Runtime")) return undefined
    const said = [...this.#errors.values()]
    return said.length <= CONSOLE_SHOWN ? said
      : [...said.slice(0, CONSOLE_SHOWN), `… ${said.length - CONSOLE_SHOWN}${said.length >= CONSOLE_HELD ? " or more" : ""} more; browser_console_messages lists every message`]
  }

  /** The page loaded afresh at its address, the machine's own gesture through its host: answers once the load stands,
   * or once the commit does where no driver hears the page's events or the load passes its bound; answers the cause
   * where the page could not load so. A command its host refuses, the person's hand on the page among them, is refused
   * in the host's words, as a driver's is. */
  reload(): Promise<string | undefined> {
    const host = this.#host
    if (this.#ended || host === undefined) return Promise.resolve("the page has no host")
    if (this.#userUntil > this.#options.clock()) return Promise.reject(new Error(USER_CONTROLS))
    const id = ++this.#serial
    return new Promise((resolve, reject) => {
      let committed = false
      const finish = (cause: string | undefined | Error): void => {
        cancel()
        this.#own.delete(id)
        this.#loads.delete(loaded)
        if (cause instanceof Error) reject(cause)
        else resolve(cause)
      }
      const loaded = (): void => { if (committed) finish(undefined) }
      const cancel = this.#options.later(() => finish(committed ? undefined : `its host did not answer the navigation within ${PAGE_LOAD_MS} ms`), PAGE_LOAD_MS)
      this.#own.set(id, reply => {
        if (reply === undefined) return finish("the page lost its host")
        const result = isJsonObject(reply["result"]) ? reply["result"] : {}
        if (isJsonObject(reply["error"])) finish(new Error(String(reply["error"]["message"] ?? "the browser host refused the navigation")))
        else if (typeof result["errorText"] === "string" && result["errorText"] !== "") finish(`Browser navigation failed: ${result["errorText"]}`)
        else if (this.#enabled.has("Page")) committed = true
        else finish(undefined)
      })
      this.#loads.add(loaded)
      host.send(JSON.stringify({ id, method: "Page.navigate", params: { url: this.url } }))
    })
  }

  /** The machine's commands still unanswered end with the host that would have answered them. */
  #unanswered(): void {
    for (const answer of [...this.#own.values()]) answer(undefined)
    this.#own.clear()
  }

  #heard(event: Readonly<Record<string, Json>>): void {
    const method = event["method"], params = isJsonObject(event["params"]) ? event["params"] : {}
    if (method === "Target.attachedToTarget" && isJsonObject(params["targetInfo"]) && params["targetInfo"]["type"] === "page" && typeof params["sessionId"] === "string") this.#pageSession = params["sessionId"]
    const page = event["sessionId"] === undefined || event["sessionId"] === this.#pageSession
    if (page && method === "Page.frameNavigated" && isJsonObject(params["frame"]) && params["frame"]["parentId"] === undefined) this.#errors.clear()
    if (page && method === "Page.loadEventFired") for (const loaded of [...this.#loads]) loaded()
    const said = consoleError(method, params)
    if (said !== undefined && this.#errors.size < CONSOLE_HELD) this.#errors.set(said.key, said.text)
  }

  host(peer: BrowserPeer, client: string): () => void {
    if (this.#ended || (this.#holder !== undefined && this.#holder !== client)) throw new Error("browser is reserved for another client or ended")
    this.#holder = client
    this.#host?.close("host replaced")
    this.#unanswered()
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
      this.#enabled.clear()
      this.#unanswered()
      this.#options.changed?.()
    }
  }

  driver(peer: BrowserPeer): () => void {
    if (this.#ended) throw new Error("browser ended")
    this.#driver?.close("driver replaced")
    this.#driver = peer
    this.#requests.clear()
    this.#enabled.clear()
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
      this.#enabled.clear()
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
      peer.send(JSON.stringify({ id: value["id"], ...(typeof value["sessionId"] === "string" ? { sessionId: value["sessionId"] } : {}), error: { code: -32000, message: USER_CONTROLS } }))
      return
    }
    if (this.#requests.size >= 32) {
      peer.send(JSON.stringify({ id: value["id"], ...(typeof value["sessionId"] === "string" ? { sessionId: value["sessionId"] } : {}), error: { code: -32000, message: "Browser command limit reached" } }))
      return
    }
    const enabled = /^(\w+)\.enable$/.exec(value["method"])?.[1]
    if (enabled !== undefined) this.#enabled.add(enabled)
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
    if (isJsonObject(value) && typeof value["method"] === "string") this.#heard(value)
    if (isJsonObject(value) && "id" in value) {
      const own = this.#own.get(Number(value["id"]))
      if (own !== undefined) { own(value); return }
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
    this.#unanswered()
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
    description: `Open, list or close a browser on this machine. Glass shows its live page. Open returns a CDP WebSocket URL: drive the visible page with a CDP client or Playwright 1.60+ chromium.connectOverCDP(driver, {noDefaults:true}) through exec. Use the existing context and page; host-global browser operations are unavailable. Open returns once the page stands at its host, Glass or the machine's own browser, so the tools that follow find it; a page nobody hosts within ${BROWSER_START_MS / 1000} seconds fails and leaves no session, and an open on a road that failed so answers with that cause at once for ${BROWSER_FAILURE_MS / 60_000} minutes. Open connects the page's automation: the receipt's automation names the connection and the browser tools now offered by name (browser_snapshot, browser_click, browser_type, browser_navigate, browser_evaluate and the rest); call them directly, no process to start. The receipt's consoleErrors lists the errors the page's console reported since it loaded, once its automation listens. Opening a page that is already open loads it afresh in its own session and says reloaded: open it again after its files change. Close ends the automation with the page. Browser input is live outside interaction; record observations through ordinary tools. Sessions end on close or machine shutdown, and a disconnected driver must reconnect explicitly.`,
    parameters: { type: "object", properties: { action: { enum: ["open", "list", "close"] }, url: { type: "string", description: "An absolute HTTP(S) URL, or this machine's /workspace/<workspace-relative path> for a file you created, e.g. /workspace/site/index.html. Use that path directly to inspect the published rendering (file:///workspace/… reads as that path; browser_navigate takes the same addresses); no guessed host, port or temporary server." }, title: { type: "string" }, session: { type: "string" } }, required: ["action"], additionalProperties: false },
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

  /** One admission of a page address, for the open and for the lookup of a page already standing; the automation's
   * gestures admit the same addresses at the same door (seed/mcp/client.ts). A file URL into the workspace names the
   * workspace path the machine serves itself: it is read as that path, never refused for its scheme (phone
   * 2026-09-20: two tasks opened file:///workspace/…/index.html, were refused, and spent a generation each to respell
   * it). Any other file URL is still no page of the machine's.
   * A path of the machine's own, a page it made (`/screen/frame?address=…`), opens at the machine's door: the one
   * that holds the door resolves it, so no line guesses a host or a port (desktop 2026-09-19: a task opened its
   * page as `/screen/frame?…`, was refused, guessed http://localhost, and spent minutes finding its own site).
   * The path stands after the door whole, a door under a prefix keeping it (a relay's `/machine/<id>`, which
   * resolving the path against the door dropped). A relay admits the machine's pages only under the capability of
   * the browser that reads them, so there the path opens as `/browser/<drive token>/own/<path>`, which this
   * machine's server reads as the path itself (OWN_PAGES); relative addresses of the page keep the prefix. Phone
   * 2026-09-20T03:39Z: a hosted task opened its site as /workspace/…, the relay answered 404, and the task served
   * the folder with a web server of its own, which outlived it. */
  #admit(given: string): Readonly<{ road: BrowserRoad; at(token: string): string }> {
    const url = given.startsWith("file:///workspace/") ? given.slice("file://".length) : given
    const road: BrowserRoad = /^\/(?!\/)/.test(url) ? "own" : "web"
    const at = (token: string): string | undefined => externalHttpUrl(road === "own" ? `${this.#options.door}${this.#options.relayed === true ? `/browser/${token}/own` : ""}${url}` : url)
    const normalized = at("token")
    if (normalized === undefined || new URL(normalized).username !== "" || new URL(normalized).password !== "") throw new Error(`browser url ${JSON.stringify(given.slice(0, 200))} is neither an absolute HTTP(S) URL without credentials nor a path of this machine: open a workspace file as /workspace/<workspace-relative path>, e.g. /workspace/site/index.html (file:///workspace/… reads as that path), and a web page by its https:// URL; no other file:// URL, guessed host, port or temporary server.`)
    return { road, at: token => at(token)! }
  }

  /** The standing sessions as a refusal names them, each with the page it shows. */
  #standing(): string {
    return this.#sessions.size === 0 ? "no browser stands" : `standing: ${[...this.#sessions.values()].map(session => `${session.id} (${session.url})`).join(", ")}`
  }

  #driver(session: BrowserSession): string { return `${this.#options.door.replace(/^http/, "ws")}/browser/${session.driveToken}/drive` }

  open(id: string, given: string, title = "Browser"): BrowserSession {
    const existing = this.#sessions.get(id)
    if (existing !== undefined) return existing
    if (id.length < 1 || id.length > 256) throw new Error("browser identity must have 1 to 256 characters")
    const { at } = this.#admit(given)
    if (title.trim() === "" || title.length > 200) throw new Error("browser title must contain 1 to 200 characters")
    if (this.#sessions.size >= this.#options.limit) throw new Error(`browser session limit reached: ${this.#sessions.size} pages stand, the most this machine holds (${this.#standing()}); close one with browser {action:"close",session:"<id>"}, or open a page that stands again, which loads it afresh in its own session`)
    const session = new BrowserSession(id, title, at, { ...this.#options, changed: () => this.#changed() })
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
      // A session is named whole or by a prefix only it has; a name that stands for none is refused with what stands,
      // never answered closed.
      const named = args["session"], found = [...this.#sessions.keys()].filter(id => id.startsWith(named))
      const id = this.#sessions.has(named) ? named : found.length === 1 ? found[0]! : undefined
      if (id === undefined) throw new Error(`browser close: ${found.length > 1 ? `${named} names ${found.length} sessions` : `no session ${named} stands`}; ${this.#standing()}`)
      this.close(id)
      result = { closed: id }
    } else if (args["action"] === "open" && typeof args["url"] === "string") {
      const { road, at } = this.#admit(args["url"])
      const held = this.#failed.get(road)
      if (held !== undefined && this.#options.clock() - held.at < BROWSER_FAILURE_MS) {
        const ago = Math.round((this.#options.clock() - held.at) / 1000)
        throw new Error(`${failedStart(road, held.cause)} This road failed ${ago} s ago; opening it again before ${BROWSER_FAILURE_MS / 60_000} minutes have passed answers the same.`)
      }
      // A page that already stands is loaded afresh in its session, whose automation drives it still: an own page's
      // path is resolved again at the door, so what it shows is the file as it stands now. Each open was a new session
      // (dev 2026-09-21: one task opened the same page six times, then listed and closed sessions to go on; 2026-09-20:
      // another met the session limit), and a second session's automation binds no tool while the first one's names
      // stand. A page that cannot load so, or whose automation no longer drives it, ends, and a new session opens it
      // with its automation.
      const standing = [...this.#sessions.values()].find(session => session.url === at(session.driveToken))
      if (standing !== undefined) {
        const { driving } = standing.snapshot()
        if ((driving || this.#options.automation === undefined) && await standing.reload() === undefined) {
          const errors = standing.consoleErrors()
          return appendValue(memory, { reloaded: `session ${standing.id} already showed this page: it was loaded afresh at its address in that session${driving ? ", whose automation drives it still" : ""}`, ...standing.snapshot(), ...(errors === undefined ? {} : { consoleErrors: errors }), driver: this.#driver(standing) })
        }
        this.close(standing.id)
      }
      const session = this.open(`${invocation.request}:${invocation.slot}`, args["url"], typeof args["title"] === "string" ? args["title"] : "Browser")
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
      const driver = this.#driver(session)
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
      const errors = session.consoleErrors()
      result = { ...session.snapshot(), ...(errors === undefined ? {} : { consoleErrors: errors }), driver, ...(automation === undefined ? {} : { automation }) }
    } else throw new Error(`browser takes {action:"open",url:"<https:// URL or /workspace/<path>>"}, {action:"list"} or {action:"close",session:"<id from open or list>"}`)
    return appendValue(memory, result)
  }
}
