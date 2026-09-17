import { Ionicons } from "@expo/vector-icons"
import { useEffect, useState, useSyncExternalStore } from "react"
import { ActivityIndicator, Pressable, Text, View } from "react-native"
import { CallClient } from "./call-client.ts"
import { RecordingClient } from "./recording-client.ts"
import { mediaSessions } from "./media-session-store.ts"
import { callMedia } from "./call-media"
import { clientEnvironment } from "./client-environment"
import { color, themedStyles } from "./theme"

/** The microphone lives in the chat header the way a messenger keeps it: one round button to place a call, one to
 * start a recording, and while either lasts its clock, the microphone and the stop in the same row. The session
 * itself is the app's, not this row's: the row may leave with its screen and come back to the session still going;
 * only the stop ends it. */
export function MediaControls({ callUrl, recordUrl, disabled }: Readonly<{ callUrl: string; recordUrl: string; disabled: boolean }>) {
  const { session, error } = useSyncExternalStore(mediaSessions.subscribe, mediaSessions.snapshot)
  const [seconds, setSeconds] = useState(0)
  const began = session?.began
  useEffect(() => {
    if (began === undefined) { setSeconds(0); return }
    const tick = (): void => setSeconds(Math.floor((Date.now() - began) / 1000))
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [began])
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
  const { client, phase, muted } = session
  const recording = client.kind === "recording"
  const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
  return <View style={styles.row}>
    <View style={styles.live}>
      {phase === "connecting" ? <ActivityIndicator size="small" color={color.inkSecondary} /> : <View style={[styles.dot, recording && styles.recDot]} />}
      <Text style={styles.title}>{phase === "connecting" ? client.connectingWords : `${client.title} · ${elapsed}`}</Text>
    </View>
    <Pressable accessibilityRole="button" accessibilityLabel={muted ? "Unmute microphone" : "Mute microphone"} onPress={() => mediaSessions.mute(!muted)} style={[styles.round, muted && styles.mutedRound]}>
      <Ionicons name={muted ? "mic-off" : "mic"} size={17} color={color.ink} />
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel={client.stopLabel} onPress={() => mediaSessions.close()} style={[styles.round, styles.end]}>
      {recording ? <Ionicons name="stop" size={16} color="#ffffff" /> : <Ionicons name="call" size={17} color="#ffffff" style={{ transform: [{ rotate: "135deg" }] }} />}
    </Pressable>
  </View>
}

const styles = themedStyles(() => ({
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  round: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: color.fill },
  dim: { opacity: 0.4 },
  mutedRound: { backgroundColor: color.border },
  end: { backgroundColor: "#d13c4a" },
  live: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 10, height: 36, borderRadius: 18, backgroundColor: color.fill },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.okDot },
  recDot: { backgroundColor: "#d13c4a" },
  title: { color: color.ink, fontSize: 12, fontWeight: "600", fontVariant: ["tabular-nums"] },
  error: { maxWidth: 220, color: color.noticeText, fontSize: 11 },
}))
