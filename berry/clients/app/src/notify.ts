import type { WireNotice } from "../../../server/wire.ts"
import { shellOf } from "./shell.ts"

export type NoticePermission = "granted" | "denied" | "default" | "unavailable"
export type NoticeOpen = (notice: WireNotice) => void

type WebNotification = { close(): void; onclick: ((event: unknown) => void) | null }
type WebNotifications = { permission: NoticePermission; requestPermission(): Promise<NoticePermission>; new (title: string, options?: Readonly<{ body?: string; tag?: string; renotify?: boolean; silent?: boolean }>): WebNotification }

/** A notice the machine judged quiet: shown without a sound. Undecided, it sounds as it always did. */
export const silent = (notice: WireNotice): boolean => notice.interrupt !== undefined && notice.interrupt < 0.5
const webNotifications = (): WebNotifications | undefined => (globalThis as { Notification?: WebNotifications }).Notification

/** The one place a client draws a notice. The desktop shell posts it as the system's own; a browser uses the
 * Notification API; the shared decision of when to surface lives in notices.ts and never here. */
export const notifier = {
  permission(): NoticePermission {
    if (shellOf()?.notify !== undefined) return "granted"
    return webNotifications()?.permission ?? "unavailable"
  },
  async request(): Promise<NoticePermission> {
    if (shellOf()?.notify !== undefined) return "granted"
    const notifications = webNotifications()
    if (notifications === undefined) return "unavailable"
    try { return await notifications.requestPermission() } catch { return notifications.permission }
  },
  /** Surfaces one notice; the returned function dismisses it once the person is back. */
  show(notice: WireNotice, onOpen: NoticeOpen): () => void {
    const shell = shellOf()
    if (shell?.notify !== undefined) { void shell.notify(notice); return () => undefined }
    const notifications = webNotifications()
    if (notifications === undefined || notifications.permission !== "granted") return () => undefined
    try {
      const shown = new notifications(notice.title, { body: notice.body, tag: notice.id, silent: silent(notice) })
      shown.onclick = () => { (globalThis as { focus?: () => void }).focus?.(); onOpen(notice); shown.close() }
      return () => shown.close()
    } catch { return () => undefined }
  },
  /** Back in view: a phone clears what a push drew while its app was not running; here every notice shown has its own dismisser. */
  clear(): void {},
  /** The shell tells the renderer which notice the person tapped; a browser reports it on the notice itself. */
  onOpen(listener: NoticeOpen): () => void {
    return shellOf()?.onNoticeOpen?.(listener) ?? (() => undefined)
  },
}
