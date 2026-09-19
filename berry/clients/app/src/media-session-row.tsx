import { Ionicons } from "@expo/vector-icons"
import { useEffect, useState } from "react"
import { ActivityIndicator, Pressable, Text, View, useWindowDimensions } from "react-native"
import { color, themedStyles } from "./theme"

/** What a session says of itself for the row: its kind and the words of its pill, its setup and its stop. */
export type MediaSessionFace = Readonly<{ kind: "call" | "recording"; title: string; connectingWords: string; stopLabel: string }>

/** Seconds since the session became active, ticking once a second; none while it is set up. */
export const useElapsedSeconds = (began: number | undefined): number => {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (began === undefined) { setSeconds(0); return }
    const tick = (): void => setSeconds(Math.floor((Date.now() - began) / 1000))
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [began])
  return seconds
}

/** The one row a media session shows wherever it shows, in the chat header and in the desktop's floating bar: the
 * live pill with its clock, the microphone and the stop; with `onOpen`, a Berry button that brings the app back, and
 * with `onSpeaker`, on a phone, the choice between the loudspeaker and the earpiece. */
export function MediaSessionRow({ face, phase, muted, seconds, onMute, onStop, onOpen, speaker, onSpeaker }: Readonly<{
  face: MediaSessionFace
  phase: "connecting" | "active"
  muted: boolean
  seconds: number
  onMute(muted: boolean): void
  onStop(): void
  onOpen?(): void
  speaker?: boolean
  onSpeaker?(speaker: boolean): void
}>) {
  const recording = face.kind === "recording"
  // A phone's header holds Berry's pill, this row and the menu in one line: there the live pill says the clock alone,
  // since three round buttons beside the whole title pushed the menu off the screen (Pixel 9, 2026-09-19).
  const narrow = useWindowDimensions().width < 480
  const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
  return <View style={styles.row}>
    {onOpen !== undefined && <Pressable accessibilityRole="button" accessibilityLabel="Open Berry" onPress={onOpen} style={[styles.round, styles.berry]}>
      <Text style={styles.berryText}>B</Text>
    </Pressable>}
    <View style={styles.live}>
      {phase === "connecting" ? <ActivityIndicator size="small" color={color.inkSecondary} /> : <View style={[styles.dot, recording && styles.recDot]} />}
      <Text style={styles.title} accessibilityLabel={`${face.title}, ${elapsed}`}>{phase === "connecting" ? face.connectingWords : narrow ? elapsed : `${face.title} · ${elapsed}`}</Text>
    </View>
    {onSpeaker !== undefined && !recording && <Pressable accessibilityRole="button" accessibilityLabel={speaker ? "Use the earpiece" : "Use the loudspeaker"} accessibilityState={{ selected: speaker === true }}
      onPress={() => onSpeaker(!speaker)} style={[styles.round, !speaker && styles.mutedRound]}>
      <Ionicons name={speaker ? "volume-high" : "ear-outline"} size={17} color={color.ink} />
    </Pressable>}
    <Pressable accessibilityRole="button" accessibilityLabel={muted ? "Unmute microphone" : "Mute microphone"} onPress={() => onMute(!muted)} style={[styles.round, muted && styles.mutedRound]}>
      <Ionicons name={muted ? "mic-off" : "mic"} size={17} color={color.ink} />
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel={face.stopLabel} onPress={onStop} style={[styles.round, styles.end]}>
      {recording ? <Ionicons name="stop" size={16} color="#ffffff" /> : <Ionicons name="call" size={17} color="#ffffff" style={{ transform: [{ rotate: "135deg" }] }} />}
    </Pressable>
  </View>
}

export const styles = themedStyles(() => ({
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  round: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: color.fill },
  dim: { opacity: 0.4 },
  mutedRound: { backgroundColor: color.border },
  end: { backgroundColor: "#d13c4a" },
  berry: { backgroundColor: color.accent },
  berryText: { color: "#ffffff", fontSize: 15, fontWeight: "700" },
  live: { flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 10, height: 36, borderRadius: 18, backgroundColor: color.fill },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.okDot },
  recDot: { backgroundColor: "#d13c4a" },
  title: { color: color.ink, fontSize: 12, fontWeight: "600", fontVariant: ["tabular-nums"] },
  error: { maxWidth: 220, color: color.noticeText, fontSize: 11 },
}))
