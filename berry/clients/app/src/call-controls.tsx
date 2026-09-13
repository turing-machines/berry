import { Ionicons } from "@expo/vector-icons"
import { useEffect, useRef, useState } from "react"
import { ActivityIndicator, Pressable, Text, View } from "react-native"
import { CallClient, type CallState } from "./call-client.ts"
import { callMedia } from "./call-media"
import { clientEnvironment } from "./client-environment"
import { color, themedStyles } from "./theme"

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
  return <View style={styles.wrap}>
    {state.error && <Text accessibilityRole="alert" style={styles.error}>{state.error}</Text>}
    <View style={styles.row}>
      {active && <>
        {state.phase === "connecting" ? <ActivityIndicator size="small" color={color.inkSecondary} /> : <View style={styles.dot} />}
        <Text style={styles.label}>{state.phase === "connecting" ? "Connecting…" : `Voice call · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={muted ? "Unmute microphone" : "Mute microphone"} onPress={() => { held.current?.mute(!muted); setMuted(!muted) }} style={styles.button}>
          <Ionicons name={muted ? "mic-off" : "mic"} size={19} color={color.ink} />
        </Pressable>
      </>}
      <Pressable accessibilityRole="button" accessibilityLabel={active ? "End call" : "Call Berry"} disabled={!active && disabled} style={[styles.button, { opacity: !active && disabled ? 0.4 : 1 }, active && styles.end]} onPress={() => {
        if (active) { held.current?.close(); held.current = undefined; return }
        setMuted(false)
        held.current = new CallClient(url, { socket: url => clientEnvironment.socket(url), media: callMedia }, setState)
      }}>
        <Ionicons name={active ? "call" : "call-outline"} size={20} color={active ? "#ffffff" : color.inkSecondary} />
        {!active && <Text style={styles.label}>Call</Text>}
      </Pressable>
    </View>
  </View>
}
const styles = themedStyles(() => ({
  wrap: { alignItems: "center", gap: 6, paddingTop: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  label: { fontSize: 12, color: color.inkSecondary },
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, minWidth: 40, minHeight: 38, borderRadius: 20, paddingHorizontal: 12 },
  end: { backgroundColor: "#d13c4a" },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: color.okDot },
  error: { color: color.noticeText, fontSize: 12, textAlign: "center", paddingHorizontal: 12 },
}))
