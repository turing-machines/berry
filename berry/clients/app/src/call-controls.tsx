import { Ionicons } from "@expo/vector-icons"
import { useEffect, useRef, useState } from "react"
import { ActivityIndicator, Pressable, Text, View } from "react-native"
import { CallClient, type CallState } from "./call-client.ts"
import { callMedia } from "./call-media"
import { clientEnvironment } from "./client-environment"
import { color, themedStyles } from "./theme"

/** A call floats over the top of the feed: one round button to place it, then a compact panel
 * with the clock, the microphone and the hangup while it lasts. Only that hangup ends a call. */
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
  const error = state.error === undefined ? null : <Text accessibilityRole="alert" style={styles.error}>{state.error}</Text>
  if (!active) return <View style={[styles.dock, styles.dockIdle]} pointerEvents="box-none">
    <Pressable accessibilityRole="button" accessibilityLabel="Call Berry" disabled={disabled} style={[styles.fab, disabled && styles.dim]} onPress={() => {
      setMuted(false)
      held.current = new CallClient(url, { socket: url => clientEnvironment.socket(url), media: callMedia }, setState)
    }}>
      <Ionicons name="call-outline" size={19} color={color.ink} />
    </Pressable>
    {error}
  </View>
  return <View style={[styles.dock, styles.dockActive]} pointerEvents="box-none">
    <View style={styles.panel}>
      {state.phase === "connecting" ? <ActivityIndicator size="small" color={color.overlayMuted} /> : <View style={styles.live} />}
      <View style={styles.words}>
        <Text style={styles.title}>{state.phase === "connecting" ? "Calling…" : "Voice call"}</Text>
        {state.phase === "active" && <Text style={styles.clock}>{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}</Text>}
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={muted ? "Unmute microphone" : "Mute microphone"} onPress={() => { held.current?.mute(!muted); setMuted(!muted) }} style={[styles.round, muted && styles.mutedRound]}>
        <Ionicons name={muted ? "mic-off" : "mic"} size={17} color={color.overlayInk} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="End call" onPress={() => { held.current?.close(); held.current = undefined }} style={[styles.round, styles.end]}>
        <Ionicons name="call" size={17} color="#ffffff" style={{ transform: [{ rotate: "135deg" }] }} />
      </Pressable>
    </View>
    {error}
  </View>
}

const styles = themedStyles(() => ({
  dock: { position: "absolute", top: 10, left: 0, right: 0, paddingHorizontal: 16, gap: 6, pointerEvents: "box-none" },
  dockIdle: { alignItems: "flex-end" },
  dockActive: { alignItems: "center" },
  fab: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, boxShadow: `0 3px 10px ${color.shadowSoft}` },
  dim: { opacity: 0.4 },
  panel: { flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 14, paddingRight: 8, paddingVertical: 7, borderRadius: 24, backgroundColor: color.overlayBackdrop, boxShadow: `0 6px 18px ${color.shadow}` },
  live: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.okDot },
  words: { gap: 1, minWidth: 72 },
  title: { color: color.overlayInk, fontSize: 13, fontWeight: "600" },
  clock: { color: color.overlayMuted, fontSize: 12, fontVariant: ["tabular-nums"] },
  round: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(255,255,255,0.12)" },
  mutedRound: { backgroundColor: "rgba(255,255,255,0.3)" },
  end: { backgroundColor: "#d13c4a" },
  error: { color: color.noticeText, fontSize: 12, textAlign: "center", backgroundColor: color.noticeBg, borderWidth: 1, borderColor: color.noticeEdge, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6 },
}))
