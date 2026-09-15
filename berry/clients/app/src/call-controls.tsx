import { Ionicons } from "@expo/vector-icons"
import { useEffect, useRef, useState } from "react"
import { ActivityIndicator, Pressable, Text, View } from "react-native"
import { CallClient, type CallState } from "./call-client.ts"
import { callMedia } from "./call-media"
import { clientEnvironment } from "./client-environment"
import { color, themedStyles } from "./theme"

/** The call lives in the chat header the way a messenger keeps it: one round button to place it, and while
 * it lasts the clock, the microphone and the hangup in the same row. Only that hangup ends a call. */
export function CallControls({ url, disabled }: Readonly<{ url: string; disabled: boolean }>) {
  const held = useRef<CallClient | undefined>(undefined)
  const [state, setState] = useState<CallState>({ phase: "ended" })
  const [muted, setMuted] = useState(false)
  const [seconds, setSeconds] = useState(0)
  useEffect(() => () => { held.current?.close(); held.current = undefined }, [url])
  useEffect(() => {
    if (state.phase !== "active") { setSeconds(0); return }
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [state.phase])
  const active = state.phase !== "ended"
  if (!active) return <View style={styles.row}>
    {state.error !== undefined && <Text accessibilityRole="alert" numberOfLines={1} style={styles.error}>{state.error}</Text>}
    <Pressable accessibilityRole="button" accessibilityLabel="Call Berry" disabled={disabled} style={[styles.round, disabled && styles.dim]} onPress={() => {
      setMuted(false)
      held.current = new CallClient(url, { socket: url => clientEnvironment.socket(url), media: callMedia }, setState)
    }}>
      <Ionicons name="call-outline" size={18} color={color.ink} />
    </Pressable>
  </View>
  return <View style={styles.row}>
    <View style={styles.live}>
      {state.phase === "connecting" ? <ActivityIndicator size="small" color={color.inkSecondary} /> : <View style={styles.dot} />}
      <Text style={styles.title}>{state.phase === "connecting" ? "Calling…" : `Voice call · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}</Text>
    </View>
    <Pressable accessibilityRole="button" accessibilityLabel={muted ? "Unmute microphone" : "Mute microphone"} onPress={() => { held.current?.mute(!muted); setMuted(!muted) }} style={[styles.round, muted && styles.mutedRound]}>
      <Ionicons name={muted ? "mic-off" : "mic"} size={17} color={color.ink} />
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel="End call" onPress={() => { held.current?.close(); held.current = undefined }} style={[styles.round, styles.end]}>
      <Ionicons name="call" size={17} color="#ffffff" style={{ transform: [{ rotate: "135deg" }] }} />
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
  title: { color: color.ink, fontSize: 12, fontWeight: "600", fontVariant: ["tabular-nums"] },
  error: { maxWidth: 220, color: color.noticeText, fontSize: 11 },
}))
