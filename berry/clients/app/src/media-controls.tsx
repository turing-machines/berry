import { Ionicons } from "@expo/vector-icons"
import { useEffect, useRef, useState } from "react"
import { ActivityIndicator, Pressable, Text, View } from "react-native"
import { CallClient } from "./call-client.ts"
import { RecordingClient } from "./recording-client.ts"
import type { MediaSessionClient, MediaSessionState } from "./media-session-client.ts"
import { callMedia } from "./call-media"
import { clientEnvironment } from "./client-environment"
import { color, themedStyles } from "./theme"

/** The microphone lives in the chat header the way a messenger keeps it: one round button to place a call, one to
 * start a recording, and while either lasts its clock, the microphone and the stop in the same row. Which session
 * it is, the client held says; only that stop ends it. */
export function MediaControls({ callUrl, recordUrl, disabled }: Readonly<{ callUrl: string; recordUrl: string; disabled: boolean }>) {
  const held = useRef<MediaSessionClient | undefined>(undefined)
  const [state, setState] = useState<MediaSessionState>({ phase: "ended" })
  const [muted, setMuted] = useState(false)
  const [seconds, setSeconds] = useState(0)
  useEffect(() => () => { held.current?.close(); held.current = undefined }, [callUrl, recordUrl])
  useEffect(() => {
    if (state.phase !== "active") { setSeconds(0); return }
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [state.phase])
  const dependencies = { socket: (url: string) => clientEnvironment.socket(url), media: callMedia }
  const open = (client: MediaSessionClient): void => { setMuted(false); held.current = client }
  const client = held.current
  if (state.phase === "ended" || client === undefined) return <View style={styles.row}>
    {state.error !== undefined && <Text accessibilityRole="alert" numberOfLines={1} style={styles.error}>{state.error}</Text>}
    <Pressable accessibilityRole="button" accessibilityLabel="Record" disabled={disabled} style={[styles.round, disabled && styles.dim]} onPress={() => open(new RecordingClient(recordUrl, dependencies, setState))}>
      <Ionicons name="recording-outline" size={18} color={color.ink} />
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel="Call Berry" disabled={disabled} style={[styles.round, disabled && styles.dim]} onPress={() => open(new CallClient(callUrl, dependencies, setState))}>
      <Ionicons name="call-outline" size={18} color={color.ink} />
    </Pressable>
  </View>
  const recording = client.kind === "recording"
  const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
  return <View style={styles.row}>
    <View style={styles.live}>
      {state.phase === "connecting" ? <ActivityIndicator size="small" color={color.inkSecondary} /> : <View style={[styles.dot, recording && styles.recDot]} />}
      <Text style={styles.title}>{state.phase === "connecting" ? client.connectingWords : `${client.title} · ${elapsed}`}</Text>
    </View>
    <Pressable accessibilityRole="button" accessibilityLabel={muted ? "Unmute microphone" : "Mute microphone"} onPress={() => { client.mute(!muted); setMuted(!muted) }} style={[styles.round, muted && styles.mutedRound]}>
      <Ionicons name={muted ? "mic-off" : "mic"} size={17} color={color.ink} />
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel={client.stopLabel} onPress={() => { client.close(); held.current = undefined }} style={[styles.round, styles.end]}>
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
