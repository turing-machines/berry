import { Ionicons } from "@expo/vector-icons"
import { useRef, useState } from "react"
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native"
import { activitySteps, timeLabel, type ActivityCall } from "./feed-rows.ts"
import { color, font, themedStyles } from "./theme"
import type { MachineHandle } from "./use-machine.ts"

const ARGS_LIMIT = 220

/** One call as a log line: the tool, its argument in a line, and what came back, unfolded on a tap. */
const CallLine = ({ call }: Readonly<{ call: ActivityCall }>) => {
  const [open, setOpen] = useState(false)
  const args = JSON.stringify(call.args)
  const shortArgs = args.length > ARGS_LIMIT ? `${args.slice(0, ARGS_LIMIT)}…` : args
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${open ? "Hide" : "Show"} ${call.tool} result`} onPress={() => setOpen(held => !held)} style={styles.call}>
      <View style={styles.callHead}>
        {call.state === "running" ? <ActivityIndicator size={12} color={color.accent} />
          : <Ionicons name={call.state === "returned" ? "checkmark-circle" : call.state === "failed" ? "close-circle" : "remove-circle-outline"} size={14}
            color={call.state === "returned" ? color.okDot : call.state === "failed" ? color.danger : color.inkFaint} />}
        <Text style={styles.tool}>{call.tool}</Text>
        <Text style={styles.state}>{call.state}</Text>
      </View>
      <Text numberOfLines={open ? undefined : 2} selectable style={styles.args}>{shortArgs}</Text>
      {open && call.result !== undefined && <Text selectable style={styles.result}>{call.result}</Text>}
    </Pressable>
  )
}

/** What the feed keeps out of sight, as a log for whoever opens it: each step of the machine's work with the
 * calls it made and their outcomes, a rule between steps, following the newest. */
export const ActivityPane = ({ machine }: Readonly<{ machine: MachineHandle }>) => {
  const steps = activitySteps(machine.conversation?.messages ?? [], machine.busy)
  const scroll = useRef<ScrollView>(null)
  return (
    <ScrollView ref={scroll} style={styles.scroll} contentContainerStyle={styles.body} onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
      {steps.length === 0 && <Text style={styles.empty}>{machine.busy ? "Berry is thinking…" : "Nothing is running. Berry's tool calls appear here as it works."}</Text>}
      {steps.map((step, index) => (
        <View key={step.id} style={styles.step}>
          <View style={styles.separator} accessibilityRole="header">
            <View style={styles.rule} />
            <Text style={styles.stepLabel}>{`Step ${index + 1}${step.time === undefined ? "" : ` · ${timeLabel(step.time)}`}`}</Text>
            <View style={styles.rule} />
          </View>
          {step.words !== undefined && <Text selectable style={styles.words}>{step.words}</Text>}
          {step.calls.map(call => <CallLine key={call.id} call={call} />)}
        </View>
      ))}
      {machine.busy && steps.length > 0 && steps.at(-1)!.calls.every(call => call.state !== "running") && <Text style={styles.empty}>Thinking…</Text>}
    </ScrollView>
  )
}

const styles = themedStyles(() => ({
  scroll: { flex: 1 },
  body: { paddingHorizontal: 12, paddingVertical: 10, gap: 6, paddingBottom: 30 },
  empty: { color: color.inkMuted, fontSize: 12, paddingVertical: 8 },
  step: { gap: 6 },
  separator: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 6 },
  rule: { flex: 1, height: 1, backgroundColor: color.border },
  stepLabel: { color: color.inkSection, fontSize: 10, fontWeight: "700", letterSpacing: 0.6 },
  words: { color: color.inkSecondary, fontSize: 12, lineHeight: 17 },
  call: { gap: 3, paddingVertical: 4, paddingLeft: 8, borderLeftWidth: 2, borderLeftColor: color.border },
  callHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  tool: { flex: 1, color: color.ink, fontFamily: font.mono, fontSize: 11.5, fontWeight: "600" },
  state: { color: color.inkMuted, fontSize: 10 },
  args: { color: color.inkMuted, fontFamily: font.mono, fontSize: 10.5, lineHeight: 14 },
  result: { color: color.inkSecondary, fontFamily: font.mono, fontSize: 10.5, lineHeight: 14, paddingTop: 2 },
}))
