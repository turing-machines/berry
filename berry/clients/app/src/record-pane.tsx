import { useEffect, useState } from "react"
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import type { WireDraft } from "../../../server/wire.ts"
import type { MachineHandle } from "./use-machine.ts"
import { color, font } from "./theme.ts"

/**
 * THE RECORD PANE — a citation followed: the glass fetches the cited
 * record's closure (the endpoint resolves the model's own short
 * notation, so the pane takes exactly what the prose wrote) and shows
 * the ROOT record verbatim — its kind, its provenance, its parts. A
 * typed block part is itself a citation, tappable, so the reader walks
 * the graph the very way the model does: by reference, never by copy.
 */
export const RecordPane = ({ machine, address, onCite }: { machine: MachineHandle; address: string; onCite: (id: string) => void }) => {
  const [root, setRoot] = useState<WireDraft>()
  const [miss, setMiss] = useState<string>()
  useEffect(() => {
    let stale = false
    machine.api
      .closure(address)
      .then((records) => {
        if (stale) return
        const held = records[records.length - 1] // the closure ends at its root
        setRoot(held)
        setMiss(held === undefined ? "the closure came back empty" : undefined)
      })
      .catch(() => {
        if (stale) return
        setRoot(undefined)
        setMiss("no record answers this address — a short prefix may be ambiguous, or the record was pruned")
      })
    return () => {
      stale = true
    }
  }, [machine.api, address])

  if (miss !== undefined) {
    return (
      <View style={styles.empty}>
        <Text style={styles.missText}>{miss}</Text>
      </View>
    )
  }
  if (root === undefined) {
    return (
      <View style={styles.empty}>
        <ActivityIndicator color={color.accent} />
      </View>
    )
  }
  const body = root.body
  const caption =
    body.kind === "output" ? `output · ${body.completion.stop} · ${root.provenance}` : `${body.kind} · ${root.provenance}`
  const parts = body.kind === "output" ? body.completion.content : body.kind === "bytes" ? [] : body.content
  return (
    <ScrollView style={styles.pane} contentContainerStyle={styles.inner}>
      <Text style={styles.caption}>{caption}</Text>
      {body.kind === "bytes" ? (
        <Text style={styles.body}>
          {body.mediaType} · {body.size} bytes
        </Text>
      ) : (
        parts.map((part, at) =>
          part.kind === "text" ? (
            <Text key={at} style={styles.body}>
              {part.text}
            </Text>
          ) : part.kind === "json" ? (
            <Text key={at} style={styles.json}>
              {JSON.stringify(part.value, null, 1)}
            </Text>
          ) : (
            <Pressable key={at} accessibilityRole="link" onPress={() => onCite(part.block)}>
              <Text style={styles.cite}>[{part.block.replace("sha256:", "").slice(0, 12)}]</Text>
            </Pressable>
          ),
        )
      )}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  pane: { flex: 1 },
  inner: { paddingHorizontal: 14, paddingVertical: 10, gap: 6 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20 },
  missText: { fontSize: 12, color: color.inkMuted, textAlign: "center" },
  caption: { fontSize: 11, fontWeight: "600", color: color.inkSection, textTransform: "uppercase", letterSpacing: 0.5 },
  body: { fontSize: 13, color: color.ink, lineHeight: 19 },
  json: { fontSize: 12, fontFamily: font.mono, color: color.inkSecondary },
  cite: { fontSize: 13, fontFamily: font.mono, color: color.accent },
})
