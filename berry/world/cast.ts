import { isJsonObject, type Json } from "../utils/json.ts"
import { decodeBase64 } from "../utils/base64.ts"
import { imageType } from "../utils/media.ts"
import { Focus, USER_FOCUS_TTL_MS, MODEL_FOCUS_WALL_MS } from "./focus.ts"

type Sink = Readonly<{ send(event: string, value: Json): void; close(): void }>
export type CastOptions = Readonly<{ token(): string; clock(): number; later(callback: () => void, ms: number): () => void; limit: number }>

/** Latest-frame relay. The feeder connection owns its lifetime; pixels never enter Memory. */
export class CastSession {
  readonly title: string
  readonly view: string
  readonly feed: string
  readonly embedded: boolean
  readonly #focus: Focus
  readonly #end: () => void
  readonly #cancelStart: () => void
  #geometry = { width: 1280, height: 800 }
  #frame: Json | undefined
  #sequence = 0
  #ack = 0
  #mutation: number | undefined
  #viewer: Sink | undefined
  readonly #viewers = new Map<Sink, { width: number; height: number }>()
  #feeder: Sink | undefined
  #closed = false

  constructor(title: string, options: CastOptions, end: () => void, embedded = false) {
    this.title = title
    this.embedded = embedded
    this.view = options.token()
    this.feed = options.token()
    if (this.view === this.feed) throw new Error("cast capabilities must be distinct")
    this.#focus = new Focus(options.clock)
    this.#end = end
    this.#cancelStart = options.later(end, 15_000)
  }

