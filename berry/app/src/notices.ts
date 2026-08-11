import type { Notice } from "./api"

/**
 * THE ONE LIVE SUBSCRIPTION: GET /events is one stream carrying every
 * head's notices (§10.6), so the glass holds ONE EventSource per
 * machine address — every surface subscribes here and filters by head
 * itself. N surfaces on one connection instead of N connections: the
 * browser's per-origin limit stays untouched and the machine sees one
 * subscriber. The hub is reference-counted — the first subscriber
 * opens the stream, the last one closes it — and replays the last
 * known link state to a late subscriber, so a surface mounted after
 * the stream stood does not wait for the next transition to learn it.
 * A platform without EventSource answers undefined and the caller
 * falls back to polling; the machine stays the SSOT either way.
 */
export type NoticeHandlers = Readonly<{ notice: (notice: Notice) => void; state: (online: boolean) => void }>

type Hub = {
  readonly subscribers: Set<NoticeHandlers>
  source: EventSource | undefined
  retry: ReturnType<typeof setTimeout> | undefined
  online: boolean
}

const hubs = new Map<string, Hub>()

const RETRY_MS = 1500

const openStream = (serverUrl: string, hub: Hub, Source: new (url: string) => EventSource): void => {
  const source = new Source(`${serverUrl}/events`)
  hub.source = source
  source.onopen = () => {
    hub.online = true
    for (const handlers of hub.subscribers) handlers.state(true)
  }
  source.onmessage = (message) => {
    let notice: Notice
    try {
      notice = JSON.parse(String(message.data)) as Notice
    } catch {
      return // a malformed line loses a notice, never the surface
    }
    for (const handlers of hub.subscribers) handlers.notice(notice)
  }
  source.onerror = () => {
    hub.online = false
    for (const handlers of hub.subscribers) handlers.state(false)
    source.close()
    hub.source = undefined
    if (hub.subscribers.size > 0) {
      hub.retry = setTimeout(() => openStream(serverUrl, hub, Source), RETRY_MS)
    }
  }
}

/** Subscribe to the machine's notices. Returns the unsubscribe, or
 * undefined when the platform has no EventSource — the caller polls. */
export const subscribeNotices = (serverUrl: string, handlers: NoticeHandlers): (() => void) | undefined => {
  const Source = (globalThis as { EventSource?: new (url: string) => EventSource }).EventSource
  if (Source === undefined) return undefined
  let hub = hubs.get(serverUrl)
  if (hub === undefined) {
    hub = { subscribers: new Set(), source: undefined, retry: undefined, online: false }
    hubs.set(serverUrl, hub)
  }
  hub.subscribers.add(handlers)
  if (hub.source === undefined && hub.retry === undefined) {
    openStream(serverUrl, hub, Source)
  } else {
    handlers.state(hub.online)
  }
  return () => {
    hub.subscribers.delete(handlers)
    if (hub.subscribers.size > 0) return
    if (hub.retry !== undefined) {
      clearTimeout(hub.retry)
      hub.retry = undefined
    }
    hub.source?.close()
    hub.source = undefined
    hub.online = false
  }
}
