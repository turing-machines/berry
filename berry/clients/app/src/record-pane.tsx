import { useEffect, useState } from "react"
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import type { WireDraft } from "../../../server/wire.ts"
import { FaultError } from "./api.ts"
import type { MachineHandle } from "./use-machine.ts"
import { color, font } from "./theme.ts"

/** The record pane resolves an address, reads its closure, and renders the
 * root record. Typed block parts open their target records. */
export const RecordPane = ({ machine, address, onOpenRecord }: { machine: MachineHandle; address: string; onOpenRecord: (address: string) => void }) => {
  const [root, setRoot] = useState<WireDraft>()
  const [errorMessage, setErrorMessage] = useState<string>()
  useEffect(() => {
    let stale = false
    setRoot(undefined)
    setErrorMessage(undefined)
    machine.api
      .closure(address)
      .then((records) => {
        if (stale) return
        const held = records[records.length - 1] // the closure ends at its root
        setRoot(held)
        setErrorMessage(held === undefined ? "closure response contains no root record" : undefined)
      })
      .catch((error: unknown) => {
        if (stale) return
        setRoot(undefined)
        setErrorMessage(error instanceof FaultError ? error.message : "closure_request_failed")
      })
    return () => {
      stale = true
    }
  }, [machine.api, address])

  if (errorMessage !== undefined) {
    return (
      <View style={styles.empty}>
        <Text style={styles.errorText}>{errorMessage}</Text>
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
      <Text style={styles.authority}>provenance records admission, not a truth verdict</Text>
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
            <Pressable key={at} accessibilityRole="link" onPress={() => onOpenRecord(part.block)}>
              <Text style={styles.addressLink}>[{part.block.replace("sha256:", "").slice(0, 12)}]</Text>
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
  errorText: { fontSize: 12, color: color.inkMuted, textAlign: "center" },
  caption: { fontSize: 11, fontWeight: "600", color: color.inkSection, textTransform: "uppercase", letterSpacing: 0.5 },
  authority: { fontSize: 10, color: color.inkMuted },
  body: { fontSize: 13, color: color.ink, lineHeight: 19 },
  json: { fontSize: 12, fontFamily: font.mono, color: color.inkSecondary },
  addressLink: { fontSize: 13, fontFamily: font.mono, color: color.accent },
})
