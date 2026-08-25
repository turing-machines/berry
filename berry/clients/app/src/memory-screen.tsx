import { Ionicons } from "@expo/vector-icons"
import { useEffect, useState } from "react"
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native"
import type { WireBlock, WirePart } from "../../../server/wire.ts"
import { AddressLink, Pieces } from "./address-link.tsx"
import { piecesOf, spell } from "./address.ts"
import { FaultError } from "./api.ts"
import { MemorySelection } from "./memory-entry.ts"
import { isCanonicalAddress } from "./route.ts"
import type { MachineHandle } from "./use-machine.ts"
import { color, font } from "./theme.ts"

const bodyCaption = (block: WireBlock): string => block.body.kind === "output"
  ? `${block.body.kind} · ${block.body.completion.stop} · ${block.provenance}`
  : `${block.body.kind} · ${block.provenance}`

const PartView = ({ part, targets, onOpen }: { part: Exclude<WirePart, { kind: "block" }>; targets: readonly string[]; onOpen: (address: string) => void }) => {
  const text = part.kind === "text" ? part.text : JSON.stringify(part.value, null, 2)
  return <Text style={part.kind === "text" ? styles.words : styles.json} selectable><Pieces pieces={piecesOf(text, targets)} onOpen={onOpen} /></Text>
}

/** `/memory`: one address at a time. Following an edge is another address
 * read and another route entry; no graph closure is fetched. */
