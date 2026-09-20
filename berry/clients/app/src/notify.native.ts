import * as Notifications from "expo-notifications"
import { AppState, Platform } from "react-native"
import type { WireNotice } from "../../../server/wire.ts"
import type { NoticeOpen, NoticePermission } from "./notify"

/** Android sounds by channel and never by notice: a reply sounds, a notice the machine judged quiet does not. The
 * Cloud's push names the same two channels, so a notice looks and sounds the same whichever road carried it. */
export const NOTICE_CHANNEL = { loud: "replies", quiet: "quiet" } as const
const quiet = (interrupt: unknown): boolean => interrupt !== undefined && Number(interrupt) < 0.5

let configured = false
const configure = (): void => {
  if (configured) return
  configured = true
  // While the person looks at the app the feed is the notice: nothing is drawn over it, whichever road brought it (a
  // push sent a moment before they came back). Away, a quiet notice lands without a sound.
  Notifications.setNotificationHandler({ handleNotification: async notification => {
    const away = AppState.currentState !== "active"
    const loud = !quiet((notification.request.content.data as Readonly<{ interrupt?: unknown }> | undefined)?.interrupt)
    return { shouldShowBanner: away, shouldShowList: away, shouldPlaySound: away && loud, shouldSetBadge: false }
  } })
  // Android 13 shows its permission prompt only to an app that already has a channel, so the channels come first. What a
  // locked screen shows of a notice is left to the person's own system setting.
  if (Platform.OS === "android") {
    void Notifications.setNotificationChannelAsync(NOTICE_CHANNEL.loud, { name: "Replies", importance: Notifications.AndroidImportance.HIGH }).catch(() => undefined)
    void Notifications.setNotificationChannelAsync(NOTICE_CHANNEL.quiet, { name: "Quiet replies", importance: Notifications.AndroidImportance.LOW, sound: null }).catch(() => undefined)
  }
}
const permissionOf = (status: string): NoticePermission => status === "granted" ? "granted" : status === "denied" ? "denied" : "default"
let held: NoticePermission = "default"
void Notifications.getPermissionsAsync().then(result => { held = permissionOf(result.status) }).catch(() => undefined)

/** A running app shows its own local notification; a closed app is reached by the Cloud's push. Both carry the
 * notice's id as the notification's identity, so a reply both roads carried stands once in the shade. */
export const notifier = {
  permission(): NoticePermission { return held },
  async request(): Promise<NoticePermission> {
    configure()
    try { held = permissionOf((await Notifications.requestPermissionsAsync()).status) } catch { /* The system's answer stands. */ }
    return held
  },
  show(notice: WireNotice, _onOpen: NoticeOpen): () => void {
    configure()
    const scheduled = Notifications.scheduleNotificationAsync({ identifier: notice.id, content: { title: notice.title, body: notice.body, data: { id: notice.id, ...(notice.session === undefined ? {} : { session: notice.session }), ...(notice.interrupt === undefined ? {} : { interrupt: notice.interrupt }) } },
      trigger: Platform.OS === "android" ? { channelId: quiet(notice.interrupt) ? NOTICE_CHANNEL.quiet : NOTICE_CHANNEL.loud } : null })
    return () => { void scheduled.then(id => Notifications.dismissNotificationAsync(id)).catch(() => undefined) }
  },
  /** Back in view, the feed is the record: what a push drew while the app was not running is cleared with the rest. */
  clear(): void { void Notifications.dismissAllNotificationsAsync().catch(() => undefined) },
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
