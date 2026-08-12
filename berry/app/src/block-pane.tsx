import { Ionicons } from "@expo/vector-icons"
import { useEffect, useMemo, useState } from "react"
import { Image, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"

import { BerryApi, isObject, type BlockEnvelopeView, type JsonValue } from "./api"
import { color, font } from "./theme"

/**
 * THE BLOCK INSPECTOR: one committed block's envelope, read whole —
 * the detail half of the record's master–detail. Everything the store
 * holds about the block shows structured (type, provenance, payload by
 * its shape, parents), and every id it references is one tap from its
 * own inspector — the graph walks BY REFERENCE, never by scrolling.
 */
const CAP = 20_000

const pretty = (value: JsonValue | undefined): string => {
  if (value === undefined) return ""
  const text = JSON.stringify(value, null, 1) ?? ""
  return text.length > CAP ? `${text.slice(0, CAP)}… (${text.length} chars)` : text
}

const short = (id: string): string => `${id.slice("sha256:".length, "sha256:".length + 12)}…`

const IdRow = ({ id, note, onOpen }: { id: string; note?: string; onOpen: (id: string) => void }) => (
  <Pressable accessibilityLabel={`open block ${short(id)}`} style={styles.idRow} onPress={() => onOpen(id)}>
    <Ionicons name="git-commit-outline" size={13} color={color.accent} />
    <Text style={styles.idText} numberOfLines={1}>
      {short(id)}
    </Text>
    {note !== undefined && <Text style={styles.idNote}>{note}</Text>}
    <Ionicons name="chevron-forward" size={12} color={color.grip} />
  </Pressable>
)

const SectionTitle = ({ title }: { title: string }) => <Text style={styles.section}>{title.toUpperCase()}</Text>

const MessageParts = ({ payload, onOpen }: { payload: { readonly [key: string]: JsonValue }; onOpen: (id: string) => void }) => {
  const parts = Array.isArray(payload["parts"]) ? payload["parts"] : []
  return (
    <View style={styles.parts}>
      {parts.map((part, at) => {
        if (!isObject(part)) return <Text key={at} style={styles.mono}>{pretty(part as JsonValue)}</Text>
        if (part["kind"] === "text" && typeof part["text"] === "string") {
          return (
            <Text key={at} style={styles.prose}>
              {part["text"].length > CAP ? `${part["text"].slice(0, CAP)}…` : part["text"]}
            </Text>
          )
        }
        if (part["kind"] === "block" && typeof part["block"] === "string") {
          return <IdRow key={at} id={part["block"]} note="part" onOpen={onOpen} />
        }
        return <Text key={at} style={styles.mono}>{pretty(part as JsonValue)}</Text>
      })}
    </View>
  )
}

export const BlockPane = ({ serverUrl, block, onOpenBlock }: { serverUrl: string; block: string; onOpenBlock: (block: string) => void }) => {
  const api = useMemo(() => new BerryApi(serverUrl), [serverUrl])
  const [held, setHeld] = useState<BlockEnvelopeView>()
  const [note, setNote] = useState<string>()

  useEffect(() => {
    let alive = true
    setHeld(undefined)
    setNote(undefined)
    api
      .block(block)
      .then((envelope) => {
        if (alive) setHeld(envelope)
      })
      .catch((cause: unknown) => {
        if (alive) setNote(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      alive = false
    }
  }, [api, block])

  if (note !== undefined) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>{`could not read the block · ${note}`}</Text>
      </View>
    )
  }
  if (held === undefined) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>Reading the block</Text>
      </View>
    )
  }

  const payload = isObject(held.payload) ? held.payload : undefined
  const role = held.type === "message" && typeof payload?.["role"] === "string" ? payload["role"] : undefined
  const mediaType = held.type === "blob" && typeof payload?.["mediaType"] === "string" ? payload["mediaType"] : undefined
  const image = mediaType?.startsWith("image/") === true

  return (
    <ScrollView style={styles.fill} contentContainerStyle={styles.page}>
      <View style={styles.head}>
        <Text style={styles.title}>{role === undefined ? held.type : `${held.type} · ${role}`}</Text>
        <Text style={styles.id} selectable numberOfLines={2}>
          {held.id}
        </Text>
      </View>

      <SectionTitle title="provenance" />
      <Text style={styles.mono}>{`${held.provenance.kind}${held.provenance.data === null ? "" : `\n${pretty(held.provenance.data)}`}`}</Text>

      {mediaType !== undefined && (
        <>
          <SectionTitle title="bytes" />
          <Text style={styles.mono}>{`${mediaType} · ${String(payload?.["size"] ?? "?")} bytes`}</Text>
          {image && <Image source={{ uri: api.bytesUrl(held.id) }} style={styles.preview} resizeMode="contain" accessibilityLabel="blob preview" />}
          <Pressable accessibilityLabel="open bytes" style={styles.open} onPress={() => void Linking.openURL(api.bytesUrl(held.id))}>
            <Ionicons name="open-outline" size={14} color={color.accent} />
            <Text style={styles.openText}>Open bytes</Text>
          </Pressable>
        </>
      )}

      <SectionTitle title="payload" />
      {held.type === "message" && payload !== undefined && Array.isArray(payload["parts"]) ? (
        <MessageParts payload={payload} onOpen={onOpenBlock} />
      ) : (
        <Text style={styles.mono}>{pretty(held.payload)}</Text>
      )}

      <SectionTitle title={`parents · ${held.parents.length}`} />
      {held.parents.length === 0 ? (
        <Text style={styles.emptyText}>genesis — no parents</Text>
      ) : (
        held.parents.map((parent) => <IdRow key={parent} id={parent} onOpen={onOpenBlock} />)
      )}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: color.surface },
  page: { padding: 14, gap: 8 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20, backgroundColor: color.surface },
  emptyText: { color: color.inkMuted, fontSize: 12 },
  head: { gap: 4, paddingBottom: 4 },
  title: { fontSize: 15, fontWeight: "700", color: color.ink },
  id: { fontSize: 11, color: color.inkMuted, fontFamily: font.mono },
  section: { fontSize: 11, fontWeight: "600", color: color.inkSection, letterSpacing: 0.8, paddingTop: 8 },
  mono: { fontFamily: font.mono, fontSize: 12, lineHeight: 17, color: color.inkSecondary },
  prose: { fontSize: 13, lineHeight: 19, color: color.ink },
  parts: { gap: 8 },
  idRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.panel,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  idText: { flex: 1, fontFamily: font.mono, fontSize: 12, color: color.ink },
  idNote: { fontSize: 11, color: color.inkMuted },
  preview: { alignSelf: "stretch", height: 220, borderRadius: 10, backgroundColor: color.fill },
  open: { flexDirection: "row", alignItems: "center", gap: 5, alignSelf: "flex-start", paddingVertical: 2 },
  openText: { color: color.accent, fontSize: 12, fontWeight: "600" },
})
