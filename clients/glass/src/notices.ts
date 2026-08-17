import type { Notice } from "../../packages/protocol/api"
import { NOTICE_SILENCE_MS } from "../../../server/wire"

/**
 * THE ONE LIVE SUBSCRIPTION: GET /events upgrades to one WebSocket
 * carrying every head's notices (§10.6), so the glass holds ONE wire
 * per machine address — every surface subscribes here and filters by
 * head itself. N surfaces on one connection instead of N connections,
 * and the machine sees one subscriber. WebSocket exists on EVERY
 * platform the glass runs on (browser, React Native), so there is no
 * fallback and no polling — polling the machine is not a road. The
 * hub is reference-counted — the first subscriber opens the wire, the
 * last one closes it — and replays the last known link state to a
 * late subscriber. Liveness is the door's beat: silence past a few
 * beats means a torn wire — tear and reconnect; subscribers hear the
 * offline/online transition and re-read the doors (§10.7: a state
 * notice restates the register whole). The beat itself NEVER reaches
 * subscribers: waking consumers on beats is polling reborn.
 */
export type NoticeHandlers = Readonly<{ notice: (notice: Notice) => void; state: (online: boolean) => void }>

type Hub = {
  readonly subscribers: Set<NoticeHandlers>
  socket: WebSocket | undefined
  retry: ReturnType<typeof setTimeout> | undefined
  silence: ReturnType<typeof setTimeout> | undefined
  online: boolean
}

const hubs = new Map<string, Hub>()

const RETRY_MS = 1500
const SILENCE_MS = NOTICE_SILENCE_MS

const openWire = (serverUrl: string, hub: Hub): void => {
  const socket = new WebSocket(`${serverUrl.replace(/^http/, "ws")}/events`)
  hub.socket = socket
  const armSilence = (): void => {
    if (hub.silence !== undefined) clearTimeout(hub.silence)
    hub.silence = setTimeout(() => socket.close(), SILENCE_MS)
  }
  socket.onopen = () => {
    hub.online = true
    armSilence()
    for (const handlers of hub.subscribers) handlers.state(true)
  }
  socket.onmessage = (message) => {
    armSilence()
    let notice: Notice
    try {
      notice = JSON.parse(String(message.data)) as Notice
    } catch {
      return // a malformed line loses a notice, never the surface
    }
    if (notice.kind === "beat") return // liveness only — never a wake
    for (const handlers of hub.subscribers) handlers.notice(notice)
  }
  socket.onerror = () => socket.close()
  socket.onclose = () => {
    if (hub.socket !== socket) return
    hub.socket = undefined
    if (hub.silence !== undefined) clearTimeout(hub.silence)
    hub.silence = undefined
    if (hub.online) {
      hub.online = false
      for (const handlers of hub.subscribers) handlers.state(false)
    }
    if (hub.subscribers.size > 0) {
      hub.retry = setTimeout(() => {
        hub.retry = undefined
        openWire(serverUrl, hub)
      }, RETRY_MS)
    }
  }
}

/** Subscribe to the machine's notices; returns the unsubscribe. */
export const subscribeNotices = (serverUrl: string, handlers: NoticeHandlers): (() => void) => {
  let hub = hubs.get(serverUrl)
  if (hub === undefined) {
    hub = { subscribers: new Set(), socket: undefined, retry: undefined, silence: undefined, online: false }
    hubs.set(serverUrl, hub)
  }
  hub.subscribers.add(handlers)
  if (hub.socket === undefined && hub.retry === undefined) {
    openWire(serverUrl, hub)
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
    if (hub.silence !== undefined) {
      clearTimeout(hub.silence)
      hub.silence = undefined
    }
    hub.socket?.close()
    hub.socket = undefined
    hub.online = false
  }
}
