import { Ionicons } from "@expo/vector-icons"
import { useRef, useState } from "react"
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native"
import { DaySeparator } from "./day-separator.tsx"
import { activityLines, type ActivityLine } from "./feed-rows.ts"
import { color, themedStyles } from "./theme"
import type { MachineHandle } from "./use-machine.ts"

const Glyph = ({ state }: Readonly<{ state: Extract<ActivityLine, { kind: "call" }>["state"] }>) => {
  if (state === "running") return <ActivityIndicator size={12} color={color.accent} />
  if (state === "returned") return <Ionicons name="checkmark-circle" size={15} color={color.okDot} />
  if (state === "failed") return <Ionicons name="close-circle" size={15} color={color.danger} />
  return <Ionicons name="remove-circle-outline" size={15} color={color.inkFaint} />
}

/** One thing Berry did, in words; what came of it unfolds on a tap, and a failure says so at once. */
const Line = ({ line }: Readonly<{ line: Extract<ActivityLine, { kind: "call" }> }>) => {
  const [open, setOpen] = useState(false)
  const shown = line.detail !== undefined && (open || line.state === "failed")
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={line.text} disabled={line.detail === undefined} onPress={() => setOpen(held => !held)} style={styles.line}>
      <View style={styles.glyph}><Glyph state={line.state} /></View>
      <View style={styles.words}>
        <Text style={styles.text}>{line.text}</Text>
        {shown && <Text style={[styles.detail, line.state === "failed" && styles.failure]}>{line.detail}</Text>}
      </View>
    </Pressable>
  )
}

/** What Berry does for the person, as a list a person can read: one line per thing done, under the day it happened,
 * following the newest. The fields and receipts stay in the machine details. */
export const ActivityPane = ({ machine }: Readonly<{ machine: MachineHandle }>) => {
  const lines = activityLines(machine.conversation?.messages ?? [], machine.busy)
  const scroll = useRef<ScrollView>(null)
  const thinking = machine.busy && !lines.some(line => line.kind === "call" && line.state === "running")
  return (
    <ScrollView ref={scroll} style={styles.scroll} contentContainerStyle={styles.body} onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
      {lines.length === 0 && !thinking && <Text style={styles.empty}>Nothing yet. What Berry does for you appears here as it works.</Text>}
      {lines.map(line => line.kind === "day" ? <DaySeparator key={line.id} label={line.label} /> : line.kind === "note" ? <Text key={line.id} style={styles.note}>{line.text}</Text> : <Line key={line.id} line={line} />)}
      {thinking && <Text style={styles.empty}>Thinking…</Text>}
    </ScrollView>
  )
}

const styles = themedStyles(() => ({
  scroll: { flex: 1 },
  body: { paddingHorizontal: 14, paddingVertical: 8, paddingBottom: 30 },
  empty: { color: color.inkMuted, fontSize: 13, paddingVertical: 10 },
  note: { color: color.ink, fontSize: 13.5, lineHeight: 19, paddingTop: 10, paddingBottom: 2 },
  line: { flexDirection: "row", alignItems: "flex-start", gap: 10, paddingVertical: 5, paddingLeft: 4 },
  glyph: { width: 18, height: 20, alignItems: "center", justifyContent: "center" },
  words: { flex: 1, minWidth: 0, gap: 2 },
  text: { color: color.inkSecondary, fontSize: 13, lineHeight: 18 },
  detail: { color: color.inkMuted, fontSize: 12, lineHeight: 17 },
  failure: { color: color.danger },
}))
