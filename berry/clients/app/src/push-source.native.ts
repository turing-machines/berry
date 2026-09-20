import Constants from "expo-constants"
import * as Notifications from "expo-notifications"
import { Platform } from "react-native"
import { notifier } from "./notify.native.ts"
import type { PushSource } from "./push.ts"

/** The push service's project this build was made for; a build made without one has no push and says so once. */
const projectId = (): string | undefined => {
  const id = (Constants.expoConfig?.extra as Readonly<{ eas?: Readonly<{ projectId?: unknown }> }> | undefined)?.eas?.projectId
  return typeof id === "string" && id !== "" ? id : undefined
}

/** This phone's token at Expo's push service, which carries a notice over the system's own road (FCM, APNs). The
 * system's leave is asked through the notifier, which also makes the channels the prompt needs on Android 13. A build
 * without the Firebase file answers "Default FirebaseApp is not initialized" here: that is a phone without push, not a fault. */
export const pushSource: PushSource = {
  platform: Platform.OS,
  async token(): Promise<string | undefined> {
    const project = projectId()
    if (project === undefined) { console.log("push: this build names no push project (EAS_PROJECT_ID)"); return undefined }
    // Asked once, while the system's answer is still open: every return to the app comes through here, and a person who
    // said no is not asked again by it. Switching notices on in Settings is the gesture that asks again.
    const held = (await Notifications.getPermissionsAsync()).status
    if ((held === "undetermined" ? await notifier.request() : held) !== "granted") return undefined
    try { return (await Notifications.getExpoPushTokenAsync({ projectId: project })).data }
    catch (error) { console.log(`push: no token: ${error instanceof Error ? error.message : String(error)}`); return undefined }
  },
  onRotate(listener: () => void): () => void {
    const subscription = Notifications.addPushTokenListener(() => listener())
    return () => subscription.remove()
  },
}
