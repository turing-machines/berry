import { Ionicons } from "@expo/vector-icons"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native"

import { BerryApi, type GraphBlockView } from "../../packages/protocol/api"
import { GRAPH_LENSES, inLens, rowMatches, rowOf, type GraphKind, type GraphLens, type GraphRow } from "./graph-view"
import { subscribeNotices } from "./notices"
import { color, font, layout } from "../../packages/ui/theme"

/**
 * THE RECORD SURFACE: the whole committed graph as a quiet list —
 * newest first, one row per block, the master half of a
 * master–detail: selecting a row opens the block's envelope BESIDE
 * the record (the aux dock is the inspector), never inline. The
 * toolbar is search plus lenses; the fold from envelope to row is
 * graph-view.ts's pure business. The door pages by the stable commit
 * index, so scrolling deeper never tears against live commits.
 */
const PAGE = 150

const KIND_ICON: Readonly<Record<GraphKind, keyof typeof Ionicons.glyphMap>> = {
  user: "person-outline",
  assistant: "chatbubble-ellipses-outline",
  system: "cog-outline",
  call: "construct-outline",
  result: "checkmark-circle-outline",
  file: "document-text-outline",
  process: "terminal-outline",
  other: "ellipse-outline",
}

const KIND_TINT: Readonly<Record<GraphKind, string>> = {
  user: color.inkSecondary,
  assistant: color.accent,
  system: color.inkMuted,
  call: color.inkSecondary,
  result: color.okDot,
  file: color.inkSecondary,
  process: color.inkMuted,
  other: color.grip,
}

const RowView = ({ row, selected, onPress }: { row: GraphRow; selected: boolean; onPress: () => void }) => (
  <Pressable accessibilityLabel={`block ${row.title}`} style={[styles.row, selected && styles.rowSelected]} onPress={onPress}>
    <Ionicons name={KIND_ICON[row.kind]} size={15} color={KIND_TINT[row.kind]} />
    <Text style={styles.rowTitle} numberOfLines={1}>
      {row.title}
    </Text>
    <Text style={styles.rowLine} numberOfLines={1}>
      {row.line}
    </Text>
    <Text style={styles.rowMeta} numberOfLines={1}>
      {row.meta}
    </Text>
  </Pressable>
)

