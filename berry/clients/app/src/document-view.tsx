import { useEffect, useState } from "react"
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import type { Reading } from "./reading.ts"
import { color, font } from "./theme.ts"

const READ_CAP = 2 * 1024 * 1024

type Fetched =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "text"; text: string; capped: boolean }>
  | Readonly<{ kind: "failed"; note: string }>

const Source = ({ text }: { text: string }) => {
  const lines = text.split("\n")
  const gutter = lines.map((_line, at) => String(at + 1)).join("\n")
  return (
    <ScrollView horizontal style={styles.sourceScroll} contentContainerStyle={styles.sourceRow}>
      <Text selectable style={styles.gutter}>{gutter}</Text>
      <Text selectable style={styles.code}>{text}</Text>
    </ScrollView>
  )
}

/** A bounded source instrument over immutable Payload bytes. */
export const DocumentView = ({ uri, name, reading, size }: { uri: string; name: string; reading: Reading; size?: number }) => {
  const [fetched, setFetched] = useState<Fetched>({ kind: "loading" })
  const [raw, setRaw] = useState(false)

  useEffect(() => {
    let alive = true
    setFetched({ kind: "loading" })
    setRaw(false)
    const capped = size === undefined || size > READ_CAP
    void fetch(uri, capped ? { headers: { range: `bytes=0-${READ_CAP - 1}` } } : undefined)
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status))
        const text = await response.text()
        if (alive) setFetched({ kind: "text", text, capped: size !== undefined ? size > READ_CAP : response.status === 206 })
      })
      .catch((cause: unknown) => {
        if (alive) setFetched({ kind: "failed", note: cause instanceof Error ? cause.message : String(cause) })
      })
    return () => { alive = false }
  }, [size, uri])

  if (Platform.OS !== "web") return null
  if (fetched.kind === "loading") return <View style={styles.center}><ActivityIndicator color={color.accent} /></View>
  if (fetched.kind === "failed") return <View style={styles.center}><Text style={styles.note}>{`Could not read ${name} · ${fetched.note}`}</Text></View>
  const source = reading !== "text" && (reading !== "markdown" || raw)
  return (
    <View style={styles.fill}>
      {reading === "markdown" && (
        <View style={styles.bar}>
          <Pressable style={[styles.mode, !raw && styles.modeOn]} onPress={() => setRaw(false)}><Text style={styles.modeText}>Document</Text></Pressable>
          <Pressable style={[styles.mode, raw && styles.modeOn]} onPress={() => setRaw(true)}><Text style={styles.modeText}>Source</Text></Pressable>
        </View>
      )}
      {source ? <Source text={fetched.text} /> : (
        <ScrollView style={styles.fill} contentContainerStyle={styles.page}>
          <Text selectable style={styles.prose}>{fetched.text}</Text>
        </ScrollView>
      )}
      {fetched.capped && <Text style={styles.cap}>Showing the first 2 MB · Open downloads the complete file</Text>}
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0, alignSelf: "stretch", backgroundColor: color.surface },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20, backgroundColor: color.surface },
  note: { color: color.inkMuted, fontSize: 12, textAlign: "center" },
  bar: { flexDirection: "row", justifyContent: "flex-end", gap: 2, padding: 8, backgroundColor: color.fill },
  mode: { borderRadius: 7, paddingHorizontal: 10, paddingVertical: 4 },
  modeOn: { backgroundColor: color.surface },
  modeText: { color: color.inkSecondary, fontSize: 12 },
  page: { width: "100%", maxWidth: 760, alignSelf: "center", padding: 20 },
  prose: { color: color.ink, fontSize: 15, lineHeight: 23 },
  sourceScroll: { flex: 1, minHeight: 0 },
  sourceRow: { minWidth: "100%", padding: 16, alignItems: "flex-start" },
  gutter: { flexShrink: 0, fontFamily: font.mono, fontSize: 12, lineHeight: 19, textAlign: "right", color: color.inkFaint, paddingRight: 14, userSelect: "none" },
  code: { flexShrink: 0, fontFamily: font.mono, fontSize: 12, lineHeight: 19, color: color.ink },
  cap: { color: color.inkMuted, textAlign: "center", fontSize: 11, paddingVertical: 6, paddingHorizontal: 12 },
})
