import { Ionicons } from "@expo/vector-icons"
import { useState } from "react"
import { ActivityIndicator, Pressable, Text, View } from "react-native"
import { callState, type ToolCall, type ToolResult } from "./feed-rows.ts"
import { color, font, themedStyles } from "./theme"

function CallDetail({ call, result, busy }: { call: ToolCall; result: ToolResult | undefined; busy: boolean }) {
  const [open, setOpen] = useState(false)
  const state = callState(call, result, busy)
  return <View style={styles.detail}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${open ? "Hide" : "Show"} ${call.tool}`} accessibilityState={{ expanded: open }} onPress={() => setOpen(value => !value)} style={styles.heading}>
      <Ionicons name={open ? "chevron-down" : "chevron-forward"} size={12} color={color.inkMuted} />
      <Text style={styles.name}>{call.tool}</Text>
      {state !== "returned" && <Text style={state === "failed" ? styles.failed : styles.status}>{state}</Text>}
    </Pressable>
    {open && <CallBody call={call} result={result} />}
  </View>
}

function CallBody({ call, result }: { call: ToolCall; result: ToolResult | undefined }) {
  const returned = result ? [result.address, ...result.content.map(part => part.text ?? (part.kind === "data" ? `${part.mediaType} ${part.address}` : ""))] : []
  return <Text selectable style={styles.body}>{[JSON.stringify(call.args, null, 2), ...returned].join("\n→ ")}</Text>
}

/** One stable disclosure grows as adjacent calls land, including across model turns. */
export function ToolActivity({ calls, results, busy }: Readonly<{ calls: readonly ToolCall[]; results: ReadonlyMap<string, ToolResult>; busy: boolean }>) {
  const [open, setOpen] = useState(false)
  const names = new Map<string, number>()
  const states = calls.map(call => { names.set(call.tool, (names.get(call.tool) ?? 0) + 1); return callState(call, results.get(call.id), busy) })
  const running = states.filter(state => state === "running").length
  const failed = states.filter(state => state === "failed").length
  const incomplete = states.filter(state => state === "incomplete").length
  const summary = [...names].map(([name, count]) => count === 1 ? name : `${name} ×${count}`).join(" · ")
  const label = calls.length === 1 ? calls[0]!.tool : `${calls.length} tool calls`
  return <View style={styles.group}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${open ? "Hide" : "Show"} ${label}`} accessibilityState={{ expanded: open }} onPress={() => setOpen(value => !value)} style={styles.heading}>
      {running ? <ActivityIndicator size={12} color={color.inkMuted} /> : <Ionicons name={open ? "chevron-down" : "chevron-forward"} size={12} color={color.inkMuted} />}
      {calls.length > 1 && <Text style={styles.count}>{calls.length} calls</Text>}
      <Text numberOfLines={1} style={styles.name}>{summary}</Text>
      {running > 0 && <Text style={styles.status}>{running} running</Text>}
      {failed > 0 && <Text style={styles.failed}>{failed} failed</Text>}
      {incomplete > 0 && <Text style={styles.status}>{incomplete} incomplete</Text>}
    </Pressable>
    {open && (calls.length === 1 ? <CallBody call={calls[0]!} result={results.get(calls[0]!.id)} />
      : <View style={styles.details}>{calls.map(call => <CallDetail key={call.id} call={call} result={results.get(call.id)} busy={busy} />)}</View>)}
  </View>
}

const styles = themedStyles(() => ({
  group: { alignSelf: "stretch", borderLeftWidth: 2, borderLeftColor: color.border, paddingLeft: 10 },
  heading: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 28 },
  count: { color: color.inkMuted, fontSize: 11 },
  name: { flex: 1, minWidth: 0, color: color.inkMuted, fontFamily: font.mono, fontSize: 11 },
  status: { color: color.inkMuted, fontSize: 10 },
  failed: { color: color.danger, fontSize: 10 },
  details: { paddingLeft: 8, gap: 4 },
  detail: { gap: 4 },
  body: { color: color.inkSecondary, fontFamily: font.mono, fontSize: 11, lineHeight: 16, paddingLeft: 18, paddingVertical: 6 },
}))