export const GraphSurface = ({
  serverUrl,
  activeBlock,
  onOpenBlock,
}: {
  serverUrl: string
  /** The block pane the dock is SHOWING — the one row the fill marks. */
  activeBlock?: string
  onOpenBlock: (block: string) => void
}) => {
  const api = useMemo(() => new BerryApi(serverUrl), [serverUrl])
  const [held, setHeld] = useState<ReadonlyMap<number, GraphBlockView>>(new Map())
  const [total, setTotal] = useState<number>()
  const [note, setNote] = useState<string>()
  const [query, setQuery] = useState("")
  const [lens, setLens] = useState<GraphLens>("all")
  const alive = useRef(true)
  const loading = useRef(false)

  const merge = useCallback((page: Readonly<{ total: number; blocks: readonly GraphBlockView[] }>) => {
    setTotal(page.total)
    setNote(undefined)
    setHeld((prior) => {
      const next = new Map(prior)
      for (const block of page.blocks) next.set(block.at, block)
      return next
    })
  }, [])

  // The newest page re-reads on every settlement — the record is the
  // truth and the surface mirrors it; deeper pages never move
  // (append-only), so they load once and stand.
  useEffect(() => {
    alive.current = true
    let active = true
    let requested = false
    let running = false
    const pump = async (): Promise<void> => {
      if (running) return
      running = true
      while (active && requested) {
        requested = false
        try {
          const page = await api.graph(undefined, PAGE)
          if (active) merge(page)
        } catch (cause) {
          if (active) setNote(cause instanceof Error ? cause.message : String(cause))
        }
      }
      running = false
    }
    const refresh = (): void => {
      requested = true
      void pump()
    }
    refresh()
    let connected = false
    let missedNotices = false
    const unsubscribe = subscribeNotices(serverUrl, {
      state: (ok) => {
        if (!ok) {
          if (connected) missedNotices = true
          return
        }
        if (missedNotices) refresh()
        connected = true
        missedNotices = false
      },
      notice: (notice) => {
        if (notice.kind === "settled") refresh()
        // wire.ts: `graph` means the record grew OUTSIDE any head's pass
        // (an imported closure landed) — cursors re-read /graph.
        if (notice.kind === "graph") refresh()
      },
    })
    return () => {
      active = false
      alive.current = false
      unsubscribe()
    }
  }, [api, serverUrl, merge])

  const loadMore = useCallback(async () => {
    if (loading.current) return
    const oldest = Math.min(...held.keys())
    if (!Number.isFinite(oldest) || oldest === 0) return
    loading.current = true
    try {
      merge(await api.graph(oldest, PAGE))
    } catch (cause) {
      if (alive.current) setNote(cause instanceof Error ? cause.message : String(cause))
    } finally {
      loading.current = false
    }
  }, [api, held, merge])

  const rows = useMemo(
    () =>
      [...held.values()]
        .sort((a, b) => b.at - a.at)
        .map(rowOf)
        .filter((row) => inLens(row.kind, lens) && rowMatches(row, query)),
    [held, lens, query],
  )
  const reachedGenesis = held.size > 0 && Math.min(...held.keys()) === 0

  return (
    <View style={styles.fill}>
      <View style={styles.toolbar}>
        <View style={styles.searchField}>
          <Ionicons name="search-outline" size={14} color={color.inkMuted} />
          <TextInput
            accessibilityLabel="search the record"
            style={styles.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder="Search the record"
            placeholderTextColor={color.inkFaint}
          />
          {query !== "" && (
            <Pressable accessibilityLabel="clear search" onPress={() => setQuery("")} hitSlop={6}>
              <Ionicons name="close-circle" size={14} color={color.inkMuted} />
            </Pressable>
          )}
        </View>
        <Text style={styles.count}>{total === undefined ? "" : `${rows.length} of ${held.size} loaded · ${total} total`}</Text>
      </View>
      <View style={styles.lenses}>
        {GRAPH_LENSES.map((held) => (
          <Pressable key={held} accessibilityLabel={`lens ${held}`} style={[styles.lens, lens === held && styles.lensOn]} onPress={() => setLens(held)}>
            <Text style={[styles.lensText, lens === held && styles.lensTextOn]}>{held}</Text>
          </Pressable>
        ))}
      </View>
      {note !== undefined && <Text style={styles.note}>{note}</Text>}
      {total === undefined && note === undefined ? (
        <View style={styles.empty}>
          <ActivityIndicator color={color.accent} />
        </View>
      ) : rows.length === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>{held.size === 0 ? "The record is empty" : "Nothing matches"}</Text>
        </View>
      ) : (
        <FlatList
          style={styles.fill}
          contentContainerStyle={styles.list}
          data={rows}
          keyExtractor={(row) => row.id}
          renderItem={({ item }) => <RowView row={item} selected={item.id === activeBlock} onPress={() => onOpenBlock(item.id)} />}
          onEndReachedThreshold={0.4}
          onEndReached={() => void loadMore()}
          ListFooterComponent={
            reachedGenesis ? (
              <Text style={styles.footer}>genesis — the record starts here</Text>
            ) : held.size > 0 ? (
              <Text style={styles.footer}>reading deeper…</Text>
            ) : null
          }
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 6,
  },
  searchField: {
    flex: 1,
    maxWidth: 420,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: color.surface,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  searchInput: { flex: 1, fontSize: 13, color: color.ink, padding: 0 },
  count: { fontSize: 11, color: color.inkMuted, fontVariant: ["tabular-nums"] },
  lenses: { flexDirection: "row", gap: 6, paddingHorizontal: 16, paddingBottom: 8 },
  lens: { borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: color.fill },
  lensOn: { backgroundColor: color.accentFill },
  lensText: { fontSize: 12, color: color.inkSecondary },
  lensTextOn: { color: color.accentDeep, fontWeight: "600" },
  note: { color: color.noticeText, fontSize: 12, backgroundColor: color.noticeBg, paddingHorizontal: 16, paddingVertical: 8 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  emptyText: { color: color.inkMuted, fontSize: 13 },
  list: { paddingHorizontal: 8, paddingBottom: 24, maxWidth: layout.contentMaxWidth + 200, width: "100%", alignSelf: "center" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    minHeight: 34,
  },
  rowSelected: { backgroundColor: color.accentFill },
  rowTitle: { fontSize: 13, color: color.ink, fontWeight: "600", flexShrink: 0, maxWidth: 220 },
  rowLine: { flex: 1, fontSize: 12, color: color.inkMuted },
  rowMeta: { fontSize: 11, color: color.inkFaint, fontFamily: font.mono },
  footer: { textAlign: "center", color: color.inkFaint, fontSize: 11, paddingVertical: 14 },
})
