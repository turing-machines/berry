import { Ionicons } from "@expo/vector-icons"
import { createElement, useCallback, useEffect, useState } from "react"
import { ActivityIndicator, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native"
import { wireCalls, type LineageRow, type WireBlock, type WirePart } from "../../../server/wire.ts"
import { AddressLink, Pieces } from "./address-link.tsx"
import { labelOf, piecesOf, quoteCaption, spell } from "./address.ts"
import { FaultError } from "./api.ts"
import { CoalescedStore } from "./coalesced-store.ts"
import { DocumentView } from "./document-view.tsx"
import { MemorySelection } from "./memory-entry.ts"
import { readingOf } from "./reading.ts"
import { isCanonicalAddress } from "./route.ts"
import { Splitter } from "./splitter-view.tsx"
import { settleWidth } from "./splitter.ts"
import type { MachineHandle } from "./use-machine.ts"
import { treeChildren } from "./entry.ts"
import { recordOf } from "./record.ts"
import { color, font } from "./theme.ts"

/**
 * `/memory` — THE LINEAGE IS THE MAP. Memory's natural shape is not a
 * graph but a LINE with values hanging off it (the record's law:
 * parents[0] is the primary lineage, typed edges leave it into
 * values), so the screen is shaped like the thing itself: the SPINE —
 * the primary lineage as a log, newest first, the git-log canon — and
 * the INSPECTOR beside it, split by the same divider the chat and the
 * dock share. The spine anchors at the standing head and never moves
 * under a drill: following a typed edge changes only the inspector
 * (the route carries the selection, so the browser's back is the
 * breadcrumb), which is what makes deep dives navigable at all. The
 * spine marks what the registers mark — head, tag, the WINDOW CUT at
 * base: rows at and past base draw dimmed, because the compile window
 * is `after base` and the operator deserves to SEE what the model
 * sees against what only the record keeps.
 */
const SPINE_PAGE = 120
const NARROW_BREAKPOINT = 820
const DEFAULT_INSPECTOR_WIDTH = 620

/** The inspector width is the eye's own arrangement memory,
 * client-local like every arrangement. */
const readArrangement = (text: string | null): number => {
  try {
    const held: unknown = JSON.parse(text ?? "")
    const width = (held as { width?: unknown })?.width
    return typeof width === "number" && Number.isFinite(width) ? width : DEFAULT_INSPECTOR_WIDTH
  } catch {
    return DEFAULT_INSPECTOR_WIDTH
  }
}
const arrangement = new CoalescedStore<number>("berry:memory-arrangement", readArrangement, (width) => JSON.stringify({ width }))

const PartView = ({ part, targets, onOpen }: { part: Exclude<WirePart, { kind: "block" }>; targets: readonly string[]; onOpen: (address: string) => void }) => {
  // a quote draws its text and closes with its source's word: the typed
  // edge the link opens, and the count the wire bound left behind
  const text = part.kind === "text" ? part.text : part.kind === "quote" ? `${part.text}\n${quoteCaption(part)}` : JSON.stringify(part.value, null, 2)
  return <Text style={part.kind === "json" ? styles.json : styles.words} selectable><Pieces pieces={piecesOf(text, targets)} onOpen={onOpen} /></Text>
}

/** One spine row's glyph: the kind, sharpened by what the block DID. */
const glyphOf = (row: LineageRow): Readonly<{ icon: keyof typeof Ionicons.glyphMap; tint: string }> => {
  if (row.kind === "input") return { icon: "arrow-forward-circle-outline", tint: color.accent }
  if (row.kind === "output") {
    if (row.status === "incomplete" || row.status === "refused") return { icon: "warning-outline", tint: color.danger }
    if (row.status === "watchdog") return { icon: "alarm-outline", tint: color.warn }
    return row.tool === undefined ? { icon: "chatbubble-ellipses-outline", tint: color.inkSecondary } : { icon: "build-outline", tint: color.inkSecondary }
  }
  if (row.kind === "result") return { icon: "return-down-back-outline", tint: color.inkMuted }
  if (row.kind === "bytes") return { icon: "document-outline", tint: color.inkMuted }
  return row.declaration === true ? { icon: "flag-outline", tint: color.accent } : { icon: "cube-outline", tint: color.inkMuted }
}

/** THE TREE/SEQUENCE FACES: a structural data block reads as its
 * entries, never as raw JSON — labels paired with the block parts that
 * follow the manifest in content order. */
const structureOf = (block: WireBlock): Readonly<{ kind: "tree" | "sequence"; entries: readonly Readonly<{ label: string; address: string }>[] }> | undefined => {
  const children = treeChildren(block)
  if (children !== undefined) return { kind: "tree", entries: children.map((child) => ({ label: child.name, address: child.block })) }
  if (block.body.kind !== "data") return undefined
  const [manifest, ...rest] = block.body.content
  if (manifest?.kind !== "json" || recordOf(manifest.value)?.["sequence"] !== true) return undefined
  return { kind: "sequence", entries: rest.flatMap((part) => (part.kind === "block" ? [part.block] : [])).map((address, at) => ({ label: String(at), address })) }
}

export const MemoryScreen = ({ machine, address, onOpen }: { machine: MachineHandle; address?: string; onOpen: (address: string) => void }) => {
  const { width } = useWindowDimensions()
  const narrow = width < NARROW_BREAKPOINT
  const config = machine.page?.state.config
  const head = config?.head ?? machine.page?.tip
  const base = config?.base
  const tag = config?.tag
  const selectedAddress = address ?? head

  // THE SPINE, anchored at the standing head: a moved head refetches the
  // first page (follow for free — the record only grows), "earlier"
  // walks pages back along parents[0].
  const [spine, setSpine] = useState<readonly LineageRow[]>([])
  const [older, setOlder] = useState<string | undefined>(undefined)
  const [walking, setWalking] = useState(false)
  useEffect(() => {
    if (head === undefined) return
    let stale = false
    void machine.api.lineage(head, SPINE_PAGE).then((page) => {
      if (stale) return
      setSpine(page.rows)
      setOlder(page.next)
    }).catch(() => undefined)
    return () => { stale = true }
  }, [machine.api, head])
  const earlier = useCallback((): void => {
    if (older === undefined || walking) return
    setWalking(true)
    void machine.api.lineage(older, SPINE_PAGE).then((page) => {
      setSpine((held) => [...held, ...page.rows])
      setOlder(page.next)
    }).catch(() => undefined).finally(() => setWalking(false))
  }, [machine.api, older, walking])

  // THE INSPECTOR's selection: one address, read whole.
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

  const [inspectorWidth, setInspectorWidth] = useState(arrangement.held())
  const [container, setContainer] = useState(0)
  const settledWidth = container > 0 ? settleWidth(inspectorWidth, container) : inspectorWidth
  const holdWidth = (next: number): void => {
    setInspectorWidth(next)
    arrangement.save(next)
  }

  const block = selection?.block
  const edges = block === undefined ? [] : MemorySelection.edges(block)
  const shown = [
    ...(selection === undefined ? [] : [selection.address]),
    ...(block?.parents ?? []),
    ...edges.map((edge) => edge.address),
    ...spine.map((row) => row.address),
    ...[head, base, tag].filter((held): held is string => held !== undefined),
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
  const nameOf = (held: string): string => labelOf(machine.page?.names, held)
  const structure = block === undefined ? undefined : structureOf(block)

  // the cut: rows at and past base stand OUTSIDE the window (the
  // compile view is `after base`), and the spine says so by shade
  const cutAt = base === undefined ? -1 : spine.findIndex((row) => row.address === base)

  const spinePane = <View style={narrow ? styles.spineNarrow : styles.spine}>
    <ScrollView contentContainerStyle={styles.spineList}>
      {spine.length === 0 ? <View style={styles.empty}>
        {head === undefined ? <Text style={styles.emptyText}>Memory has no head yet</Text> : <ActivityIndicator color={color.accent} />}
      </View> : null}
      {spine.map((row, at) => {
        const glyph = glyphOf(row)
        const outside = cutAt !== -1 && at >= cutAt
        const selected = row.address === selectedAddress
        const badges = [
          ...(row.address === head ? ["head"] : []),
          ...(row.address === tag ? ["tag"] : []),
          ...(row.address === base ? ["base"] : []),
        ]
        return <View key={row.address}>
          {at === cutAt && <View style={styles.cutRow}>
            <View style={styles.cutLine} />
            <Text style={styles.cutText}>window begins here</Text>
            <View style={styles.cutLine} />
          </View>}
          <Pressable
            onPress={() => onOpen(row.address)}
            accessibilityLabel={`open ${spell(row.address)}`}
            style={[styles.row, row.declaration === true && styles.declarationRow, selected && styles.selectedRow, outside && styles.outsideRow]}
          >
            <Ionicons name={glyph.icon} size={14} color={glyph.tint} style={styles.rowGlyph} />
            <View style={styles.rowBody}>
              <Text style={[styles.rowSummary, (row.status === "incomplete" || row.status === "refused") && styles.rowDanger, row.declaration === true && styles.rowDeclaration]} numberOfLines={1}>
                {row.summary}
              </Text>
              <Text style={styles.rowMeta} numberOfLines={1}>
                {row.kind}{row.status !== undefined && row.status !== "completed" ? ` · ${row.status}` : ""}{row.tool !== undefined ? ` · ${row.tool}` : ""} · {nameOf(row.address)}
              </Text>
            </View>
            {badges.map((badge) => <Text key={badge} style={styles.badge}>{badge}</Text>)}
          </Pressable>
        </View>
      })}
      {spine.length > 0 && (older !== undefined
        ? <Pressable style={styles.earlier} onPress={earlier} accessibilityLabel="load earlier records">
          {walking ? <ActivityIndicator size={12} color={color.inkMuted} /> : <Text style={styles.earlierText}>earlier ⟨{spell(older)}⟩</Text>}
        </Pressable>
        : <Text style={styles.origin}>· origin ·</Text>)}
    </ScrollView>
  </View>

  const inspector = <ScrollView style={styles.detail} contentContainerStyle={styles.detailInner}>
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
      <Text style={styles.caption}>{block.body.kind}{block.body.kind === "output" ? ` · ${block.body.status}${block.body.reason === undefined ? "" : ` · ${block.body.reason}`}` : ""} · {block.provenance} · {selection.entry.size} bytes</Text>
      <Text style={styles.address} selectable>{block.id}</Text>

      {block.parents.length > 0 && <>
        <Text style={styles.groupTitle}>on the line</Text>
        <View style={styles.edgeRow}>
          <Text style={styles.edgeRole}>prior</Text>
          <AddressLink address={block.parents[0] as string} label={nameOf(block.parents[0] as string)} onOpen={onOpen} />
        </View>
        {block.parents.slice(1).map((parent) => <View key={parent} style={styles.edgeRow}>
          <Text style={styles.edgeRole}>parent</Text><AddressLink address={parent} label={nameOf(parent)} onOpen={onOpen} />
        </View>)}
      </>}
      {edges.length === 0 ? null : <>
        <Text style={styles.groupTitle}>typed edges</Text>
        {edges.map((edge, at) => <View key={`${edge.role}:${edge.address}:${at}`} style={styles.edgeRow}>
          <Text style={styles.edgeRole}>{edge.role}</Text><AddressLink address={edge.address} label={nameOf(edge.address)} onOpen={onOpen} />
        </View>)}
      </>}

      <Text style={styles.groupTitle}>content</Text>
      {block.body.kind === "bytes" ? (() => {
        // THE PAYLOAD FACE: pixels show, text reads through the one
        // document reader (highlight and all); anything else keeps the
        // byte-egress link. The face is a projection of immutable
        // bytes — nothing here executes (history does not execute).
        const label = nameOf(block.id)
        const web = Platform.OS === "web"
        const reading = readingOf(label, block.body.mediaType)
        if (web && block.body.mediaType.startsWith("image/")) {
          return <View style={styles.payload}>
            {createElement("img", { src: machine.api.payloadUrl(block.id), alt: label, style: { maxWidth: "100%", maxHeight: 480, borderRadius: 8 } })}
            <Text style={styles.muted}>{block.body.mediaType} · {block.body.size} bytes</Text>
          </View>
        }
        if (web && reading !== undefined) {
          return <View style={styles.reader}>
            <DocumentView uri={machine.api.payloadUrl(block.id)} name={label} reading={reading} size={block.body.size} />
          </View>
        }
        return <View style={styles.payload}>
          <Text style={styles.words}>{block.body.mediaType} · {block.body.size} bytes · {block.body.chunks.length} chunk{block.body.chunks.length === 1 ? "" : "s"}</Text>
          <Pressable style={styles.payloadAction} onPress={() => void Linking.openURL(machine.api.payloadUrl(block.id))}>
            <Ionicons name="open-outline" size={14} color={color.accent} /><Text style={styles.actionText}>open payload</Text>
          </Pressable>
        </View>
      })() : structure !== undefined ? <>
        <Text style={styles.muted}>{structure.kind} · {structure.entries.length} entr{structure.entries.length === 1 ? "y" : "ies"}</Text>
        {structure.entries.map((entry) => <View key={`${entry.label}:${entry.address}`} style={styles.edgeRow}>
          <Text style={styles.entryLabel} numberOfLines={1}>{entry.label}</Text>
          <AddressLink address={entry.address} label={nameOf(entry.address)} onOpen={onOpen} />
        </View>)}
      </> : content.filter((part) => part.kind !== "block").length === 0 ? <Text style={styles.muted}>none</Text> : content.flatMap((part, at) => part.kind === "block" ? [] : [<PartView key={at} part={part} targets={block.parents} onOpen={onOpen} />])}

      {block.body.kind === "output" && wireCalls(block.body.items).length > 0 ? <>
        <Text style={styles.groupTitle}>calls</Text><Text style={styles.json} selectable>{JSON.stringify(wireCalls(block.body.items), null, 2)}</Text>
      </> : null}
      {block.body.kind === "output" && block.body.usage !== undefined ? <>
        <Text style={styles.groupTitle}>usage</Text><Text style={styles.json} selectable>{JSON.stringify(block.body.usage, null, 2)}</Text>
      </> : null}
      {block.body.kind === "output" && block.body.continuation !== undefined ? <>
        <Text style={styles.groupTitle}>continuation</Text><Text style={styles.json} selectable>{JSON.stringify(block.body.continuation, null, 2)}</Text>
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
    {narrow ? <View style={styles.workspaceNarrow}>{spinePane}{inspector}</View> : <View style={styles.workspace} onLayout={(event) => setContainer(event.nativeEvent.layout.width)}>
      {spinePane}
      <Splitter
        width={settledWidth}
        container={container}
        defaultWidth={DEFAULT_INSPECTOR_WIDTH}
        onWidth={holdWidth}
        onClose={() => holdWidth(DEFAULT_INSPECTOR_WIDTH)}
        label="resize the inspector"
      />
      <View style={{ width: settledWidth }}>{inspector}</View>
    </View>}
    <View style={styles.registers}>
      <Text style={styles.registerName}>head</Text>{head === undefined ? <Text style={styles.registerValue}>—</Text> : <AddressLink address={head} label={nameOf(head)} onOpen={onOpen} />}
      <Text style={styles.registerName}>base</Text>{base === undefined ? <Text style={styles.registerValue}>—</Text> : <AddressLink address={base} label={nameOf(base)} onOpen={onOpen} />}
      <Text style={styles.registerName}>tag</Text>{tag === undefined ? <Text style={styles.registerValue}>—</Text> : <AddressLink address={tag} label={nameOf(tag)} onOpen={onOpen} />}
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
  workspaceNarrow: { flex: 1, minHeight: 0, flexDirection: "column" },
  spine: { flex: 1, minWidth: 0, backgroundColor: color.panel },
  spineNarrow: { height: 260, backgroundColor: color.panel, borderBottomWidth: 1, borderBottomColor: color.border },
  spineList: { paddingVertical: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 12, paddingVertical: 6, borderLeftWidth: 2, borderLeftColor: "transparent" },
  selectedRow: { backgroundColor: color.accentSoft, borderLeftColor: color.accent },
  declarationRow: { borderLeftColor: color.accent, backgroundColor: color.fill, marginTop: 4, marginBottom: 4 },
  outsideRow: { opacity: 0.45 },
  rowGlyph: { width: 16 },
  rowBody: { flex: 1, minWidth: 0 },
  rowSummary: { color: color.ink, fontSize: 12.5 },
  rowDeclaration: { fontWeight: "600", color: color.accentDeep },
  rowDanger: { color: color.danger },
  rowMeta: { color: color.inkMuted, fontFamily: font.mono, fontSize: 10, marginTop: 1 },
  badge: { color: color.accentDeep, backgroundColor: color.accentSoft, borderRadius: 5, paddingHorizontal: 5, paddingVertical: 1, fontSize: 9, fontWeight: "700", textTransform: "uppercase", overflow: "hidden" },
  cutRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 5 },
  cutLine: { flex: 1, height: 1, backgroundColor: color.warn, opacity: 0.5 },
  cutText: { color: color.warn, fontSize: 9, fontWeight: "700", letterSpacing: 0.5, textTransform: "uppercase" },
  earlier: { alignItems: "center", paddingVertical: 10 },
  earlierText: { color: color.accent, fontFamily: font.mono, fontSize: 11 },
  origin: { textAlign: "center", color: color.inkMuted, fontSize: 10, paddingVertical: 10, letterSpacing: 2 },
  detail: { flex: 1, minWidth: 0, backgroundColor: color.ground },
  // flexGrow lets a payload reader absorb the viewport's remaining
  // height (a fixed reader once left dead ground under the document);
  // taller pages still scroll past it.
  detailInner: { flexGrow: 1, paddingHorizontal: 20, paddingVertical: 16, paddingBottom: 24 },
  empty: { minHeight: 180, alignItems: "center", justifyContent: "center", gap: 10 },
  emptyText: { color: color.inkMuted, fontSize: 12 },
  fault: { color: color.danger, fontFamily: font.mono, fontSize: 12 },
  caption: { color: color.inkSection, fontSize: 11, fontWeight: "600", letterSpacing: 0.5, textTransform: "uppercase" },
  address: { color: color.ink, fontFamily: font.mono, fontSize: 12, marginTop: 5 },
  groupTitle: { color: color.inkSection, fontSize: 10, fontWeight: "600", letterSpacing: 0.5, textTransform: "uppercase", marginTop: 18, marginBottom: 5 },
  edgeRow: { flexDirection: "row", alignItems: "baseline", gap: 10, paddingVertical: 2 },
  edgeRole: { width: 58, color: color.inkMuted, fontFamily: font.mono, fontSize: 11 },
  entryLabel: { maxWidth: 220, color: color.ink, fontFamily: font.mono, fontSize: 11 },
  words: { color: color.ink, fontSize: 13, lineHeight: 20, marginBottom: 7 },
  json: { color: color.inkSecondary, backgroundColor: color.codeFill, borderRadius: 7, padding: 10, fontFamily: font.mono, fontSize: 11, lineHeight: 17, marginBottom: 7 },
  muted: { color: color.inkMuted, fontSize: 12, marginBottom: 6 },
  payload: { alignItems: "flex-start", gap: 6 },
  payloadAction: { flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 5 },
  actionText: { color: color.accent, fontSize: 12 },
  /** the reader fills whatever height the page has left, never less
   * than a comfortable column */
  reader: { flexGrow: 1, minHeight: 420, alignSelf: "stretch", borderWidth: 1, borderColor: color.border, borderRadius: 8, overflow: "hidden" },
  registers: { minHeight: 34, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 7, paddingHorizontal: 14, paddingVertical: 7, backgroundColor: color.surface, borderTopWidth: 1, borderTopColor: color.border },
  registerName: { color: color.inkMuted, fontSize: 10, textTransform: "uppercase", marginLeft: 6 },
  registerValue: { color: color.ink, fontFamily: font.mono, fontSize: 11 },
})
