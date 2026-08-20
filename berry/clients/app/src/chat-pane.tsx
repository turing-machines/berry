import { useMemo, useState } from "react"
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native"
import type { WireBlock } from "../../../server/wire.ts"
import type { AttachmentEntry } from "./attachments.tsx"
import { Viewer } from "./attachments.tsx"
import { buildFeed } from "./feed.ts"
import { FeedRow } from "./rows.tsx"
import { Composer } from "./composer.tsx"
import type { MachineHandle } from "./use-machine.ts"
import type { Palette } from "./theme.ts"
import { COLUMN } from "./theme.ts"

/** The one chat: the machine's trace as a feed and the composer. The
 * feed is inverted — the edge of the trace sits at the bottom, growth
 * scrolls itself into view. An attachment opens in the dock when the
 * glass offers one (wide), else in the lightbox viewer here. Closing the
 * trace is the operator's door act (POST /close), never a chat button —
 * the model lost the word, and the glass holds no red switch either. */
export const ChatPane = ({
  machine,
  palette,
  onState,
  onDock,
  onSettings,
}: {
  machine: MachineHandle
  palette: Palette
  onState?: () => void
  /** wide glass hands the dock's opener; without it the viewer serves */
  onDock?: (entries: readonly AttachmentEntry[], index: number) => void
  onSettings: () => void
}) => {
  const feed = useMemo(() => (machine.page === undefined ? [] : [...buildFeed(machine.page)].reverse()), [machine.page])
  const closed = machine.page?.status === "closed"
  const debt = machine.page?.debt === true
  // the page's descriptors, keyed for the gallery's one lookup
  const descriptors = useMemo(() => {
    const held = new Map<string, WireBlock>()
    for (const block of machine.page?.descriptors ?? []) held.set(block.id, block)
    return held
  }, [machine.page])
  const [viewing, setViewing] = useState<Readonly<{ entries: readonly AttachmentEntry[]; index: number }>>()

  return (
    <View style={[styles.pane, { backgroundColor: palette.bg }]}>
      <View style={[styles.header, { borderColor: palette.border }]}>
        <View style={styles.headerInner}>
          {onState === undefined ? null : (
            <Pressable onPress={onState} hitSlop={8}>
              <Text style={{ color: palette.accent, fontSize: 15 }}>‹ state</Text>
            </Pressable>
          )}
          <Text style={[styles.name, { color: palette.text }]} numberOfLines={1}>
            machine
          </Text>
          {debt ? <Text style={{ color: palette.warn, fontSize: 12 }}>owes a cycle…</Text> : null}
          <View style={{ flex: 1 }} />
          {closed ? <Text style={{ color: palette.dim, fontSize: 12 }}>closed</Text> : null}
          <Pressable accessibilityLabel="Glass settings" onPress={onSettings} hitSlop={8}>
            <Text style={{ color: palette.dim, fontSize: 16 }}>⚙</Text>
          </Pressable>
        </View>
      </View>

      <FlatList
        inverted
        data={feed}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <FeedRow
            item={item}
            palette={palette}
            blob={machine.api.blobUrl}
            descriptors={descriptors}
            onOpen={onDock ?? ((entries, index) => setViewing({ entries, index }))}
          />
        )}
        style={styles.feed}
        contentContainerStyle={styles.feedInner}
      />

      {machine.teaching === undefined ? null : (
        <Pressable onPress={machine.clearTeaching}>
          <Text style={[styles.teaching, { color: palette.bad }]}>{machine.teaching}</Text>
        </Pressable>
      )}
      <Composer palette={palette} closed={closed} busy={debt} onSend={machine.send} onStop={machine.interrupt} upload={machine.api.upload.bind(machine.api)} />
      {viewing !== undefined && (
        <Viewer
          entries={viewing.entries}
          index={viewing.index}
          palette={palette}
          onClose={() => setViewing(undefined)}
          onIndex={(index) => setViewing((held) => (held === undefined ? held : { ...held, index }))}
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  pane: { flex: 1 },
  // the reading measure (COLUMN): the bars run full bleed, their content
  // centers with the feed — one column to follow on any width
  header: { borderBottomWidth: 1 },
  headerInner: { width: "100%", maxWidth: COLUMN, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 11 },
  name: { fontSize: 15, fontWeight: "600", maxWidth: 300 },
  feed: { flex: 1 },
  feedInner: { width: "100%", maxWidth: COLUMN, alignSelf: "center", paddingVertical: 10 },
  teaching: { width: "100%", maxWidth: COLUMN, alignSelf: "center", fontSize: 12, paddingHorizontal: 14, paddingVertical: 6 },
})
