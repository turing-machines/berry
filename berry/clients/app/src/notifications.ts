import type { Notification } from "../../../server/wire.ts"
import { HEARTBEAT_TIMEOUT_MS } from "../../../server/wire.ts"

/** One reconnecting notification connection with a bounded silence wait. */
export class NotificationConnection {
  readonly #url: string
  readonly #notification: (notification: Notification) => void
  readonly #live: (live: boolean) => void
  #socket: WebSocket | undefined
  #quiet: ReturnType<typeof setTimeout> | undefined
  #retry: ReturnType<typeof setTimeout> | undefined
  #disposed = false

  constructor(url: string, notification: (notification: Notification) => void, live: (live: boolean) => void) {
    this.#url = url
    this.#notification = notification
    this.#live = live
  }

  open(): void {
    if (this.#disposed) return
    const socket = new WebSocket(this.#url)
    this.#socket = socket
    socket.onopen = () => {
      this.#live(true)
      this.#rewind()
    }
    socket.onmessage = (event) => {
      this.#rewind()
      try {
        this.#notification(JSON.parse(String(event.data)) as Notification)
      } catch {
        /* a torn frame states nothing; the next read heals */
      }
    }
    socket.onclose = () => {
      this.#live(false)
      if (this.#quiet !== undefined) clearTimeout(this.#quiet)
      if (!this.#disposed) this.#retry = setTimeout(() => this.open(), 1500)
    }
    socket.onerror = () => socket.close()
  }

  dispose(): void {
    this.#disposed = true
    if (this.#quiet !== undefined) clearTimeout(this.#quiet)
    if (this.#retry !== undefined) clearTimeout(this.#retry)
    this.#socket?.close()
  }

  #rewind(): void {
    if (this.#quiet !== undefined) clearTimeout(this.#quiet)
    this.#quiet = setTimeout(() => this.#socket?.close(), HEARTBEAT_TIMEOUT_MS)
  }
}

/** A level-triggered reader: a wake during a read cannot be lost. */
export class RefreshPump {
  readonly #read: () => Promise<void>
  #dirty = false
  #running = false

  constructor(read: () => Promise<void>) {
    this.#read = read
  }

  wake(): void {
    this.#dirty = true
    if (!this.#running) void this.#run()
  }

  async #run(): Promise<void> {
    this.#running = true
    do {
      this.#dirty = false
      try {
        await this.#read()
      } catch {
        /* the endpoint will state on the next explicit act */
      }
    } while (this.#dirty)
    this.#running = false
  }
}
