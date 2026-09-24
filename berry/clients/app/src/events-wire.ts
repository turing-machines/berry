import { errorMessage } from "../../../utils/errors.cjs"
import { HEARTBEAT_TIMEOUT_MS, MACHINE_READY_CLOSE, type WireMachinePhase } from "../../../server/wire.ts"
import { parseJson } from "../../../utils/parse-json.cjs"

export type WireState = Readonly<{
  /** The machine itself answers on this wire. */
  live: boolean
  /** What the Cloud edge says while the machine cannot answer yet; absent when nobody said. */
  phase?: "starting" | "queued"
  /** The edge's refusal code, until the machine answers. */
  refused?: string
  /** Why the last socket could not be made at all. */
  failure?: string
}>
/** The platform's socket, its word on whether the person is looking, and the randomness that spreads reconnections. */
export type WirePlatform = Readonly<{
  socket(url: string): Promise<WebSocket>
  /** A number in [0, 1) that picks each pause under its ceiling. */
  random(): number
  attentive(): boolean
  subscribeAttention(listener: (present: boolean) => void): () => void
}>
export type WireListener = Readonly<{
  /** Every word the machine says, the heartbeat excepted. */
  word(data: string): void
  state(state: WireState): void
  /** A socket ended without a word from the edge: only HTTP can say why. */
  offline(): void
}>

const FIRST_RETRY_MS = 500
const LAST_RETRY_MS = 30_000
const STABLE_MS = 10_000

/** The edge's word, or nothing for the machine's own. */
const phaseOf = (data: string): WireMachinePhase | undefined => {
  if (!data.includes('"machine"')) return undefined
  try {
    const value = parseJson(data) as Partial<WireMachinePhase> | null
    return value?.kind === "machine" && typeof value.phase === "string" ? value as WireMachinePhase : undefined
  } catch { return undefined }
}

/** One events socket per machine, for every view that reads it: the chat, a session's pane and a recording's pane
 * each opened their own, and each reconnected on its own clock. Reconnection backs off exponentially with full jitter
 * up to 30 s and restarts from the first step only after the machine has answered for 10 s, so a socket that opens
 * and falls again cannot spin. The edge's `ready` close is the one reconnection made at once. A client that retried
 * every 250 ms to 5 s against a refusing host, beside an account check at every flicker, drew 429s from the account
 * door (staging, 2026-09-23). */
class EventsWire {
  readonly #url: string
  readonly #platform: WirePlatform
  readonly #listeners = new Set<WireListener>()
  readonly #released: () => void
  #state: WireState = { live: false }
  #socket: WebSocket | undefined
  #reconnect: ReturnType<typeof setTimeout> | undefined
  #heartbeat: ReturnType<typeof setTimeout> | undefined
  #stable: ReturnType<typeof setTimeout> | undefined
  #unwatch: (() => void) | undefined
  #attempt = 0
  #closed = false

  constructor(url: string, platform: WirePlatform, released: () => void) { this.#url = url; this.#platform = platform; this.#released = released }

  subscribe(listener: WireListener): () => void {
    this.#listeners.add(listener)
    listener.state(this.#state)
    if (this.#listeners.size === 1) void this.#connect()
    return () => {
      this.#listeners.delete(listener)
      if (this.#listeners.size) return
      this.#closed = true
      clearTimeout(this.#reconnect); clearTimeout(this.#heartbeat); clearTimeout(this.#stable)
      this.#unwatch?.()
      this.#socket?.close()
      this.#released()
    }
  }

  #set(state: WireState): void {
    if (state.live === this.#state.live && state.phase === this.#state.phase && state.refused === this.#state.refused && state.failure === this.#state.failure) return
    this.#state = state
    for (const listener of this.#listeners) listener.state(state)
  }

  #retry(now = false): void {
    if (this.#closed) return
    const ceiling = Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** this.#attempt)
    if (!now) this.#attempt++
    this.#reconnect = setTimeout(() => void this.#connect(), now ? 0 : this.#platform.random() * ceiling)
  }

  async #connect(): Promise<void> {
    if (this.#closed) return
    let socket: WebSocket
    try { socket = await this.#platform.socket(this.#url) }
    catch (fault) {
      this.#set({ ...this.#state, live: false, failure: errorMessage(fault) })
      this.#retry()
      return
    }
    if (this.#closed) { socket.close(); return }
    this.#socket = socket
    let told = false
    const alive = (): void => {
      clearTimeout(this.#heartbeat)
      this.#heartbeat = setTimeout(() => socket.close(), HEARTBEAT_TIMEOUT_MS)
    }
    // The one word a client says on the wakeup wire: whether the person is looking at it.
    const attend = (present: boolean): void => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ attention: present })) }
    socket.onopen = () => {
      if (this.#closed) return
      alive()
      attend(this.#platform.attentive())
      this.#unwatch = this.#platform.subscribeAttention(attend)
    }
    socket.onmessage = event => {
      if (this.#closed || typeof event.data !== "string") return
      alive()
      if (event.data.includes('"heartbeat"') && event.data.length < 64) return
      const phase = phaseOf(event.data)
      if (phase) {
        told = true
        this.#set(phase.phase === "refused" ? { live: false, refused: phase.code } : { live: false, phase: phase.phase })
        return
      }
      if (!this.#state.live) {
        this.#set({ live: true })
        clearTimeout(this.#stable)
        this.#stable = setTimeout(() => { this.#attempt = 0 }, STABLE_MS)
      }
      for (const listener of this.#listeners) listener.word(event.data)
    }
    socket.onerror = () => socket.close()
    socket.onclose = event => {
      clearTimeout(this.#heartbeat); clearTimeout(this.#stable)
      this.#unwatch?.(); this.#unwatch = undefined
      if (this.#closed || this.#socket !== socket) return
      this.#socket = undefined
      const ready = event.code === MACHINE_READY_CLOSE
      // What the edge said stands until the machine itself answers; a socket that ended without a word says nothing.
      this.#set(ready ? { live: false, phase: "starting" } : told ? { ...this.#state, live: false } : { live: false })
      if (!told) for (const listener of this.#listeners) listener.offline()
      this.#retry(ready)
    }
  }
}

const wires = new Map<string, EventsWire>()

/** The shared wire of the machine whose events socket is `url`. */
export const eventsWire = (url: string, platform: WirePlatform): EventsWire => {
  let wire = wires.get(url)
  if (!wire) {
    wire = new EventsWire(url, platform, () => { wires.delete(url) })
    wires.set(url, wire)
  }
  return wire
}