export const MemoryScreen = ({ machine, address, onOpen }: { machine: MachineHandle; address?: string; onOpen: (address: string) => void }) => {
  const { width } = useWindowDimensions()
  const narrow = width < 820
  const head = machine.page?.state.config.head ?? machine.page?.tip
  const selectedAddress = address ?? head
  const [selection, setSelection] = useState<MemorySelection>()
  const [fault, setFault] = useState<string>()
  const [operand, setOperand] = useState(selectedAddress ?? "")

  useEffect(() => setOperand(selectedAddress ?? ""), [selectedAddress])
  useEffect(() => {
    setSelection(undefined)
    setFault(undefined)
    if (selectedAddress === undefined) return
    if (!isCanonicalAddress(selectedAddress)) {
      setFault("address_invalid")
      return
    }
    let stale = false
    void machine.api.memory(selectedAddress).then((entry) => {
      if (stale) return
      try {
        setSelection(new MemorySelection(selectedAddress, entry))
      } catch (error) {
        setFault(error instanceof Error ? error.message : "memory_entry_invalid")
      }
    }).catch((error: unknown) => {
      if (!stale) setFault(error instanceof FaultError ? error.message : "memory_request_failed")
    })
    return () => { stale = true }
  }, [machine.api, selectedAddress])

  const block = selection?.block
  const edges = block === undefined ? [] : MemorySelection.edges(block)
  const shown = [
    ...(selection === undefined ? [] : [selection.address]),
    ...(block?.parents ?? []),
    ...edges.map((edge) => edge.address),
    ...[head, machine.page?.state.config.base, machine.page?.state.config.tag].filter((held): held is string => held !== undefined),
  ]
  const submit = (): void => {
    const resolved = selection?.resolve(operand, shown)
    if (resolved?.address !== undefined) {
      setFault(undefined)
      onOpen(resolved.address)
      return
    }
    const canonical = operand.trim().toLowerCase()
    if (selection === undefined && isCanonicalAddress(canonical)) {
      onOpen(canonical)
      return
    }
    setFault(resolved?.fault ?? "address_invalid")
  }
  const content = block === undefined ? [] : MemorySelection.content(block)
  const nameOf = (held: string): string => machine.page?.names[held] ?? spell(held)
  const roles = (parent: string): string => edges.filter((edge) => edge.address === parent).map((edge) => edge.role).join(", ") || "parent"

  const connections = <View style={[styles.connections, narrow && styles.connectionsNarrow]}>
    <View style={styles.sectionHead}>
      <Text style={styles.sectionTitle}>connections</Text>
      <Text style={styles.sectionMeta}>{block === undefined ? "one addressed entry" : `${block.parents.length} parent${block.parents.length === 1 ? "" : "s"}`}</Text>
    </View>
    <ScrollView contentContainerStyle={styles.connectionList}>
      {selection === undefined ? null : <View style={[styles.connectionRow, styles.selectedRow]}>
        <Text style={styles.selectedAddress} numberOfLines={1}>{nameOf(selection.address)}</Text>
        <Text style={styles.connectionMeta}>{selection.entry.kind} · selected</Text>
      </View>}
      {block?.parents.map((parent) => <Pressable key={parent} onPress={() => onOpen(parent)} style={styles.connectionRow} accessibilityLabel={`open ${spell(parent)}`}>
        <Text style={styles.connectionAddress} numberOfLines={1}>{nameOf(parent)}</Text>
        <Text style={styles.connectionMeta} numberOfLines={1}>{roles(parent)}</Text>
      </Pressable>)}
    </ScrollView>
  </View>

  const detail = <ScrollView style={styles.detail} contentContainerStyle={styles.detailInner}>
    {selection === undefined ? <View style={styles.empty}>
      {fault === undefined && selectedAddress !== undefined ? <ActivityIndicator color={color.accent} /> : null}
      <Text style={fault === undefined ? styles.emptyText : styles.fault}>{fault ?? (selectedAddress === undefined ? "Memory has no head yet" : "Reading address")}</Text>
    </View> : selection.entry.kind === "blob" ? <>
      <Text style={styles.caption}>blob</Text>
      <Text style={styles.address} selectable>{selection.entry.address}</Text>
      <Text style={styles.groupTitle}>content</Text>
      <Text style={styles.words}>{selection.entry.size} bytes · immutable byte value</Text>
      <Text style={styles.muted}>Payload bytes are read through the descriptor Block that names this Blob.</Text>
    </> : block === undefined ? null : <>
      <Text style={styles.caption}>{bodyCaption(block)} · {selection.entry.size} bytes</Text>
      <Text style={styles.address} selectable>{block.id}</Text>
      <Text style={styles.groupTitle}>parents</Text>
      {block.parents.length === 0 ? <Text style={styles.muted}>none</Text> : block.parents.map((parent) => <View key={parent} style={styles.edgeRow}>
        <Text style={styles.edgeRole}>parent</Text><AddressLink address={parent} label={nameOf(parent)} onOpen={onOpen} />
      </View>)}
      {edges.length === 0 ? null : <>
        <Text style={styles.groupTitle}>typed edges</Text>
        {edges.map((edge, at) => <View key={`${edge.role}:${edge.address}:${at}`} style={styles.edgeRow}>
          <Text style={styles.edgeRole}>{edge.role}</Text><AddressLink address={edge.address} label={nameOf(edge.address)} onOpen={onOpen} />
        </View>)}
      </>}
      <Text style={styles.groupTitle}>content</Text>
      {block.body.kind === "bytes" ? <View style={styles.payload}>
        <Text style={styles.words}>{block.body.mediaType} · {block.body.size} bytes · {block.body.chunks.length} chunk{block.body.chunks.length === 1 ? "" : "s"}</Text>
        <Pressable style={styles.payloadAction} onPress={() => void Linking.openURL(machine.api.payloadUrl(block.id))}>
          <Ionicons name="open-outline" size={14} color={color.accent} /><Text style={styles.actionText}>open payload</Text>
        </Pressable>
      </View> : content.filter((part) => part.kind !== "block").length === 0 ? <Text style={styles.muted}>none</Text> : content.flatMap((part, at) => part.kind === "block" ? [] : [<PartView key={at} part={part} targets={block.parents} onOpen={onOpen} />])}
      {block.body.kind === "output" && (block.body.completion.call !== undefined || block.body.completion.calls !== undefined) ? <>
        <Text style={styles.groupTitle}>calls</Text><Text style={styles.json} selectable>{JSON.stringify(block.body.completion.calls ?? [block.body.completion.call], null, 2)}</Text>
      </> : null}
    </>}
  </ScrollView>

  return <View style={styles.screen}>
    <View style={styles.addressBar}>
      <Ionicons name="search-outline" size={17} color={color.inkMuted} />
      <TextInput value={operand} onChangeText={setOperand} onSubmitEditing={submit} autoCapitalize="none" autoCorrect={false} placeholder="full address or a shown prefix" placeholderTextColor={color.inkMuted} style={styles.input} accessibilityLabel="memory address" />
      <Pressable role="button" accessibilityLabel="open address" onPress={submit} style={styles.go}><Text style={styles.goText}>Open</Text></Pressable>
    </View>
    {fault !== undefined && selection !== undefined ? <Text style={styles.barFault}>{fault}</Text> : null}
    <View style={[styles.workspace, narrow && styles.workspaceNarrow]}>{connections}{detail}</View>
    <View style={styles.registers}>
      <Text style={styles.registerName}>head</Text>{head === undefined ? <Text style={styles.registerValue}>—</Text> : <AddressLink address={head} label={nameOf(head)} onOpen={onOpen} />}
      <Text style={styles.registerName}>base</Text>{machine.page?.state.config.base === undefined ? <Text style={styles.registerValue}>—</Text> : <AddressLink address={machine.page.state.config.base} label={nameOf(machine.page.state.config.base)} onOpen={onOpen} />}
      <Text style={styles.registerName}>tag</Text>{machine.page?.state.config.tag === undefined ? <Text style={styles.registerValue}>—</Text> : <AddressLink address={machine.page.state.config.tag} label={nameOf(machine.page.state.config.tag)} onOpen={onOpen} />}
    </View>
  </View>
}

