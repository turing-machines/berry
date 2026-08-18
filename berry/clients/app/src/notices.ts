import type { Notice } from "../../../server/wire.ts"
import { SILENCE_MS } from "../../../server/wire.ts"

/**
 * The notice wire: one WebSocket per server, auto-reconnect, and a silence
 * watchdog — a wire past SILENCE_MS without even a beat is torn and
 * reopened. Notices carry no data; the reader re-reads its doors.
 */
export const connectNotices = (
  url: string,
  onNotice: (notice: Notice) => void,
  onLive: (live: boolean) => void,
): (() => void) => {
  let socket: WebSocket | undefined
  let quiet: ReturnType<typeof setTimeout> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  const rewind = (): void => {
    if (quiet !== undefined) clearTimeout(quiet)
    quiet = setTimeout(() => socket?.close(), SILENCE_MS)
  }

  const open = (): void => {
    if (disposed) return
    socket = new WebSocket(url)
    socket.onopen = () => {
      onLive(true)
      rewind()
    }
    socket.onmessage = (event) => {
      rewind()
      try {
        onNotice(JSON.parse(String(event.data)) as Notice)
      } catch {
        // a torn frame teaches nothing; the next re-read heals
      }
    }
    socket.onclose = () => {
      onLive(false)
      if (quiet !== undefined) clearTimeout(quiet)
      if (!disposed) retry = setTimeout(open, 1500)
    }
    socket.onerror = () => socket?.close()
  }

  open()
  return () => {
    disposed = true
    if (quiet !== undefined) clearTimeout(quiet)
    if (retry !== undefined) clearTimeout(retry)
    socket?.close()
  }
}

/** A level-triggered read pump: marking dirty during a read re-runs it, so
 * an in-flight read can never swallow a later invalidation. */
export const pump = (read: () => Promise<void>): (() => void) => {
  let dirty = false
  let running = false
  const run = async (): Promise<void> => {
    running = true
    do {
      dirty = false
      try {
        await read()
      } catch {
        // the door will teach on the next explicit act; a pump stays quiet
      }
    } while (dirty)
    running = false
  }
  return () => {
    dirty = true
    if (!running) void run()
  }
}
