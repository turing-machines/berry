import { Ionicons } from "@expo/vector-icons"
import { useSyncExternalStore } from "react"
import { Pressable, Text, View } from "react-native"
import { CallClient } from "./call-client.ts"
import { RecordingClient } from "./recording-client.ts"
import { MediaSessionRow, styles, useElapsedSeconds } from "./media-session-row.tsx"
import { mediaSessions } from "./media-session-store.ts"
import { callMedia } from "./call-media"
import { clientEnvironment } from "./client-environment"
import { color } from "./theme"

/** The microphone lives in the chat header the way a messenger keeps it: one round button to place a call, one to
 * start a recording, and while either lasts the session's row. The session itself is the app's, not this row's: the
 * row may leave with its screen and come back to the session still going; only the stop ends it. */
export function MediaControls({ callUrl, recordUrl, disabled }: Readonly<{ callUrl: string; recordUrl: string; disabled: boolean }>) {
  const { session, error } = useSyncExternalStore(mediaSessions.subscribe, mediaSessions.snapshot)
  const seconds = useElapsedSeconds(session?.began)
  const dependencies = { socket: (url: string) => clientEnvironment.socket(url), media: callMedia }
  const server = recordUrl.replace(/\/record$/, "")
  if (session === undefined) return <View style={styles.row}>
    {error !== undefined && <Text accessibilityRole="alert" numberOfLines={1} style={styles.error}>{error}</Text>}
    <Pressable accessibilityRole="button" accessibilityLabel="Record" disabled={disabled} style={[styles.round, disabled && styles.dim]} onPress={() => mediaSessions.open(server, changed => new RecordingClient(recordUrl, dependencies, changed))}>
      <Ionicons name="recording-outline" size={18} color={color.ink} />
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel="Call Berry" disabled={disabled} style={[styles.round, disabled && styles.dim]} onPress={() => mediaSessions.open(server, changed => new CallClient(callUrl, dependencies, changed))}>
      <Ionicons name="call-outline" size={18} color={color.ink} />
    </Pressable>
  </View>
  return <MediaSessionRow face={session.client} phase={session.phase} muted={session.muted} seconds={seconds} onMute={muted => mediaSessions.mute(muted)} onStop={() => mediaSessions.close()} />
}