const styles = StyleSheet.create({
  screen: { flex: 1, minHeight: 0, backgroundColor: color.ground },
  addressBar: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: color.surface, borderBottomWidth: 1, borderBottomColor: color.border },
  input: { flex: 1, minWidth: 0, height: 36, borderWidth: 1, borderColor: color.border, backgroundColor: color.fill, borderRadius: 8, paddingHorizontal: 10, color: color.ink, fontFamily: font.mono, fontSize: 12 },
  go: { height: 34, justifyContent: "center", paddingHorizontal: 13, borderRadius: 8, backgroundColor: color.accent },
  goText: { color: color.onAccent, fontSize: 12, fontWeight: "600" },
  barFault: { paddingHorizontal: 16, paddingVertical: 5, color: color.danger, backgroundColor: color.noticeBg, borderBottomWidth: 1, borderBottomColor: color.noticeEdge, fontFamily: font.mono, fontSize: 11 },
  workspace: { flex: 1, minHeight: 0, flexDirection: "row" },
  workspaceNarrow: { flexDirection: "column" },
  connections: { width: 330, minWidth: 260, backgroundColor: color.panel, borderRightWidth: 1, borderRightColor: color.border },
  connectionsNarrow: { width: "100%", minWidth: 0, height: 230, borderRightWidth: 0, borderBottomWidth: 1, borderBottomColor: color.border },
  sectionHead: { paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: color.border },
  sectionTitle: { color: color.inkSection, fontSize: 11, fontWeight: "600", letterSpacing: 0.5, textTransform: "uppercase" },
  sectionMeta: { color: color.inkMuted, fontSize: 10, marginTop: 2 },
  connectionList: { paddingVertical: 5 },
  connectionRow: { paddingHorizontal: 14, paddingVertical: 7, borderLeftWidth: 2, borderLeftColor: "transparent" },
  selectedRow: { backgroundColor: color.accentSoft, borderLeftColor: color.accent },
  connectionAddress: { color: color.ink, fontFamily: font.mono, fontSize: 12 },
  selectedAddress: { color: color.accentDeep, fontFamily: font.mono, fontSize: 12 },
  connectionMeta: { color: color.inkMuted, fontSize: 10, marginTop: 2 },
  detail: { flex: 1, minWidth: 0 },
  detailInner: { paddingHorizontal: 20, paddingVertical: 16, paddingBottom: 40 },
  empty: { minHeight: 180, alignItems: "center", justifyContent: "center", gap: 10 },
  emptyText: { color: color.inkMuted, fontSize: 12 },
  fault: { color: color.danger, fontFamily: font.mono, fontSize: 12 },
  caption: { color: color.inkSection, fontSize: 11, fontWeight: "600", letterSpacing: 0.5, textTransform: "uppercase" },
  address: { color: color.ink, fontFamily: font.mono, fontSize: 12, marginTop: 5 },
  groupTitle: { color: color.inkSection, fontSize: 10, fontWeight: "600", letterSpacing: 0.5, textTransform: "uppercase", marginTop: 18, marginBottom: 5 },
  edgeRow: { flexDirection: "row", alignItems: "baseline", gap: 10, paddingVertical: 2 },
  edgeRole: { width: 58, color: color.inkMuted, fontFamily: font.mono, fontSize: 11 },
  words: { color: color.ink, fontSize: 13, lineHeight: 20, marginBottom: 7 },
  json: { color: color.inkSecondary, backgroundColor: color.codeFill, borderRadius: 7, padding: 10, fontFamily: font.mono, fontSize: 11, lineHeight: 17, marginBottom: 7 },
  muted: { color: color.inkMuted, fontSize: 12 },
  payload: { alignItems: "flex-start" },
  payloadAction: { flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 5 },
  actionText: { color: color.accent, fontSize: 12 },
  registers: { minHeight: 34, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 7, paddingHorizontal: 14, paddingVertical: 7, backgroundColor: color.surface, borderTopWidth: 1, borderTopColor: color.border },
  registerName: { color: color.inkMuted, fontSize: 10, textTransform: "uppercase", marginLeft: 6 },
  registerValue: { color: color.ink, fontFamily: font.mono, fontSize: 11 },
})
