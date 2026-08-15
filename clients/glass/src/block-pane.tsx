import { Ionicons } from "@expo/vector-icons"
import { useEffect, useMemo, useState } from "react"
import { Image, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"

import { BerryApi, isObject, type BlockEnvelopeView, type ClosureMeasure, type JsonValue, type StandingRole } from "../../packages/protocol/api"
import { PART_BLOCK, PART_TEXT } from "../../../server/wire"
import { formatSize } from "./entry"
import { color, font } from "../../packages/ui/theme"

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
        if (part["kind"] === PART_TEXT && typeof part["text"] === "string") {
          return (
            <Text key={at} style={styles.prose}>
              {part["text"].length > CAP ? `${part["text"].slice(0, CAP)}…` : part["text"]}
            </Text>
          )
        }
        if (part["kind"] === PART_BLOCK && typeof part["block"] === "string") {
          return <IdRow key={at} id={part["block"]} note="part" onOpen={onOpen} />
        }
        return <Text key={at} style={styles.mono}>{pretty(part as JsonValue)}</Text>
      })}
    </View>
  )
}

export const BlockPane = ({
  serverUrl,
  block,
  onOpenBlock,
  exportRoots,
  onToggleExport,
}: {
  serverUrl: string
  block: string
  onOpenBlock: (block: string) => void
  /** §10.6: the export tray's gathered roots — the inspector offers this
   * block into the one multi-root bundle the tray downloads. */
  exportRoots?: readonly string[]
  onToggleExport?: (block: string) => void
}) => {
  const api = useMemo(() => new BerryApi(serverUrl), [serverUrl])
  const [held, setHeld] = useState<BlockEnvelopeView>()
  const [note, setNote] = useState<string>()
  // §10.6: the closure's gauge is a FACT of the block, stated in place —
  // the inspector shows what an export of this root would weigh before
  // any download exists as a gesture (a root on a trajectory line
  // measures the whole line, and the number says so).
  const [gauge, setGauge] = useState<ClosureMeasure>()
  const [gaugeNote, setGaugeNote] = useState<string>()
  // §8.4: the block's STANDING roles — which keys name it, which
  // standing tools it bodies. The exporter's root-choosing fact: a live
  // export once gathered the bodies and the contracts stayed home.
  const [standing, setStanding] = useState<readonly StandingRole[]>()
  const [standingNote, setStandingNote] = useState<string>()

  useEffect(() => {
    let alive = true
    setHeld(undefined)
    setNote(undefined)
    setGauge(undefined)
    setGaugeNote(undefined)
    setStanding(undefined)
    setStandingNote(undefined)
    api
      .block(block)
      .then((envelope) => {
        if (alive) setHeld(envelope)
      })
      .catch((cause: unknown) => {
        if (alive) setNote(cause instanceof Error ? cause.message : String(cause))
      })
    api
      .closureMeasure([block])
      .then((measured) => {
        if (alive) setGauge(measured)
      })
      .catch((cause: unknown) => {
        if (alive) setGaugeNote(cause instanceof Error ? cause.message : String(cause))
      })
    api
      .standing(block)
      .then((page) => {
        if (alive) setStanding(page.roles)
      })
      .catch((cause: unknown) => {
        if (alive) setStandingNote(cause instanceof Error ? cause.message : String(cause))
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

      {((standing !== undefined && standing.length > 0) || standingNote !== undefined) && (
        <>
          <SectionTitle title="standing" />
          {standingNote !== undefined && <Text style={styles.emptyText}>{`could not read the standing · ${standingNote}`}</Text>}
          {(standing ?? []).map((role, at) =>
            role.role === "named" ? (
              <Text key={at} style={styles.mono}>{`named by ${role.key} · ${role.head}`}</Text>
            ) : (
              <View key={at} style={styles.parts}>
                <Text style={styles.mono}>{`body of ${role.key} · ${role.head} — the descriptor above is the whole tool`}</Text>
                <IdRow id={role.descriptor} note={role.key} onOpen={onOpenBlock} />
                {onToggleExport !== undefined && (
                  <Pressable
                    accessibilityLabel={
                      exportRoots?.includes(role.descriptor) === true ? "remove descriptor from export" : "add descriptor to export"
                    }
                    style={styles.open}
                    onPress={() => onToggleExport(role.descriptor)}
                  >
                    <Ionicons
                      name={exportRoots?.includes(role.descriptor) === true ? "checkmark-circle" : "add-circle-outline"}
                      size={14}
                      color={color.accent}
                    />
                    <Text style={styles.openText}>
                      {exportRoots?.includes(role.descriptor) === true ? "Descriptor in export — remove" : "Add descriptor to export"}
                    </Text>
                  </Pressable>
                )}
              </View>
            ),
          )}
        </>
      )}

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
      {/* The one reading that unconfuses the word: a parent is not the
          creator — it is what this block REFERENCES, and the block's
          identity descends from theirs (id hashes the parent list). */}
      <Text style={styles.sectionNote}>blocks this one references — its identity descends from theirs; parents never point back</Text>
      {held.parents.length === 0 ? (
        <Text style={styles.emptyText}>genesis — no parents</Text>
      ) : (
        held.parents.map((parent) => <IdRow key={parent} id={parent} onOpen={onOpenBlock} />)
      )}

      <SectionTitle title="closure" />
      {gauge !== undefined ? (
        <>
          <Text style={styles.mono}>
            {`${gauge.blocks} ${gauge.blocks === 1 ? "block" : "blocks"} · ${gauge.blobs} ${gauge.blobs === 1 ? "blob" : "blobs"} · ${formatSize(gauge.bytes)}`}
          </Text>
          <View style={styles.actions}>
            <Pressable accessibilityLabel="export closure" style={styles.open} onPress={() => void Linking.openURL(api.closureUrl([held.id]))}>
              <Ionicons name="download-outline" size={14} color={color.accent} />
              <Text style={styles.openText}>Export bundle</Text>
            </Pressable>
            {onToggleExport !== undefined && (
              <Pressable
                accessibilityLabel={exportRoots?.includes(held.id) === true ? "remove from export" : "add to export"}
                style={styles.open}
                onPress={() => onToggleExport(held.id)}
              >
                <Ionicons
                  name={exportRoots?.includes(held.id) === true ? "checkmark-circle" : "add-circle-outline"}
                  size={14}
                  color={color.accent}
                />
                <Text style={styles.openText}>{exportRoots?.includes(held.id) === true ? "In export — remove" : "Add to export"}</Text>
              </Pressable>
            )}
          </View>
        </>
      ) : gaugeNote !== undefined ? (
        <Text style={styles.emptyText}>{`could not measure the closure · ${gaugeNote}`}</Text>
      ) : (
        <Text style={styles.emptyText}>Measuring the closure</Text>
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
  sectionNote: { fontSize: 11, lineHeight: 15, color: color.inkMuted },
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
  actions: { flexDirection: "row", alignItems: "center", gap: 16, flexWrap: "wrap" },
})
