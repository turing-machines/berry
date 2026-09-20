import { Ionicons } from "@expo/vector-icons"
import { useState } from "react"
import { ActivityIndicator, Pressable, Text, View } from "react-native"
import type { ActivityLine as Line } from "./feed-rows.ts"
import { color, themedStyles } from "./theme"

const Glyph = ({ state }: Readonly<{ state: Extract<Line, { kind: "call" }>["state"] }>) => {
  if (state === "running") return <ActivityIndicator size={12} color={color.accent} />
  if (state === "returned") return <Ionicons name="checkmark-circle" size={15} color={color.okDot} />
  if (state === "failed") return <Ionicons name="close-circle" size={15} color={color.danger} />
  return <Ionicons name="remove-circle-outline" size={15} color={color.inkFaint} />
}

/** Expansion belongs to the person's view, never a changing tool status. */
export const ActivityCall = ({ line, expanded }: Readonly<{ line: Extract<Line, { kind: "call" }>; expanded?: Set<string> | undefined }>) => {
  const [open, setOpen] = useState(expanded?.has(line.id) ?? false)
  const shown = line.detail !== undefined && open
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={line.text} aria-expanded={shown} disabled={line.detail === undefined} onPress={() => {
      if (open) expanded?.delete(line.id); else expanded?.add(line.id)
      setOpen(!open)
    }} style={styles.line}>
      <View style={styles.glyph}><Glyph state={line.state} /></View>
      <View style={styles.words}>
        <Text style={styles.text}>{line.text}</Text>
        {shown && <Text style={[styles.detail, line.state === "failed" && styles.failure]}>{line.detail}</Text>}
      </View>
    </Pressable>
  )
}

/** The step's own note, in the session's words, between the things it did. */
export const ActivityNote = ({ text }: Readonly<{ text: string }>) => <Text style={styles.note}>{text}</Text>

const styles = themedStyles(() => ({
  note: { color: color.inkSecondary, fontSize: 13.5, lineHeight: 19, paddingTop: 6, paddingBottom: 2, paddingHorizontal: 4 },
  line: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 3, paddingLeft: 4 },
  glyph: { width: 18, height: 20, alignItems: "center", justifyContent: "center" },
  words: { flex: 1, minWidth: 0, gap: 2 },
  text: { color: color.inkSecondary, fontSize: 13, lineHeight: 18 },
  detail: { color: color.inkMuted, fontSize: 12, lineHeight: 17 },
  failure: { color: color.danger },
}))
