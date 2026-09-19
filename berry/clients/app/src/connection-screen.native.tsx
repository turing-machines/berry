import { useState } from "react"
import { Pressable, ScrollView, Text, View } from "react-native"
import { Ionicons } from "@expo/vector-icons"
import { Action, Message, Note, Panel, accountStyles as styles } from "./account-ui.tsx"
import type { CloudChoice } from "./client-environment.native.ts"
import { color, themedStyles } from "./theme.native.ts"

/** The way into the connection settings from the sign-in screen: a gear in the corner, above the welcome. */
export const ConnectionGear = ({ onPress }: { onPress(): void }) => <Pressable testID="connection-settings" accessibilityRole="button" accessibilityLabel="Connection settings"
  hitSlop={10} onPress={onPress} style={({ pressed }) => [connection.gear, pressed && { opacity: 0.6 }]}>
  <Ionicons name="settings-outline" size={22} color={color.inkSecondary} accessible={false} />
</Pressable>

/** Where this client connects, asked before sign-in since each Cloud holds its own accounts. The choice restarts the
 * app, so the screen never shows a Cloud the running process is not on. */
export function ConnectionScreen({ clouds, current, choose, onDone }: { clouds: readonly CloudChoice[]; current: string; choose(origin: string): Promise<void>; onDone(): void }) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState("")
  const select = (origin: string): void => {
    if (busy || origin === current) return
    setBusy(true); setFailure("")
    void choose(origin).catch(error => { setFailure(error instanceof Error ? error.message : "The Cloud could not be changed. Please try again."); setBusy(false) })
  }
  const loopback = clouds.find(cloud => cloud.origin.startsWith("http:"))
  return <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    <View style={styles.frame}>
      <View style={styles.row}><Action label="Back" icon="chevron-back" disabled={busy} onPress={onDone} /><Text style={styles.heading}>Connection</Text></View>
      <Panel><Text style={styles.subheading}>Cloud</Text>
        <Note>Berry connects to one Cloud at a time, each with its own sign-in. Choosing another restarts the app.</Note>
        {clouds.map(cloud => <Action key={cloud.origin} id={`connection-${cloud.origin === current ? "current" : "other"}`} label={`${cloud.label} · ${new URL(cloud.origin).host}`}
          icon={cloud.origin === current ? "radio-button-on" : "radio-button-off"} selected={cloud.origin === current} disabled={busy} onPress={() => select(cloud.origin)} />)}
        {loopback && <Note>{loopback.label} is Berry Cloud run on a developer’s computer. The phone reaches it over USB: keep it running there and forward the port with adb reverse tcp:{new URL(loopback.origin).port} tcp:{new URL(loopback.origin).port}.</Note>}
        <Message text={failure} />
      </Panel>
    </View>
  </ScrollView>
}

const connection = themedStyles(() => ({
  gear: { position: "absolute", top: 8, right: 12, width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
}))
