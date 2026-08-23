import { useEffect, useState } from "react"
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from "react-native"
import type { WireDraft } from "../../../server/wire.ts"
import { piecesOf } from "./address.ts"
import { AddressLink, Pieces } from "./address-link.tsx"
import { FaultError } from "./api.ts"
import type { MachineHandle } from "./use-machine.ts"
import { color, font } from "./theme.ts"

/** The record pane resolves an address, reads its closure, and renders the
 * root record — a page of the tape the reader walks like a wiki: every
 * address the record writes (in its words, inside its json) is a link
 * where it stands, resolved against the record's own typed edges (the
 * designation law: a written address rides the record as a block part);
 * the edges no words name — a pair's pointer, a tree's children when the
 * json spells them raw — stand under the text as links of their own. The
 * dock's history walks back and forward over the pages. */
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
  // the record's typed edges: the targets its notations may point at
  const edges = [...new Set(parts.flatMap((part) => (part.kind === "block" ? [part.block] : [])))]
  const cited = new Set<string>()
  const rendered = parts.flatMap((part, at) => {
    if (part.kind === "block") return []
    const text = part.kind === "text" ? part.text : JSON.stringify(part.value, null, 1)
    const pieces = piecesOf(text, edges)
    for (const piece of pieces) if (piece.kind === "address") cited.add(piece.address)
    return [
      <Text key={at} style={part.kind === "text" ? styles.body : styles.json}>
        <Pieces pieces={pieces} onOpen={onOpenRecord} />
      </Text>,
    ]
  })
  const uncited = edges.filter((edge) => !cited.has(edge))
  return (
    <ScrollView style={styles.pane} contentContainerStyle={styles.inner}>
      <Text style={styles.caption}>{caption}</Text>
      <Text style={styles.authority}>provenance records admission, not a truth verdict</Text>
      {body.kind === "bytes" ? (
        <Text style={styles.body}>
          {body.mediaType} · {body.size} bytes
        </Text>
      ) : (
        rendered
      )}
      {uncited.length === 0 ? null : (
        <View style={styles.edges}>
          {uncited.map((edge) => (
            <Text key={edge} style={styles.edge}>
              → <AddressLink address={edge} onOpen={onOpenRecord} />
            </Text>
          ))}
        </View>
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
  edges: { marginTop: 4, gap: 2 },
  edge: { fontSize: 13, fontFamily: font.mono, color: color.inkMuted },
})
