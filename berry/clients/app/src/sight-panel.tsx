import { useEffect, useState } from "react"
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from "react-native"
import type { SightPage, WireContent } from "../../../server/wire.ts"
import type { MachineHandle } from "./use-machine.ts"
import { FaultError } from "./api.ts"
import { spell } from "./address.ts"
import { color, font } from "./theme.ts"

/**
 * THE SIGHT PANEL — the debugger's memory view for a context: what it
 * sees when it next runs, fetched from the one compiler (§12.3) and
 * rendered verbatim — never derived here, because a glass approximation
 * would be a second truth. The panel re-reads when memory moves (the
 * page's tip is the signal), so the sight stays as live as the table.
 */

/** A message content's plain reading: text speaks, json writes itself,
 * a block part writes its address — the compiled vocabulary, verbatim. */
const textOfContent = (content: WireContent): string =>
  content.map((part) => (part.kind === "text" || part.kind === "quote" ? part.text : part.kind === "json" ? JSON.stringify(part.value, null, 1) : part.block)).join("\n")

export const SightPanel = ({ machine, process }: { machine: MachineHandle; process?: string }) => {
  const [sight, setSight] = useState<SightPage>()
  const [miss, setMiss] = useState<string>()
  const tip = machine.page?.tip
  useEffect(() => {
    let stale = false
    machine.api
      .sight(process)
      .then((held) => {
        if (stale) return
        setSight(held)
        setMiss(undefined)
      })
      .catch((error: unknown) => {
        if (stale) return
        setSight(undefined)
        setMiss(error instanceof FaultError ? error.message : String(error))
      })
    return () => {
      stale = true
    }
  }, [machine.api, process, tip])

  if (miss !== undefined) {
    return (
      <View style={styles.empty}>
        <Text style={styles.missText}>{process === undefined ? miss : "this process no longer stands — a switch consumed it, or the mail moved it to a successor"}</Text>
      </View>
    )
  }
  if (sight === undefined) {
    return (
      <View style={styles.empty}>
        <ActivityIndicator color={color.accent} />
      </View>
    )
  }
  const messages = sight.messages
  return (
    <ScrollView style={styles.pane} contentContainerStyle={styles.inner}>
      <Text style={styles.caption}>system · {spell(sight.system.address)}</Text>
      <Text style={styles.body}>{textOfContent(sight.system.content)}</Text>
      <Text style={[styles.caption, styles.later]}>
        window · {messages.length} message{messages.length === 1 ? "" : "s"}
        {sight.tools === undefined ? "" : ` · tools ${sight.tools.join(" ")}`}
      </Text>
      {messages.map((message, at) => (
        <View key={at} style={styles.message}>
          <Text style={styles.role}>{spell(message.address)} · {message.role}</Text>
          <Text style={styles.body}>{textOfContent(message.content)}</Text>
        </View>
      ))}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  pane: { flex: 1 },
  inner: { paddingHorizontal: 14, paddingVertical: 10, gap: 4 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20 },
  missText: { fontSize: 12, color: color.inkMuted, textAlign: "center" },
  caption: { fontSize: 11, fontWeight: "600", color: color.inkSection, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 2 },
  later: { marginTop: 10 },
  message: { borderLeftWidth: 2, borderLeftColor: color.border, paddingLeft: 8, marginBottom: 6, gap: 2 },
  role: { fontSize: 11, color: color.inkSecondary },
  body: { fontSize: 12, fontFamily: font.mono, color: color.ink },
})