  attach(side: "view" | "feed", sink: Sink): () => void {
    if (this.#closed) throw new Error("cast ended")
    if (side === "view") {
      if (this.#viewers.size >= 8 || this.#viewers.has(sink)) throw new Error("cast viewer limit reached")
      this.#viewers.set(sink, this.#geometry)
      this.#viewer ??= sink
      if (this.#frame !== undefined) sink.send("frame", this.#frame)
      this.#feeder?.send("viewers", { count: 1 })
    } else {
      if (this.#feeder !== undefined) throw new Error("cast already has a feeder")
      this.#cancelStart()
      this.#feeder = sink
      sink.send("geometry", this.#geometry)
      sink.send("viewers", { count: this.#viewer === undefined ? 0 : 1 })
    }
    return () => {
      if (side === "feed" && this.#feeder === sink) this.#end()
      if (side === "view" && this.#viewers.delete(sink)) {
        if (this.#viewer === sink) {
          this.#viewer = this.#viewers.keys().next().value
          if (this.#viewer) this.#resize(this.#viewers.get(this.#viewer)!)
        }
        if (!this.#viewer) this.#focus.release("user")
        this.#feeder?.send("viewers", { count: this.#viewer ? 1 : 0 })
      }
    }
  }

  frame(value: Json): Json {
    if (this.#closed || this.#feeder === undefined) throw new Error("cast feeder is not connected")
    if (!isJsonObject(value) || typeof value["data"] !== "string" || value["data"].length > 8 * 1024 * 1024) throw new Error("cast frame requires bounded base64 image data")
    if (value["width"] !== this.#geometry.width || value["height"] !== this.#geometry.height) {
      this.#feeder.send("geometry", this.#geometry)
      return { accepted: false, geometry: this.#geometry }
    }
    const type = imageType(decodeBase64(value["data"]))
    if (type === undefined) throw new Error("cast frame must be PNG, JPEG, GIF, WebP or BMP")
    this.#frame = { data: value["data"], ...this.#geometry, seq: ++this.#sequence, mediaType: type }
    for (const viewer of this.#viewers.keys()) viewer.send("frame", this.#frame)
    return { accepted: true, seq: this.#sequence }
  }

  viewer(action: string, value: Json, sink = this.#viewer): Json {
    if (sink === undefined || !this.#viewers.has(sink) || this.#closed) throw new Error("cast viewer is not connected")
    if (!isJsonObject(value)) throw new Error("cast input must be an object")
    if (action === "geometry") {
      const width = Number(value["width"]), height = Number(value["height"])
      if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 4096)) throw new Error("cast geometry must be within 1..4096")
      this.#viewers.set(sink, { width, height })
      if (sink === this.#viewer) this.#resize({ width, height })
    } else if (action === "ack") {
      const seq = Number(value["seq"])
      if (Number.isSafeInteger(seq) && seq > this.#ack && seq <= this.#sequence) this.#ack = seq
    } else if (action === "focus") {
      if (value["present"] === true) this.#focus.refresh("user", USER_FOCUS_TTL_MS)
      else this.#focus.release("user")
    } else if (action === "input") {
      if (this.#feeder === undefined) throw new Error("cast feeder is absent")
      const refusal = this.#focus.refusalFor("user")
      if (refusal !== undefined) return { accepted: false, refusal }
      if (value["kind"] !== "mouse" && value["kind"] !== "key") throw new Error("cast input must be mouse or key")
      if (value["type"] !== "mouseMoved") this.#focus.claim("user", USER_FOCUS_TTL_MS)
      this.#feeder.send("input", value)
    } else throw new Error("unknown cast viewer action")
    return { accepted: true, holder: this.#focus.holder() ?? null }
  }

  guard(phase: Json): Json {
    if (phase === "before") {
      const refusal = this.#focus.claim("model", MODEL_FOCUS_WALL_MS)
      if (refusal !== undefined) return { allow: false, refusal }
      this.#mutation = this.#sequence
      return { allow: true }
    }
    if (phase !== "after") throw new Error("cast guard requires before or after")
    if (this.#mutation === undefined) throw new Error("cast guard after requires a preceding before")
    this.#focus.release("model")
    return { connected: this.#viewer !== undefined, frame: this.#ack > this.#mutation ? "presented" : this.#sequence > this.#mutation ? "available" : "pending" }
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    this.#cancelStart()
    for (const viewer of this.#viewers.keys()) viewer.send("end", {})
    this.#feeder?.send("end", {})
    for (const viewer of this.#viewers.keys()) viewer.close()
    this.#feeder?.close()
    this.#viewer = undefined
    this.#viewers.clear()
    this.#feeder = undefined
    this.#frame = undefined
  }

  #resize(size: { width: number; height: number }): void {
    if (size.width === this.#geometry.width && size.height === this.#geometry.height) return
    this.#geometry = size
    this.#frame = undefined
    this.#feeder?.send("geometry", size)
  }
}

export class Casts {
  readonly #options: CastOptions
  readonly #sessions = new Set<CastSession>()
  constructor(options: CastOptions) {
    if (!Number.isSafeInteger(options.limit) || options.limit < 1) throw new Error("cast limit must be positive")
    this.#options = options
  }

  open(title: string, embedded = false): CastSession {
    if (title.trim() === "" || title.length > 200) throw new Error("cast title must have 1 to 200 characters")
    if (this.#sessions.size >= this.#options.limit) throw new Error("cast session limit reached")
    const session = new CastSession(title, this.#options, () => {
      this.#sessions.delete(session)
      session.close()
    }, embedded)
    for (const held of this.#sessions) if ([held.view, held.feed].some(token => token === session.view || token === session.feed)) {
      session.close()
      throw new Error("cast capability collision")
    }
    this.#sessions.add(session)
    return session
  }

  list() { return [...this.#sessions].filter(session => !session.embedded).map(session => ({ title: session.title, view: session.view })) }
  close(session: CastSession): void { if (this.#sessions.delete(session)) session.close() }
  find(token: string, side: "view" | "feed"): CastSession | undefined { return [...this.#sessions].find(session => session[side] === token) }
  shutdown(): void { for (const session of this.#sessions) session.close(); this.#sessions.clear() }
}
