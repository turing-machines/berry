import { HEARTBEAT_TIMEOUT_MS } from "../server/wire.ts"
import type { Notification, TracePage, WireMemoryEntry } from "../server/wire.ts"

export type FeedSnapshot = Readonly<{ machineId: string; epoch: string; head: string }>

export const isCanonicalAddress = (value: unknown): value is string => typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value)

const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : undefined

/** Read-only client of the sealed machine doors (§16). */
export class GraphFeed {
  readonly #door: string
  readonly #fetch: typeof globalThis.fetch

  constructor(door: string, fetcher: typeof globalThis.fetch = globalThis.fetch) {
    const parsed = new URL(door)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("indexer door must be HTTP(S)")
    this.#door = parsed.href.replace(/\/$/, "")
    this.#fetch = fetcher
  }

  async snapshot(signal?: AbortSignal): Promise<FeedSnapshot> {
    const value = await this.#json<unknown>("/trace", signal)
    const page = record(value) as TracePage | undefined
    if (page === undefined || typeof page.machineId !== "string" || page.machineId === "" || typeof page.epoch !== "string" || page.epoch === "" || !isCanonicalAddress(page.tip)) throw new Error("machine trace has no epoch identity or canonical head")
    return { machineId: page.machineId, epoch: page.epoch, head: page.tip }
  }

  async read(address: string, signal?: AbortSignal): Promise<WireMemoryEntry> {
    if (!isCanonicalAddress(address)) throw new Error(`indexer received a non-canonical address: ${address}`)
    const value = await this.#json<unknown>(`/memory?address=${encodeURIComponent(address)}`, signal)
    const entry = record(value)
    if (entry?.["kind"] === "blob" && entry["address"] === address && Number.isSafeInteger(entry["size"])) return value as WireMemoryEntry
    const block = record(entry?.["block"])
    const body = record(block?.["body"])
    const kinds = ["input", "data", "output", "result", "bytes"]
    if (entry?.["kind"] !== "block" || block?.["id"] !== address || !Array.isArray(block["parents"]) || !block["parents"].every(isCanonicalAddress) || typeof body?.["kind"] !== "string" || !kinds.includes(body["kind"])) {
      throw new Error(`machine door returned an invalid memory entry for ${address}`)
    }
    return value as WireMemoryEntry
  }

  async text(descriptor: string, signal?: AbortSignal): Promise<string> {
    const response = await this.#fetch(`${this.#door}/blob?descriptor=${encodeURIComponent(descriptor)}`, signal === undefined ? {} : { signal })
    if (!response.ok) throw new Error(`memory payload ${descriptor} failed with HTTP ${response.status}`)
    return response.text()
  }

  /** Notifications only wake a fresh snapshot. Reconnect does the same, so
   * no missed event can become missed graph state. */
  listen(wake: () => void, fault: (error: unknown) => void = () => undefined): Readonly<{ close(): void }> {
    let stopped = false
    let socket: WebSocket | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let silence: ReturnType<typeof setTimeout> | undefined
    const unref = (timer: ReturnType<typeof setTimeout>): void => (timer as unknown as { unref?: () => void }).unref?.()
    const arm = (): void => {
      if (silence !== undefined) clearTimeout(silence)
      silence = setTimeout(() => socket?.close(), HEARTBEAT_TIMEOUT_MS)
      unref(silence)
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
          const notification = JSON.parse(String(event.data)) as Notification
          if (notification.kind === "memory") wake()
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
        unref(retry)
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

  async #json<T>(path: string, signal?: AbortSignal): Promise<T> {
    const response = await this.#fetch(`${this.#door}${path}`, signal === undefined ? {} : { signal })
    if (!response.ok) throw new Error(`machine door ${path} failed with HTTP ${response.status}`)
    return response.json() as Promise<T>
  }
}
