import { record } from "../utils/objects.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { HEARTBEAT_TIMEOUT_MS, type Notification, type StatePage, type WireBlock } from "../server/wire.ts"

export type FeedSnapshot = Readonly<{ head: string; identity?: string }>
export interface GraphSource {
  readonly identity: string
  snapshot(signal?: AbortSignal): Promise<FeedSnapshot>
  read(address: string, signal?: AbortSignal): Promise<WireBlock>
  listen(wake: () => void, fault: (error: unknown) => void): Readonly<{ close(): void }>
}

export const isCanonicalAddress = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value)


/** Read-only consumer of the machine's public graph projection. */
export class GraphFeed implements GraphSource {
  readonly #door: string
  readonly #fetch: typeof globalThis.fetch
  get identity(): string { return this.#door }

  constructor(door: string, fetcher: typeof globalThis.fetch = globalThis.fetch) {
    const parsed = new URL(door)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("indexer door must be HTTP(S)")
    this.#door = parsed.href.replace(/\/$/, "")
    this.#fetch = fetcher
  }

  async snapshot(signal?: AbortSignal): Promise<FeedSnapshot> {
    const page = record(await this.#json("/state", signal)) as StatePage | undefined
    if (page === undefined || !isCanonicalAddress(page.head) || typeof page.busy !== "boolean" || !["terminal", "waiting", "ready"].includes(page.status)) throw new Error("machine state is invalid")
    return { head: page.head, ...(page.identity === undefined ? {} : { identity: `${page.identity}:${page.generation ?? ""}` }) }
  }

  async read(address: string, signal?: AbortSignal): Promise<WireBlock> {
    if (!isCanonicalAddress(address)) throw new Error(`indexer received a non-canonical address: ${address}`)
    const value = await this.#json(`/memory?address=${encodeURIComponent(address)}`, signal)
    const block = record(value)
    if (block?.["address"] !== address || typeof block["data"] !== "string" || !/^(?:[0-9a-f]{2})*$/.test(block["data"]) || !Array.isArray(block["edges"]) || !block["edges"].every(isCanonicalAddress)) {
      throw new Error(`machine door returned an invalid block for ${address}`)
    }
    return value as WireBlock
  }

  /** Notifications only wake a fresh snapshot; reconnecting does the same. */
  listen(wake: () => void, fault: (error: unknown) => void): Readonly<{ close(): void }> {
    let stopped = false
    let socket: WebSocket | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let silence: ReturnType<typeof setTimeout> | undefined
    const arm = (): void => {
      if (silence !== undefined) clearTimeout(silence)
      silence = setTimeout(() => socket?.close(), HEARTBEAT_TIMEOUT_MS)
      silence.unref()
    }
    const connect = (): void => {
      if (stopped) return
      const held = new WebSocket(`${this.#door.replace(/^http/, "ws")}/events`)
      socket = held
      held.addEventListener("open", () => {
        arm()
        wake()
      })
      held.addEventListener("message", (event) => {
        arm()
        try {
          const notification = parseJson(String(event.data)) as Notification | StatePage
          if (!("kind" in notification) || notification.kind === "head") wake()
        } catch (error) {
          fault(error)
        }
      })
      held.addEventListener("error", () => held.close())
      held.addEventListener("close", () => {
        if (silence !== undefined) clearTimeout(silence)
        if (stopped || socket !== held) return
        socket = undefined
        retry = setTimeout(connect, 1_000)
        retry.unref()
      })
    }
    connect()
    return {
      close() {
        stopped = true
        if (retry !== undefined) clearTimeout(retry)
        if (silence !== undefined) clearTimeout(silence)
        socket?.close()
      },
    }
  }

  async #json(path: string, signal?: AbortSignal): Promise<unknown> {
    const response = await this.#fetch(`${this.#door}${path}`, signal === undefined ? {} : { signal })
    if (!response.ok) throw new Error(`machine door ${path} failed with HTTP ${response.status}`)
    return parseJson(await response.text())
  }
}
