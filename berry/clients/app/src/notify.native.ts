import * as Notifications from "expo-notifications"
import type { WireNotice } from "../../../server/wire.ts"
import type { NoticeOpen, NoticePermission } from "./notify"

let configured = false
const configure = (): void => {
  if (configured) return
  configured = true
  // A notice the machine judged quiet lands without a sound; undecided, it sounds as it always did.
  Notifications.setNotificationHandler({ handleNotification: async notification => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: (notification.request.content.data as Readonly<{ interrupt?: unknown }> | undefined)?.interrupt === undefined || Number((notification.request.content.data as Readonly<{ interrupt?: unknown }>).interrupt) >= 0.5, shouldSetBadge: false }) })
}
const permissionOf = (status: string): NoticePermission => status === "granted" ? "granted" : status === "denied" ? "denied" : "default"
let held: NoticePermission = "default"
void Notifications.getPermissionsAsync().then(result => { held = permissionOf(result.status) }).catch(() => undefined)

/** A running app shows its own local notification; a closed app is reached by the Cloud's push, not here. */
export const notifier = {
  permission(): NoticePermission { return held },
  async request(): Promise<NoticePermission> {
    try { held = permissionOf((await Notifications.requestPermissionsAsync()).status) } catch { /* The system's answer stands. */ }
    return held
  },
  show(notice: WireNotice, _onOpen: NoticeOpen): () => void {
    configure()
    const scheduled = Notifications.scheduleNotificationAsync({ content: { title: notice.title, body: notice.body, data: { id: notice.id, ...(notice.session === undefined ? {} : { session: notice.session }), ...(notice.interrupt === undefined ? {} : { interrupt: notice.interrupt }) } }, trigger: null })
    return () => { void scheduled.then(id => Notifications.dismissNotificationAsync(id)).catch(() => undefined) }
  },
  onOpen(listener: NoticeOpen): () => void {
    configure()
    const subscription = Notifications.addNotificationResponseReceivedListener(response => {
      const content = response.notification.request.content
      const data = (content.data ?? {}) as Readonly<{ id?: unknown; session?: unknown }>
      if (typeof data.id !== "string") return
      listener({ id: data.id, kind: "reply", title: content.title ?? "", body: content.body ?? "", ...(typeof data.session === "string" ? { session: data.session } : {}) })
    })
    return () => subscription.remove()
  },
}
